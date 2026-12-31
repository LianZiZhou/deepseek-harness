/** Continues the commands and terminals that earlier Host processes keep running, and passes them on to the next Host. */

import { PassThrough } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { HandedOverTerminal } from '@deepseek-ai/dsh-api-terminal-controller'
import type { WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AdoptedJobHandle, JobId, JobOutcome, JobTransferRecord } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessOutcome, SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import type { WorkKeeper } from './keeper.ts'
import { DesktopUpdateTaskError } from '../update-task-error.ts'
import type { AnnouncedKeeper, KeeperLinks } from './keeper-links.ts'
import { followerRequests, keeperRequests, keptUnitsSchema, type KeptUnits, type TerminalKey } from './messages.ts'
import { answerRequests, PeerGoneError, RequestPeer } from './request-peer.ts'
import { transferableJobs } from './transferable.ts'
import type { z } from 'zod'

/** Milliseconds to wait for a keeper to answer; it only copies state it holds in memory. */
const ANSWER_MS = 5_000

/** Terminal reason of a job whose process ended with its keeper. */
const LOST: JobOutcome = { status: 'failed', detail: 'the application restarted for an update and could not keep this command running' }

type KeptJobUnit = KeptUnits['jobs'][number]

function keyOf({ sessionId, id }: TerminalKey): string { return JSON.stringify([sessionId, id]) }

/** A terminal whose process belongs to a keeper. */
class KeptTerminal implements SubprocessTerminalHandle {
  readonly output = new PassThrough()
  readonly done: Promise<SubprocessOutcome>
  private readonly outcome = Promise.withResolvers<SubprocessOutcome>()
  private terminated: Promise<void> | undefined
  /** Known once the keeper answers; output can arrive before that answer is handled. */
  pid = 0

  constructor(private readonly peer: RequestPeer, private readonly key: TerminalKey) {
    this.done = this.outcome.promise
    this.done.catch(() => { /* The terminal controller reports the failure with the terminal. */ })
  }

  async write(data: string): Promise<void> { await this.peer.request(keeperRequests, 'terminal.write', { ...this.key, data }) }

  async resize(cols: number, rows: number): Promise<void> {
    await this.peer.request(keeperRequests, 'terminal.resize', { ...this.key, cols, rows })
  }

  async inspectForeground(): ReturnType<SubprocessTerminalHandle['inspectForeground']> {
    return await this.peer.request(keeperRequests, 'terminal.foreground', this.key) ?? undefined
  }

  inspectActivity(): ReturnType<SubprocessTerminalHandle['inspectActivity']> {
    return this.peer.request(keeperRequests, 'terminal.activity', this.key)
  }

  signalForeground(signal: Parameters<SubprocessTerminalHandle['signalForeground']>[0]): Promise<number> {
    return this.peer.request(keeperRequests, 'terminal.signal', { ...this.key, signal })
  }

  terminate(): Promise<void> {
    this.terminated ??= this.peer.request(keeperRequests, 'terminal.terminate', this.key).then(() => undefined, (error: unknown) => {
      // The keeper takes its terminals with it, so nothing is left to end.
      if (!(error instanceof PeerGoneError)) { this.terminated = undefined; throw error }
    }).then(() => { this.end({ exitCode: null, signal: null }) })
    return this.terminated
  }

  /** The process already belongs to the keeper. */
  outliveProvider(): void {}

  /**
   * Take one output chunk.
   * @param data - decoded output.
   * @returns once the terminal's screen asked for more.
   */
  accept(data: string): Promise<void> {
    return new Promise((resolve) => {
      if (this.output.writableEnded) resolve()
      else this.output.write(Buffer.from(data, 'utf8'), () => { resolve() })
    })
  }

  end(outcome: SubprocessOutcome | Error): void {
    this.output.end()
    if (outcome instanceof Error) this.outcome.reject(outcome)
    else this.outcome.resolve(outcome)
  }

  /** Publish the exit state of a terminal that ended in the keeper. */
  ended(info: WebTerminalInfo): void {
    this.end(info.state === 'failed' ? new HarnessError(info.error ?? 'Terminal failed', 'KEPT_WORK_TERMINAL_FAILED') : { exitCode: info.exitCode, signal: null })
  }
}

type JobChange = z.output<(typeof followerRequests)['job.changed']['params']>

