/**
 * The Worker's request handler: one upstream instance per Session and working directory, the substring search for
 * short CJK terms, and the per-directory totals. Runs only inside the Worker.
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { Sidecar, hasCjk, type SidecarHit } from './sidecar.ts'
import { UpstreamInstance, upstreamVersion } from './upstream.ts'
import { workerMethods, type WorkerArgs, type WorkerMethod, type WorkerResults } from './protocol.ts'

/** Session id upstream journals the Plugins page's reports under, so they never mix with a conversation's. */
const REPORT_SESSION = 'dsh-plugins-page'
/** The first words upstream's `ctx_search` answers with when nothing matched. */
const NO_HITS = 'No hits'

function key(directory: string, session: string): string {
  return `${session}\0${directory}`
}

function queriesOf(args: Record<string, unknown>): string[] {
  const queries = args.queries
  return Array.isArray(queries) ? queries.filter((query): query is string => typeof query === 'string') : []
}

function formatHits(term: string, hits: readonly SidecarHit[]): string {
  return [`Query ${JSON.stringify(term)} (substring match):`, ...hits.map(hit => `${hit.label} #${hit.line} (source ${hit.source}): ${hit.text}`)].join('\n')
}

/** Answers every Worker method; owns every upstream instance and the sidecar store. */
export class WorkerEngine {
  private readonly instances = new Map<string, Promise<UpstreamInstance>>()
  private readonly sidecar: Sidecar

  /** @param storageDir - directory holding context-mode's stores and the sidecar store. */
  constructor(private readonly storageDir: string) {
    this.sidecar = new Sidecar(storageDir)
  }

  /**
   * Validate and run one request.
   * @param method - a Worker method name.
   * @param raw - its arguments, validated here.
   * @returns the method's result.
   */
  async handle<M extends WorkerMethod>(method: M, raw: unknown): Promise<WorkerResults[M]> {
    const args = workerMethods[method].parse(raw) as WorkerArgs<M>
    return await this.dispatch(method, args) as WorkerResults[M]
  }

  private async dispatch(method: WorkerMethod, args: WorkerArgs<WorkerMethod>): Promise<WorkerResults[WorkerMethod]> {
    switch (method) {
      case 'schemas': {
        // Tool definitions do not depend on the directory, so a probe instance under the store answers.
        const probe = await UpstreamInstance.open(this.storageDir, REPORT_SESSION)
        try { return { tools: probe.schemas() } } finally { probe.close() }
      }
      case 'tool': return this.tool(args as WorkerArgs<'tool'>)
      case 'before': {
        const call = args as WorkerArgs<'before'>
        const deny = await (await this.instance(call.directory, call.session)).before(call)
        return deny === undefined ? {} : { deny }
      }
      case 'after': return this.after(args as WorkerArgs<'after'>)
      case 'prompt': {
        const prompt = args as WorkerArgs<'prompt'>
        await (await this.instance(prompt.directory, prompt.session)).prompt(prompt.text)
        return undefined
      }
      case 'system': {
        const target = args as WorkerArgs<'system'>
        return { texts: await (await this.instance(target.directory, target.session)).system() }
      }
      case 'compaction': {
        const target = args as WorkerArgs<'compaction'>
        await (await this.instance(target.directory, target.session)).compaction()
        return undefined
      }
      case 'release': {
        await this.release((args as WorkerArgs<'release'>).session)
        return undefined
      }
      case 'status': return { version: upstreamVersion(), workspaces: this.sidecar.totals() }
      case 'report': {
        const request = args as WorkerArgs<'report'>
        const instance = await this.instance(request.directory, REPORT_SESSION)
        return { text: await instance.tool(request.kind === 'stats' ? 'ctx_stats' : 'ctx_doctor', {}, `${REPORT_SESSION}-${request.kind}`) }
      }
      case 'purge': {
        const { directory } = args as WorkerArgs<'purge'>
        const text = await (await this.instance(directory, REPORT_SESSION)).tool('ctx_purge', { project: true }, `${REPORT_SESSION}-purge`)
        this.sidecar.purge(directory)
        return { text }
      }
      case 'close': {
        await this.closeAll()
        return undefined
      }
      default: return assertNever(method, 'context-mode Worker method')
    }
  }

  private async tool(call: WorkerArgs<'tool'>): Promise<WorkerResults['tool']> {
    const instance = await this.instance(call.directory, call.session)
    const text = await instance.tool(call.name, call.args, call.callId)
    if (call.name === 'ctx_purge' && call.args.project === true) this.sidecar.purge(call.directory)
    if (call.name !== 'ctx_search' || !text.startsWith(NO_HITS)) return { text }
    const source = typeof call.args.source === 'string' ? call.args.source : undefined
    const found = queriesOf(call.args).filter(hasCjk).flatMap((term) => {
      const hits = this.sidecar.search({
        directory: call.directory, session: call.session, term, sessionOnly: call.args.scope === 'session', ...source === undefined ? {} : { source },
      })
      return hits.length === 0 ? [] : [formatHits(term, hits)]
    })
    return { text: found.length === 0 ? text : found.join('\n\n') }
  }

  private async after(call: WorkerArgs<'after'>): Promise<WorkerResults['after']> {
    const instance = await this.instance(call.directory, call.session)
    const replacement = await instance.after(call, call.text, call.isError)
    if (replacement === undefined) return {}
    this.sidecar.record({ directory: call.directory, session: call.session, label: call.label, text: call.text, pointer: replacement })
    return { replacement }
  }

  private instance(directory: string, session: string): Promise<UpstreamInstance> {
    const id = key(directory, session)
    let opening = this.instances.get(id)
    if (opening === undefined) {
      opening = UpstreamInstance.open(directory, session)
      // A failed open is retried by the next request instead of failing every later one.
      opening.catch(() => { this.instances.delete(id) })
      this.instances.set(id, opening)
    }
    return opening
  }

  private async release(session: string): Promise<void> {
    const prefix = `${session}\0`
    const closing = [...this.instances].filter(([id]) => id.startsWith(prefix))
    for (const [id] of closing) this.instances.delete(id)
    const settled = await Promise.allSettled(closing.map(([, opening]) => opening))
    for (const result of settled) if (result.status === 'fulfilled') result.value.close()
  }

  private async closeAll(): Promise<void> {
    const all = [...this.instances.values()]
    this.instances.clear()
    for (const result of await Promise.allSettled(all)) if (result.status === 'fulfilled') result.value.close()
    this.sidecar.close()
  }
}
