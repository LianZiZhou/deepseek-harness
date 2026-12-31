/**
 * Keeps background commands and sidebar terminals running in this process after its application was disposed, and
 * serves them to the Host processes that follow it one after another.
 */

import type { HandedOverTerminal } from '@deepseek-ai/dsh-api-terminal-controller'
import type { WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { HandedOverJob, JobId, JobOutcome, JobTransferRecord } from '@deepseek-ai/dsh-jobs'
import { followerRequests, keeperRequests, KEPT_WORK_VERSION, type KeptUnits, type TerminalKey } from './messages.ts'
import { answerRequests, PeerGoneError, RequestPeer, type PeerFrame } from './request-peer.ts'

/** Terminal output on its way to the follower, in UTF-16 units, above which the terminal waits before producing more. */
const TERMINAL_WINDOW = 256 * 1024

/** Reason given to producers whose job ends because the application quits. */
const QUIT_REASON = 'the application quit'

/** Reason given to producers whose job no later Host can continue. */
const LOST_REASON = 'the updated application cannot continue this command'

interface KeptJob {
  readonly work: HandedOverJob
  readonly child: boolean
  /** What the last follower left: the model's read position and a requested kill. */
  left: Pick<JobTransferRecord, 'stopping'> & { readonly cursor: number }
  outcome: JobOutcome | undefined
  /** Ends the current report loop. */
  following: AbortController | undefined
}

function keyOf({ sessionId, id }: TerminalKey): string { return JSON.stringify([sessionId, id]) }

/** Holds the units one Host handed over until they end or their follower closes them. */
export class WorkKeeper {
  private readonly jobs = new Map<JobId, KeptJob>()
  private readonly terminals = new Map<string, HandedOverTerminal>()
  private readonly peer: RequestPeer
  private readonly emptied = Promise.withResolvers<void>()

  /**
   * @param send - queue one frame for the Host that currently follows; it must not throw.
   * @param changed - called after {@link units} changed; it must not throw.
   */
  constructor(send: (frame: PeerFrame) => void, private readonly changed: () => void = () => {}) {
    this.peer = new RequestPeer(send, answerRequests(keeperRequests, {
      list: () => {
        this.unfollow()
        return this.units
      },
      abandon: async () => {
        await this.end(LOST_REASON)
        return null
      },
      'job.follow': ({ id }) => {
        const kept = this.job(id)
        const record = this.record(kept)
        void this.report(id, kept, record)
        return record
      },
      'job.cancel': ({ id, reason }) => {
        this.job(id).work.cancel(reason)
        return null
      },
      'job.drop': async ({ id }) => {
        const { work } = this.job(id)
        work.cancel(LOST_REASON)
        await work.done
        this.jobs.delete(id)
        this.settle()
        return null
      },
      'job.release': ({ id, cursor, stopping }) => {
        const kept = this.job(id)
        kept.left = { cursor, ...stopping === undefined ? {} : { stopping } }
        kept.following?.abort()
        this.changed()
        return null
      },
      'terminal.follow': async (key) => {
        const terminal = this.terminal(key)
        return { pid: terminal.pid, record: await terminal.follow(this.sink(key)) }
      },
      'terminal.write': async ({ data, ...key }) => { await this.terminal(key).write(data); return null },
      'terminal.resize': async ({ cols, rows, ...key }) => { await this.terminal(key).resize(cols, rows); return null },
      'terminal.foreground': async key => await this.terminal(key).inspectForeground() ?? null,
      'terminal.activity': key => this.terminal(key).inspectActivity(),
      'terminal.signal': ({ signal, ...key }) => this.terminal(key).signalForeground(signal),
      'terminal.terminate': async (key) => {
        await this.terminal(key).terminate()
        this.terminals.delete(keyOf(key))
        this.settle()
        return null
      },
      'terminal.release': ({ info, ...key }) => {
        const terminal = this.terminal(key)
        terminal.unfollow()
        terminal.update(info)
        return null
      },
    }))
  }

  /** Work that still runs or whose end no Host has recorded, without the retained output. */
  get units(): KeptUnits {
    return {
      version: KEPT_WORK_VERSION,
      jobs: [...this.jobs.values()].map((kept) => {
        const record = this.record(kept)
        return { record: { ...record, output: { ...record.output, chunks: [], cursor: record.output.total } }, child: kept.child }
      }),
      terminals: [...this.terminals.values()].map(({ sessionId, id }) => ({ sessionId, id })),
    }
  }

  /** Whether nothing is left to keep. */
  get empty(): boolean { return this.jobs.size === 0 && this.terminals.size === 0 }

  /** Resolves when the last unit is gone; never for a keeper that was given none. */
  get finished(): Promise<void> { return this.emptied.promise }

  /**
   * Take over a job.
   * @param work - job removed from its registry.
   * @param child - whether a subagent owns it.
   */
  keepJob(work: HandedOverJob, child: boolean): void {
    const { id, output, stopping } = work.record()
    const kept: KeptJob = {
      work, child, left: { cursor: output.cursor, ...stopping === undefined ? {} : { stopping } },
      outcome: undefined, following: undefined,
    }
    this.jobs.set(id, kept)
    void work.done.then((outcome) => { kept.outcome = outcome })
  }

  /**
   * Take over a terminal.
   * @param terminal - terminal removed from its controller.
   */
  keepTerminal(terminal: HandedOverTerminal): void {
    this.terminals.set(keyOf(terminal), terminal)
  }

  /**
   * Accept one frame from the Host that currently follows.
   * @param frame - received message.
   */
  receive(frame: unknown): void { this.peer.receive(frame) }

  /**
   * End all kept work.
   * @param reason - passed to the producers of the running jobs.
   * @returns after every job and terminal has ended; a terminal that could not be ended is logged.
   */
  async end(reason: string = QUIT_REASON): Promise<void> {
    this.unfollow()
    await Promise.all([
      ...[...this.jobs.values()].map(async ({ work, outcome }) => {
        if (outcome === undefined) work.cancel(reason)
        await work.done
      }),
      ...[...this.terminals.values()].map(terminal => terminal.terminate().catch((error: unknown) => {
        // The process-exit hook of the subprocess provider ends what is left.
        console.error('desktop host: a kept terminal could not be closed', error)
      })),
    ])
    this.jobs.clear()
    this.terminals.clear()
    this.settle()
  }

  private settle(): void {
    this.changed()
    if (this.empty) this.emptied.resolve()
  }

  /** Stop every report to the previous Host, which no longer answers. */
  private unfollow(): void {
    for (const { following } of this.jobs.values()) following?.abort()
    for (const terminal of this.terminals.values()) terminal.unfollow()
    this.peer.abandon(new PeerGoneError('another Host follows the kept work'))
  }

  private job(id: JobId): KeptJob {
    const kept = this.jobs.get(id)
    if (kept === undefined) throw new HarnessError(`job ${id} is not kept here`, 'KEPT_WORK_UNKNOWN')
    return kept
  }

  private terminal(key: TerminalKey): HandedOverTerminal {
    const terminal = this.terminals.get(keyOf(key))
    if (terminal === undefined) throw new HarnessError(`terminal ${key.id} is not kept here`, 'KEPT_WORK_UNKNOWN')
    return terminal
  }

  private record({ work, left }: KeptJob): JobTransferRecord {
    const record = work.record()
    return {
      ...record, ...left.stopping === undefined ? {} : { stopping: left.stopping },
      output: { ...record.output, cursor: left.cursor },
    }
  }

  /** Report a job's changes after a captured state until it ends, is released, or its follower is gone. */
  private async report(id: JobId, kept: KeptJob, captured: JobTransferRecord): Promise<void> {
    kept.following?.abort()
    const { signal } = kept.following = new AbortController()
    let sent = captured.output.total
    let shown = JSON.stringify([captured.progress, captured.output.spillPaths])
    let wake = Promise.withResolvers<void>()
    const unsubscribe = kept.work.subscribe(() => { wake.resolve() })
    void kept.work.done.then(() => { wake.resolve() })
    signal.addEventListener('abort', () => { wake.resolve() }, { once: true })
    try {
      while (!signal.aborted) {
        wake = Promise.withResolvers()
        const { progress, output: { spillPaths } } = kept.work.record()
        const { chunks, next } = kept.work.readFrom(sent)
        const shows = JSON.stringify([progress, spillPaths])
        if (chunks.length > 0 || shows !== shown) {
          await this.peer.request(followerRequests, 'job.changed', {
            id, chunks: [...chunks], spillPaths: [...spillPaths], ...progress === undefined ? {} : { progress },
          })
          sent = next
          shown = shows
        } else if (kept.outcome !== undefined) {
          await this.peer.request(followerRequests, 'job.done', { id, outcome: kept.outcome })
          this.jobs.delete(id)
          this.settle()
          return
        } else {
          await wake.promise
        }
      }
    } catch (error) {
      // The next Host captures the job again, so nothing that was not applied is lost.
      if (!(error instanceof PeerGoneError) && !signal.aborted) console.error(`desktop host: reporting job ${id} failed`, error)
    } finally {
      unsubscribe()
    }
  }

  private sink(key: TerminalKey): Parameters<HandedOverTerminal['follow']>[0] {
    let pending = 0
    const deliver = (request: Promise<unknown>): Promise<void> => request.then(() => undefined, (error: unknown) => {
      if (!(error instanceof PeerGoneError)) console.error(`desktop host: reporting terminal ${key.id} failed`, error)
    })
    return {
      output: (data) => {
        pending += data.length
        const applied = deliver(this.peer.request(followerRequests, 'terminal.output', { ...key, data }))
          .then(() => { pending -= data.length })
        return pending > TERMINAL_WINDOW ? applied : undefined
      },
      ended: (info: WebTerminalInfo) => { void deliver(this.peer.request(followerRequests, 'terminal.ended', { ...key, info })) },
    }
  }
}
