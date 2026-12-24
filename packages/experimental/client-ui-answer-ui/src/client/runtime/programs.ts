/** Page side of the sandbox: one Worker, the open programs, and their latest interface trees. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HarnessLists, UiFrame, UiNode, UiRequests, WorkerReply, WorkerRequest } from './protocol.ts'

/** What a view shows for one block of a program. */
export interface ProgramState {
  readonly phase: 'loading' | 'ready' | 'failed'
  readonly roots: readonly UiNode[]
  readonly problems: readonly string[]
  /** Whether the program asked for the user's lists while access is off. */
  readonly refused: boolean
}

/** The user's lists, or undefined while access is off. */
export type HarnessSource = Pick<SnapshotStore<HarnessLists | undefined>, 'getSnapshot' | 'subscribe'>

/** One block of a running program. Views of the same block share its state, and the blocks of an answer share their values. */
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
  /** Keep the program while a view shows the block. @returns the release function. */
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

/** The part of a program that one `ui` fence holds. */
class Block implements UiProgram {
  readonly state = createSnapshotStore<ProgramState>({ phase: 'loading', roots: [], problems: [], refused: false })
  final = false
  views = 0

  constructor(private readonly program: Program, public source: string) {}

  /** Take a longer text; it runs with the next update of a view. */
  receive(source: string): void {
    this.source = source
  }

  update(source: string, final: boolean): void {
    this.source = source
    this.final = final
    this.program.changed()
  }

  fire(handler: string, value?: unknown): Promise<UiRequests> {
    return this.program.fire(handler, value)
  }

  retain(): () => void {
    this.views += 1
    let held = true
    return () => {
      if (!held) return
      held = false
      this.views -= 1
      this.program.released()
    }
  }
}

/** The text a request carries. */
interface ProgramText {
  readonly blocks: readonly string[]
  readonly final: boolean
}

class Program {
  readonly blocks: Block[] = []
  private sent: ProgramText = { blocks: [], final: false }
  /** Worker that holds this program's state; undefined before the first frame and after an error. */
  private generation: number | undefined
  private running = false
  private failures = 0
  private readonly events = new Map<string, WaitingEvent>()
  private asks: UiFrame['asks'] = []
  /** Lists the running program holds. */
  private supplied: HarnessLists | undefined

  constructor(
    readonly id: number, private readonly link: WorkerLink, private readonly harness: HarnessSource, readonly released: () => void,
  ) {}

  get views(): number {
    return this.blocks.reduce((sum, block) => sum + block.views, 0)
  }

  /**
   * Find the block at a position when this program can hold it.
   * @param earlier - complete text of the blocks before it.
   * @param source - text received so far.
   * @param exact - whether all texts must already be the same.
   * @returns the block, added if the program ends just before it, or undefined.
   */
  blockFor(earlier: readonly string[], source: string, exact: boolean): Block | undefined {
    const holds = earlier.every((text, index) => {
      const block = this.blocks[index]
      // The text that opens the next block can also bring the end of this one, before its own view passes it on.
      return block?.source === text || !exact && block === this.blocks.at(-1) && block?.final === false && text.startsWith(block.source)
    })
    if (!holds) return undefined
    const block = this.blocks[earlier.length]
    if (exact) return block?.source === source ? block : undefined
    // Answers can begin alike, so a first block that is on screen belongs to its own answer.
    if (block !== undefined && !(source.startsWith(block.source) && (earlier.length > 0 || block.views === 0))) return undefined
    earlier.forEach((text, index) => { this.blocks[index]?.receive(text) })
    return block ?? this.add(source)
  }

  /** Append a block. */
  add(source: string): Block {
    const block = new Block(this, source)
    this.blocks.push(block)
    return block
  }

  /** Run the text of the blocks again. */
  changed(): void {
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

  /** Send one request at a time, always the newest text and values. */
  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    let restarted = false
    while (true) {
      if (this.isStale()) {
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

  /** A block is complete once the next one begins, so only the last block can still grow. */
  private text(): ProgramText {
    return { blocks: this.blocks.map(block => block.source), final: this.blocks.at(-1)?.final ?? false }
  }

  private isStale(): boolean {
    const { blocks, final } = this.text()
    return final !== this.sent.final || blocks.length !== this.sent.blocks.length
      || blocks.some((text, index) => text !== this.sent.blocks[index])
  }

  private async load(): Promise<void> {
    this.sent = this.text()
    if (this.failures >= STREAM_FAILURES && !this.sent.final) return
    const reply = await this.link.request({ kind: 'source', program: this.id, ...this.sent })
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
    if (this.sent.final) this.fail(reason)
  }

  private publish(frame: UiFrame): void {
    if (frame.asks.length > this.asks.length) this.supplied = undefined
    this.asks = frame.asks
    // The frame with the requested lists follows at once.
    if (this.asks.length > 0 && this.harness.getSnapshot() !== this.supplied) return
    let first = 0
    frame.counts.forEach((count, index) => {
      const roots = frame.roots.slice(first, first + count)
      first += count
      const block = this.blocks[index]
      /* v8 ignore next -- a program never loses a block */
      if (block !== undefined) this.show(block, roots, frame.problems[index] ?? [], this.sent.final || index < frame.counts.length - 1)
    })
  }

  private show(block: Block, roots: readonly UiNode[], problems: readonly string[], final: boolean): void {
    const empty = roots.every(root => root === null)
    // While text arrives, a prefix that renders nothing keeps the last interface on screen.
    if (empty && !final && block.state.getSnapshot().roots.length > 0) return
    const without = final ? 'failed' : 'loading'
    const phase = empty ? without : 'ready'
    block.state.set({ phase, roots: phase === 'failed' ? [] : roots, problems, refused: this.refused() })
  }

  private fail(reason: string | undefined): void {
    for (const block of this.blocks) {
      block.state.set({ phase: 'failed', roots: [], problems: reason === undefined ? [] : [reason], refused: this.refused() })
    }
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
   * Find the block that already runs an earlier or the same text, or start one.
   * @param scope - Session, or Session and call, whose programs may match.
   * @param source - text received so far.
   * @param earlier - complete text of the answer's blocks before this one, with which it shares its values.
   * @returns the block; it receives text only through {@link UiProgram.update}.
   */
  open(scope: string, source: string, earlier: readonly string[] = []): UiProgram {
    const programs = this.programs.get(scope) ?? []
    this.programs.set(scope, programs)
    for (const exact of [true, false]) {
      for (const program of programs) {
        const block = program.blockFor(earlier, source, exact)
        if (block !== undefined) return block
      }
    }
    const program = new Program(++this.next, this.link, this.harness, () => { this.prune() })
    programs.push(program)
    for (const text of earlier) program.add(text)
    return program.add(source)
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
