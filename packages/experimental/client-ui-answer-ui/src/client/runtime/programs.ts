/** Page side of the sandbox: one Worker, the open programs, and their latest interface trees. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HarnessLists, UiFrame, UiNode, UiRequests, WorkerReply, WorkerRequest } from './protocol.ts'

/** What a view shows for one program. */
export interface ProgramState {
  readonly phase: 'loading' | 'ready' | 'failed'
  readonly roots: readonly UiNode[]
  readonly problems: readonly string[]
  /** Whether the program asked for the user's lists while access is off. */
  readonly refused: boolean
}

/** The user's lists, or undefined while access is off. */
export type HarnessSource = Pick<SnapshotStore<HarnessLists | undefined>, 'getSnapshot' | 'subscribe'>

/** One running program. Views of the same program share its state. */
export interface UiProgram {
  readonly state: SnapshotStore<ProgramState>
  /**
   * Continue with a longer source text.
   * @param source - text received so far.
   * @param final - whether it is complete.
   */
  update(source: string, final: boolean): void
  /**
   * Deliver a control event.
   * @param handler - handler id from the interface tree.
   * @param value - new control value.
   * @returns what the handler asked the page to do, once the new interface is published.
   */
  fire(handler: string, value?: unknown): Promise<UiRequests>
  /** Keep the program while a view shows it. @returns the release function. */
  retain(): () => void
}

/** The part of a Worker this module uses. */
export type ProgramWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>

type RequestBody = WorkerRequest extends infer Request ? Request extends WorkerRequest ? Omit<Request, 'id'> : never : never

/** A reply that takes longer means the Worker is stuck; the first reply also covers loading the interpreter. */
const REPLY_MS = 3_000
const FIRST_REPLY_MS = 20_000
/** A program that exceeds its limits this often while its text arrives runs again only when the text is complete. */
const STREAM_FAILURES = 2
/** Programs without a view keep their state up to this count, so scrolling back restores the controls. */
const IDLE_PROGRAMS = 24

interface Pending {
  readonly resolve: (reply: WorkerReply) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** The shared Worker and its request table. A stuck or crashed Worker is replaced on the next request. */
class WorkerLink {
  private worker: ProgramWorker | undefined
  private answered = false
  private next = 0
  /** Increases when a Worker ends, so programs know that theirs is gone. */
  generation = 0
  private readonly pending = new Map<number, Pending>()

  constructor(private readonly spawn: () => ProgramWorker) {}

  async request(body: RequestBody): Promise<WorkerReply> {
    const worker = this.open()
    const id = ++this.next
    return await new Promise((resolve) => {
      const timer = setTimeout(() => { this.reset('The interface took too long') }, this.answered ? REPLY_MS : FIRST_REPLY_MS)
      this.pending.set(id, { resolve, timer })
      worker.postMessage({ ...body, id })
    })
  }

  reset(reason: string): void {
    this.worker?.terminate()
    this.worker = undefined
    this.generation += 1
    this.answered = false
    const waiting = [...this.pending]
    this.pending.clear()
    for (const [id, { resolve, timer }] of waiting) {
      clearTimeout(timer)
      resolve({ id, error: reason })
    }
  }

  private open(): ProgramWorker {
    if (this.worker !== undefined) return this.worker
    const worker = this.spawn()
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      this.answered = true
      const pending = this.pending.get(event.data.id)
      this.pending.delete(event.data.id)
      clearTimeout(pending?.timer)
      pending?.resolve(event.data)
    }
    worker.onerror = () => { this.reset('The interface could not start') }
    this.worker = worker
    return worker
  }
}

interface WaitingEvent {
  value: unknown
  readonly done: ((requests: UiRequests) => void)[]
}

class Program implements UiProgram {
  readonly state = createSnapshotStore<ProgramState>({ phase: 'loading', roots: [], problems: [], refused: false })
  source = ''
  views = 0
  private final = false
  private sent = ''
  private sentFinal = false
  /** Worker that holds this program's state; undefined before the first frame and after an error. */
  private generation: number | undefined
  private running = false
  private failures = 0
  private readonly events = new Map<string, WaitingEvent>()
  private asks: UiFrame['asks'] = []
  /** Lists the running program holds. */
  private supplied: HarnessLists | undefined

  constructor(
    readonly id: number, private readonly link: WorkerLink, private readonly harness: HarnessSource, private readonly released: () => void,
  ) {}

  update(source: string, final: boolean): void {
    if (this.source === source && this.final === final) return
    this.source = source
    this.final = final
    void this.run()
  }

  /** Give a program that reads the user's lists their current content. */
  refresh(): void {
    if (this.asks.length > 0) void this.run()
  }

  fire(handler: string, value?: unknown): Promise<UiRequests> {
    return new Promise((resolve) => {
      const waiting = this.events.get(handler)
      // A slider reports faster than programs run; only its latest value matters.
      if (waiting === undefined) this.events.set(handler, { value, done: [resolve] })
      else {
        waiting.value = value
        waiting.done.push(resolve)
      }
      void this.run()
    })
  }

  retain(): () => void {
    this.views += 1
    let held = true
    return () => {
      if (!held) return
      held = false
      this.views -= 1
      this.released()
    }
  }