/** One job of a keeper: reports that precede its adoption wait here, and offsets are translated both ways. */
class FollowedJob {
  readonly done = Promise.withResolvers<JobOutcome>()
  private handle: AdoptedJobHandle | undefined
  private readonly early: JobChange[] = []
  /** Local offset of the next chunk. */
  private local = 0
  /** From each point on, `local + shift` is the keeper's offset; output lost on the way adds a point. */
  private readonly shifts = [{ from: 0, shift: 0 }]

  /**
   * Bind the writers of the adopting registry and apply waiting reports.
   * @param handle - producer face of the adopted job.
   * @param total - output offset at which the reports begin.
   */
  adopted(handle: AdoptedJobHandle, total: number): void {
    this.handle = handle
    this.local = total
    for (const change of this.early.splice(0)) this.apply(handle, change)
  }

  changed(change: JobChange): void {
    if (this.handle === undefined) this.early.push(change)
    else this.apply(this.handle, change)
  }

  /**
   * Translate an offset of the local registry.
   * @param offset - local output offset.
   * @returns the offset of the same byte in the keeper.
   */
  keeperOffset(offset: number): number {
    return offset + (this.shifts.findLast(({ from }) => from <= offset)?.shift ?? 0)
  }

  private apply(handle: AdoptedJobHandle, { chunks, progress, spillPaths }: JobChange): void {
    for (const { at, text, ...options } of chunks) {
      if (at !== this.keeperOffset(this.local)) this.shifts.push({ from: this.local, shift: at - this.local })
      handle.append(text, options)
      this.local += Buffer.byteLength(text, 'utf8')
    }
    handle.updateSpillPaths(spillPaths)
    if (progress !== undefined) handle.updateProgress(progress)
  }
}

/** The connection to one keeper and what this Host continues from it. */
class KeeperConnection {
  readonly jobs = new Map<JobId, FollowedJob>()
  readonly terminals = new Map<string, KeptTerminal>()
  readonly peer: RequestPeer

  constructor(links: KeeperLinks, private readonly keeper: number) {
    const send = links.connect(keeper, {
      receive: (frame) => { this.peer.receive(frame) },
      gone: () => { this.lose() },
    })
    this.peer = new RequestPeer(send, answerRequests(followerRequests, {
      'job.changed': (change) => {
        this.followed(change.id).changed(change)
        return null
      },
      'job.done': ({ id, outcome }) => {
        this.followed(id).done.resolve(outcome)
        this.jobs.delete(id)
        return null
      },
      'terminal.output': async ({ data, ...key }) => {
        await this.terminals.get(keyOf(key))?.accept(data)
        return null
      },
      'terminal.ended': ({ info, ...key }) => {
        this.terminals.get(keyOf(key))?.ended(info)
        return null
      },
    }))
  }

  /** Refusing a report of a job that was returned makes the keeper repeat it to the next Host. */
  private followed(id: JobId): FollowedJob {
    const job = this.jobs.get(id)
    if (job === undefined) throw new HarnessError(`job ${id} is not followed here`, 'KEPT_WORK_UNKNOWN')
    return job
  }

  /** Take the place of the previous Host at this keeper. */
  list(): Promise<KeptUnits> { return this.peer.request(keeperRequests, 'list', {}, ANSWER_MS) }

  /** Continue one job in this Host's registry. */
  async followJob(jobs: Context['jobs'], id: JobId): Promise<void> {
    const job = new FollowedJob()
    this.jobs.set(id, job)
    try {
      const record = await this.peer.request(keeperRequests, 'job.follow', { id }, ANSWER_MS)
      jobs.adopt(record, (handle) => {
        job.adopted(handle, record.output.total)
        return {
          done: job.done.promise,
          cancel: (reason) => { this.send('job.cancel', { id, ...reason === undefined ? {} : { reason } }) },
          // The process already belongs to the keeper.
          outliveProvider: () => {},
        }
      })
    } catch (error) {
      this.jobs.delete(id)
      throw error
    }
  }

  /** Make a request whose answer changes nothing here. */
  send<Method extends 'job.cancel' | 'job.drop' | 'terminal.terminate' | 'abandon'>(
    method: Method, params: z.input<(typeof keeperRequests)[Method]['params']>,
  ): void {
    void this.peer.request(keeperRequests, method, params).catch((error: unknown) => {
      if (!(error instanceof PeerGoneError)) console.error(`desktop host: "${method}" failed in keeper ${String(this.keeper)}`, error)
    })
  }

