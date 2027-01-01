/**
 * The Worker's request handler: one upstream instance per Session and working directory, the substring search for
 * short CJK terms, and the per-directory totals. Runs only inside the Worker.
 */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { indexCounts, sourceHandles } from './project-store.ts'
import { Sidecar, hasCjk, type SidecarHit } from './sidecar.ts'
import { markDocument } from './sync-store.ts'
import { UPSTREAM_FAILED, UpstreamInstance, upstreamVersion } from './upstream.ts'
import { workerMethods, type WorkerArgs, type WorkerMethod, type WorkerResults } from './protocol.ts'

/** Session id upstream journals the Plugins page's reports under, so they never mix with a conversation's. */
const REPORT_SESSION = 'dsh-plugins-page'
/** The first words upstream's `ctx_search` answers with when nothing matched. */
const NO_HITS = 'No hits'
/** 上游 OpenCode 钩子仅替换严格大于此字节数的结果。 */
const UPSTREAM_INLINE_BYTES = 4096

const purgeScope = z.union([
  z.strictObject({ project: z.literal(true) }),
  z.strictObject({ session: z.string().regex(/\S/u) }),
  z.strictObject({ source: z.string().regex(/\S/u) }),
])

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
  private readonly pending = new Set<Promise<WorkerResults[WorkerMethod]>>()
  private purging = false

  /**
   * @param storageDir - 共享统计和独立项目索引的存储目录。
   * @param timeoutMs - 共享数据库的写入等待上限。
   * @param replaceTriggerBytes - 当前项目开始替换工具结果的字节数。
   */
  constructor(private readonly storageDir: string, private readonly timeoutMs: number, private readonly replaceTriggerBytes: number) {
    this.sidecar = new Sidecar(storageDir, timeoutMs)
  }

  /**
   * Validate and run one request.
   * @param method - a Worker method name.
   * @param raw - its arguments, validated here.
   * @returns the method's result.
   */
  async handle<M extends WorkerMethod>(method: M, raw: unknown): Promise<WorkerResults[M]> {
    const args = workerMethods[method].parse(raw) as WorkerArgs<M>
    if (method === 'close' || method === 'release') await Promise.allSettled(this.pending)
    const purge = method === 'purge' || (method === 'tool' && (args as WorkerArgs<'tool'>).name === 'ctx_purge')
    if (this.purging || (purge && this.pending.size > 0)) {
      throw new HarnessError('Context-mode is busy in this directory. Retry after the current operation finishes.', 'CONTEXT_MODE_BUSY')
    }
    const work = this.dispatch(method, args)
    this.pending.add(work)
    this.purging = purge
    try {
      return await work as WorkerResults[M]
    } finally {
      this.pending.delete(work)
      this.purging = false
    }
  }

  private async dispatch(method: WorkerMethod, args: WorkerArgs<WorkerMethod>): Promise<WorkerResults[WorkerMethod]> {
    switch (method) {
      case 'schemas': {
        // Tool definitions do not depend on the directory, so a probe instance under the store answers.
        const probe = await UpstreamInstance.open(this.storageDir, REPORT_SESSION)
        try { return { tools: probe.schemas() } } finally { probe.close() }
      }
      case 'verify':
        this.sidecar.project((args as WorkerArgs<'verify'>).directory, 'verify')
        return undefined
      case 'analyze': return this.analyze(args as WorkerArgs<'analyze'>)
      case 'tool': return this.tool(args as WorkerArgs<'tool'>)
      case 'before': {
        const call = args as WorkerArgs<'before'>
        const deny = await (await this.instance(call.directory, call.session)).before(call)
        this.sidecar.project(call.directory, 'bind')
        return deny === undefined ? {} : { deny }
      }
      case 'after': return this.after(args as WorkerArgs<'after'>)
      case 'prompt': {
        const prompt = args as WorkerArgs<'prompt'>
        await (await this.instance(prompt.directory, prompt.session)).prompt(prompt.text)
        this.sidecar.project(prompt.directory, 'bind')
        return undefined
      }
      case 'system': {
        const target = args as WorkerArgs<'system'>
        const texts = await (await this.instance(target.directory, target.session)).system()
        this.sidecar.project(target.directory, 'bind')
        return { texts }
      }
      case 'compaction': {
        const target = args as WorkerArgs<'compaction'>
        await (await this.instance(target.directory, target.session)).compaction()
        this.sidecar.project(target.directory, 'bind')
        return undefined
      }
      case 'release': {
        await this.release((args as WorkerArgs<'release'>).session)
        return undefined
      }
      case 'status': return { version: upstreamVersion(), workspaces: this.sidecar.totals() }
      case 'report': {
        const request = args as WorkerArgs<'report'>
        const instance = await this.instance(request.directory, REPORT_SESSION, false)
        return { text: await instance.tool(request.kind === 'stats' ? 'ctx_stats' : 'ctx_doctor', {}, `${REPORT_SESSION}-${request.kind}`) }
      }
      case 'purge': {
        const { directory } = args as WorkerArgs<'purge'>
        return this.purge(directory, REPORT_SESSION, { project: true }, `${REPORT_SESSION}-purge`)
      }
      case 'close': {
        await this.closeAll()
        return undefined
      }
      default: return assertNever(method, 'context-mode Worker method')
    }
  }

  private async tool(call: WorkerArgs<'tool'>): Promise<WorkerResults['tool']> {
    if (call.name === 'ctx_purge') return this.purge(call.directory, call.session, call.args, call.callId)
    const instance = await this.instance(call.directory, call.session)
    const text = await instance.tool(call.name, call.args, call.callId)
    if (call.document === true) {
      const { database, worktree } = this.sidecar.project(call.directory, 'bind')
      const handle = /^Indexed 1 source\(s\), \d+ chunk\(s\) from s([0-9a-z]+)\./u.exec(text)?.[1]
      if (database !== undefined && handle !== undefined) markDocument(database, worktree, Number.parseInt(handle, 36), this.timeoutMs)
    }
    this.sidecar.record(call.directory)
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

  private async analyze(call: WorkerArgs<'analyze'>): Promise<WorkerResults['analyze']> {
    const instance = await this.instance(call.directory, call.session)
    await instance.tool('ctx_index', { content: call.text, source: call.label }, call.callId)
    const text = await instance.tool('ctx_search', { queries: call.queries, source: call.label }, call.callId)
    const shorter = Buffer.byteLength(text) < Buffer.byteLength(call.text)
    this.sidecar.record(call.directory, shorter ? { session: call.session, label: call.label, text: call.text, pointer: text } : undefined)
    return { text }
  }

  private async after(call: WorkerArgs<'after'>): Promise<WorkerResults['after']> {
    const instance = await this.instance(call.directory, call.session)
    const bytes = Buffer.byteLength(call.text)
    const ranged = call.tool === 'read' && (call.input.offset !== undefined || call.input.limit !== undefined)
    const eligible = !call.isError && !ranged && bytes >= this.replaceTriggerBytes
    let replacement: string | undefined
    if (call.isError || ranged || eligible || bytes <= UPSTREAM_INLINE_BYTES) {
      replacement = await instance.after(call, call.text, call.isError)
    }
    if (eligible && bytes <= UPSTREAM_INLINE_BYTES && replacement === undefined) {
      const receipt = await instance.tool('ctx_index', { content: call.text, source: call.label }, call.callId)
      const source = /^Indexed 1 source\(s\), [1-9]\d* chunk\(s\) from (s[0-9a-z]+)\./u.exec(receipt)?.[1]
      if (!source) throw new HarnessError('Context-mode did not confirm the indexed result.', UPSTREAM_FAILED)
      replacement = `Cut, ${bytes} B. Call ctx_search({queries:[""], source:"${source}"})`
    }
    if (replacement === undefined) {
      this.sidecar.record(call.directory)
      return {}
    }
    // 同一来源编号可能在不同项目中重复，指针不能回到调用方的默认索引。
    if (call.workspaceId !== undefined) {
      const prefix = 'Call ctx_search({'
      const at = replacement.lastIndexOf(prefix)
      const selection = `workspace:${JSON.stringify(call.workspaceId)}`
      if (at >= 0) {
        const start = at + prefix.length
        replacement = `${replacement.slice(0, start)}${selection}, ${replacement.slice(start)}`
      } else {
        replacement += `\nUse ${selection} in ctx_search for this result.`
      }
    }
    this.sidecar.record(call.directory, { session: call.session, label: call.label, text: call.text, pointer: replacement })
    return { replacement }
  }

  private async purge(directory: string, session: string, args: Record<string, unknown>, callId: string) {
    const parsed = purgeScope.safeParse(args)
    if (!parsed.success) throw new HarnessError('ctx_purge: provide exactly one nonempty scope: session, source, or project.', 'CONTEXT_MODE_INVALID_SCOPE')
    const scope = parsed.data
    const instance = await this.instance(directory, session, false)
    const project = this.sidecar.project(directory)
    indexCounts(project)
    const previous = 'project' in scope ? undefined : sourceHandles(project)
    const text = await instance.tool('ctx_purge', scope, callId)
    const confirmed = /^ctx_purge: deleted \d+ rows \(scope: (project|source|session)\)\. This cannot be undone\.$/u.exec(text)
    if (!confirmed?.[1] || !(confirmed[1] in scope)) throw new HarnessError(`Unconfirmed context-mode purge: ${text}`, 'CONTEXT_MODE_PURGE_FAILED')
    const current = this.sidecar.project(directory)
    const counts = indexCounts(current)
    if (current.database !== project.database || ('project' in scope && counts.sources !== 0)) {
      throw new HarnessError('The context-mode index changed during cleanup. Check its contents.', 'CONTEXT_MODE_PURGE_FAILED')
    }
    if (previous) {
      for (const source of sourceHandles(current)) previous.delete(source)
    }
    this.sidecar.purge(directory, previous)
    if (previous) this.sidecar.record(directory)
    return { text }
  }

  private instance(directory: string, session: string, initialize = true): Promise<UpstreamInstance> {
    const project = this.sidecar.project(directory, initialize ? 'open' : 'existing')
    if (project.root !== process.env.CONTEXT_MODE_DATA_DIR) {
      throw new HarnessError('Wrong context-mode Worker for this working directory.', 'CONTEXT_MODE_UNVERIFIED_STORE')
    }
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