  /** Send one request at a time, always the newest text and values. */
  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    let restarted = false
    while (true) {
      if (this.sent !== this.source || this.sentFinal !== this.final) {
        await this.load()
        continue
      }
      const lists = this.harness.getSnapshot()
      const wantsLists = this.asks.length > 0 && lists !== this.supplied
      const [entry] = this.events
      if (!wantsLists && entry === undefined) break
      // Without its Worker the program has no state, so it starts again from the source, once per run.
      if (this.generation !== this.link.generation && !restarted) {
        restarted = true
        await this.load()
      } else if (wantsLists || entry === undefined) {
        await this.supply(lists)
      } else {
        this.events.delete(entry[0])
        await this.dispatch(entry[0], entry[1])
      }
    }
    this.running = false
  }

  private async load(): Promise<void> {
    this.sent = this.source
    this.sentFinal = this.final
    if (this.failures >= STREAM_FAILURES && !this.sentFinal) return
    const reply = await this.link.request({ kind: 'source', program: this.id, source: this.sent, final: this.sentFinal })
    if (this.generation !== this.link.generation) this.supplied = undefined
    if (reply.frame === undefined) {
      this.failures += 1
      this.lose(reply.error)
      return
    }
    this.generation = this.link.generation
    this.publish(reply.frame)
  }

  /** Send only the lists the program reads. */
  private async supply(lists: HarnessLists | undefined): Promise<void> {
    this.supplied = lists
    const reply = await this.link.request({
      kind: 'lists', program: this.id, lists: Object.fromEntries(this.asks.map(name => [name, lists?.[name] ?? []])),
    })
    if (reply.frame === undefined) this.lose(reply.error)
    else this.publish(reply.frame)
  }

  private async dispatch(handler: string, event: WaitingEvent): Promise<void> {
    const reply = await this.link.request({ kind: 'event', program: this.id, handler, value: event.value })
    if (reply.frame === undefined) {
      this.generation = undefined
      this.fail(reply.error)
    } else this.publish(reply.frame)
    for (const done of event.done) done({ send: reply.frame?.send ?? [], open: reply.frame?.open ?? null })
  }

  /** The Worker dropped this program. While text arrives, the last interface stays on screen. */
  private lose(reason: string | undefined): void {
    this.generation = undefined
    if (this.sentFinal) this.fail(reason)
  }

  private publish(frame: UiFrame): void {
    if (frame.asks.length > this.asks.length) this.supplied = undefined
    this.asks = frame.asks
    // The frame with the requested lists follows at once.
    if (this.asks.length > 0 && this.harness.getSnapshot() !== this.supplied) return
    const shown = this.state.getSnapshot()
    const empty = frame.roots.every(root => root === null)
    // While text arrives, a prefix that renders nothing keeps the last interface on screen.
    if (empty && !this.sentFinal && shown.roots.length > 0) return
    if (empty && this.sentFinal) this.fail(frame.problems[0])
    else this.state.set({ phase: empty ? 'loading' : 'ready', roots: frame.roots, problems: frame.problems, refused: this.refused() })
  }

  private fail(reason: string | undefined): void {
    this.state.set({ phase: 'failed', roots: [], problems: reason === undefined ? [] : [reason], refused: this.refused() })
  }

  private refused(): boolean {
    return this.asks.length > 0 && this.harness.getSnapshot() === undefined
  }
}

/** Opens programs and keeps the state of recently shown ones. */
export class UiPrograms {
  private readonly programs = new Map<string, Program[]>()
  private readonly link: WorkerLink
  private next = 0

  private readonly unsubscribe: () => void

  /**
   * @param spawn - starts the sandbox Worker on first use.
   * @param harness - the user's lists for programs that read them.
   */
  constructor(spawn: () => ProgramWorker, private readonly harness: HarnessSource) {
    this.link = new WorkerLink(spawn)
    this.unsubscribe = harness.subscribe(() => { for (const program of [...this.programs.values()].flat()) program.refresh() })
  }

  /**
   * Find the program that already runs an earlier or the same text, or start one.
   * @param scope - Session, or Session and call, whose programs may match.
   * @param source - text received so far.
   * @returns the program; it receives text only through {@link UiProgram.update}.
   */
  open(scope: string, source: string): UiProgram {
    const programs = this.programs.get(scope) ?? []
    this.programs.set(scope, programs)
    const running = programs.find(program => program.source === source)
      ?? programs.find(program => program.source !== '' && program.views === 0 && source.startsWith(program.source))
    if (running !== undefined) return running
    const program = new Program(++this.next, this.link, this.harness, () => { this.prune() })
    programs.push(program)
    return program
  }

  /** Stop the Worker and drop every program. */
  dispose(): void {
    this.unsubscribe()
    this.programs.clear()
    this.link.reset('The interface was closed')
  }

  private prune(): void {
    const idle = [...this.programs].flatMap(([scope, programs]) =>
      programs.filter(program => program.views === 0).map(program => ({ scope, program })))
      .toSorted((left, right) => left.program.id - right.program.id)
    for (const { scope, program } of idle.slice(0, Math.max(0, idle.length - IDLE_PROGRAMS))) {
      /* v8 ignore next -- the list of an idle program exists until its last program is removed below */
      const rest = this.programs.get(scope)?.filter(other => other !== program) ?? []
      if (rest.length === 0) this.programs.delete(scope)
      else this.programs.set(scope, rest)
      void this.link.request({ kind: 'close', program: program.id })
    }
  }
}