  /** Return a job this Host's registry handed over. */
  async releaseJob(followed: FollowedJob, record: JobTransferRecord): Promise<void> {
    this.jobs.delete(record.id)
    await this.peer.request(keeperRequests, 'job.release', {
      id: record.id, cursor: followed.keeperOffset(record.output.cursor),
      ...record.stopping === undefined ? {} : { stopping: record.stopping },
    }, ANSWER_MS)
  }

  /** Continue one terminal under its original identity. */
  async followTerminal(controller: Context['terminalController'], key: TerminalKey): Promise<void> {
    const handle = new KeptTerminal(this.peer, key)
    this.terminals.set(keyOf(key), handle)
    try {
      const { pid, record } = await this.peer.request(keeperRequests, 'terminal.follow', key, ANSWER_MS)
      handle.pid = pid
      if (record.info.state !== 'running') handle.ended(record.info)
      controller.adopt(key.sessionId, record, handle)
    } catch (error) {
      this.terminals.delete(keyOf(key))
      throw error
    }
  }

  /** Return a terminal this Host's controller handed over. */
  async releaseTerminal(terminal: HandedOverTerminal): Promise<void> {
    const { sessionId, id } = terminal
    const { info } = await terminal.follow({ output: () => undefined, ended: () => {} })
    this.terminals.delete(keyOf(terminal))
    await this.peer.request(keeperRequests, 'terminal.release', { sessionId, id, info }, ANSWER_MS)
  }

  /** The keeper ended with everything it kept. */
  private lose(): void {
    const error = new PeerGoneError(`desktop host: keeper ${String(this.keeper)} ended`)
    this.peer.close(error)
    for (const { done } of this.jobs.values()) done.resolve(LOST)
    this.jobs.clear()
    for (const terminal of this.terminals.values()) {
      terminal.end(new HarnessError('The process of this terminal ended with an earlier version of the application', 'KEPT_WORK_LOST'))
    }
    this.terminals.clear()
  }
}

/** A job no registry of this process lists yet; without a connection its keeper is gone. */
interface WaitingJob { readonly unit: KeptJobUnit; readonly connection: KeeperConnection | undefined }

/**
 * Check the announced keepers before the application starts, without contacting them or ending their work.
 * @param keepers - announced keepers; those that already ended are ignored.
 * @returns why this version cannot continue one of them; undefined when it can continue all.
 */
export function incompatibleKeepers(keepers: readonly AnnouncedKeeper[]): string | undefined {
  for (const { keeper, units, lost } of keepers) {
    if (!lost && !keptUnitsSchema.safeParse(units).success) return `keeper ${String(keeper)} describes its work in an unknown format`
  }
  return undefined
}

/** How {@link AdoptedWork} treats a keeper it cannot continue. */
export interface AdoptedWorkOptions {
  /** Fail {@link AdoptedWork.connect} and leave every keeper's work running, instead of ending that keeper's work. */
  readonly strict?: boolean
}

/** Everything this Host continues from earlier Host processes. */
export class AdoptedWork {
  private readonly connections: KeeperConnection[] = []
  private readonly waiting: WaitingJob[] = []

  /**
   * @param ctx - booted Host context.
   * @param links - relayed connections to the keepers Main announced.
   * @param options - treatment of a keeper that cannot be continued.
   */
  constructor(private readonly ctx: Context, private readonly links: KeeperLinks, private readonly options: AdoptedWorkOptions = {}) {}

  /**
   * Take the place of the previous Host at every keeper and continue its terminals. Runs before the windows load,
   * because they reattach their terminals by id at once. A keeper that cannot be continued ends its work, unless the
   * options are strict.
   * @returns after every terminal is listed or was given up; failures are logged.
   * @throws {@link DesktopUpdateTaskError} `DESKTOP_UPDATE_KEEPER_INCOMPATIBLE` in strict mode when a keeper cannot be
   * continued; no terminal is followed then, and another Host can still take this one's place.
   */
  async connect(): Promise<void> {
    const keepers = await Promise.all(this.links.keepers.map(async ({ keeper, units, lost }) => {
      if (lost) return { units }
      const connection = new KeeperConnection(this.links, keeper)
      try {
        return { units, connection, listed: await connection.list() }
      } catch (error) {
        // One that ended meanwhile has nothing left to continue.
        if (this.options.strict === true && !this.links.keepers.some(known => known.keeper === keeper && known.lost)) {
          throw new DesktopUpdateTaskError(
            `desktop update: keeper ${String(keeper)} cannot be continued`, 'DESKTOP_UPDATE_KEEPER_INCOMPATIBLE', { cause: error },
          )
        }
        this.ctx.logger.warn(`desktop update: keeper ${String(keeper)} cannot be continued; its commands and terminals end`, error)
        connection.send('abandon', {})
        return { units }
      }
    }))
    await Promise.all(keepers.map(async ({ units, connection, listed }) => {
      if (connection === undefined) { this.reportLost(units); return }
      this.connections.push(connection)
      this.waiting.push(...listed.jobs.map(unit => ({ unit, connection })))
      const controller = this.ctx.get('terminalController')
      await Promise.all(listed.terminals.map(async (key) => {
        try {
          if (controller === undefined) throw new HarnessError('no terminal controller is loaded', 'KEPT_WORK_UNCLAIMED')
          await connection.followTerminal(controller, key)
        } catch (error) {
          this.ctx.logger.warn(`desktop update: terminal "${key.id}" cannot be continued`, error)
          connection.send('terminal.terminate', key)
        }
      }))
    }))
  }

  /** Prepare the jobs of a keeper that is gone to settle as failed, so that their owners learn of it. */
  private reportLost(units: unknown): void {
    const parsed = keptUnitsSchema.safeParse(units)
    if (parsed.success) this.waiting.push(...parsed.data.jobs.map(unit => ({ unit, connection: undefined })))
    else this.ctx.logger.warn('desktop update: jobs of an ended keeper cannot be read', parsed.error)
  }

  /**
   * List the kept jobs in this Host's registry again. Their owners are live afterwards; the caller keeps continued
   * turns from finishing meanwhile. A job whose owner no longer exists is stopped.
   * @param resolveRoot - loads a root Session; undefined when it no longer exists.
   * @returns after every job is listed or was given up; failures are logged.
   */
  async adoptJobs(resolveRoot: (id: SessionId) => Promise<Agent | undefined>): Promise<void> {
    const jobs = this.ctx.get('jobs')
    if (jobs === undefined) return
    await Promise.all(this.waiting.splice(0).map(async ({ unit: { record, child }, connection }) => {
      const { id, owner } = record
      try {
        if (owner !== undefined && this.ctx.get('agents')?.get(owner) === undefined) {
          if (child || await resolveRoot(owner) === undefined) {
            throw new HarnessError(`its session "${owner}" is not running`, 'KEPT_WORK_UNCLAIMED')
          }
        }
        if (connection !== undefined) await connection.followJob(jobs, id)
        else jobs.adopt(record, () => ({ cancel: () => {}, done: Promise.resolve(LOST) }))
      } catch (error) {
        this.ctx.logger.warn(`desktop update: job "${id}" cannot be continued`, error)
        connection?.send('job.drop', { id })
      }
    }))
  }

  /**
   * Take every job and terminal that can continue out of this Host's registries before the application is disposed:
   * those of an earlier keeper return to it, and the others go to this process's own keeper.
   * @param keeper - keeper of this process.
   * @returns after the earlier keepers have what they need for the next Host; failures are logged.
   */
  async handOver(keeper: WorkKeeper): Promise<void> {
    const returns: Promise<void>[] = []
    const jobs = this.ctx.get('jobs')
    if (jobs !== undefined) {
      for (const { id, child } of transferableJobs(this.ctx, jobs)) {
        const work = jobs.handOver(id)
        const connection = this.connections.find(candidate => candidate.jobs.has(id))
        const followed = connection?.jobs.get(id)
        if (connection === undefined || followed === undefined) keeper.keepJob(work, child)
        else returns.push(connection.releaseJob(followed, work.record()))
      }
    }
    for (const terminal of this.ctx.get('terminalController')?.handOver() ?? []) {
      const connection = this.connections.find(candidate => candidate.terminals.has(keyOf(terminal)))
      if (connection === undefined) keeper.keepTerminal(terminal)
      else returns.push(connection.releaseTerminal(terminal))
    }
    for (const result of await Promise.allSettled(returns)) {
      if (result.status === 'rejected') this.ctx.logger.warn('desktop update: kept work could not be returned to its keeper', result.reason)
    }
  }
}
