/** Runs `ui` programs in QuickJS. A program can only return an interface tree and ask the page to format a number or date. */
import release from '@jitl/quickjs-singlefile-mjs-release-sync'
import {
  newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline,
  type QuickJSContext, type QuickJSRuntime, type QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import { ProgramCompiler, type CompiledProgram } from './compile.ts'
import { COMPONENTS, installGuest } from './guest.ts'
import type { HarnessLists, UiFrame, WorkerReply, WorkerRequest } from './protocol.ts'

/** Limits of one program. */
export interface SandboxLimits {
  /** Bytes the program may allocate. */
  readonly memoryBytes: number
  /** Milliseconds one run or event may take. */
  readonly runMs: number
  /** Elements and lists in one interface tree. */
  readonly maxNodes: number
}

const STACK_BYTES = 512 * 1024
const MAX_FORMATTERS = 200

/** What the renderer in `guest.ts` returns; it knows the block of each problem but not where a block's roots end. */
type GuestFrame = Omit<UiFrame, 'counts' | 'problems'> & { readonly problems: readonly (readonly [block: number, message: string])[] }

const isFrame = (value: unknown): value is GuestFrame => typeof value === 'object' && value !== null
  && 'roots' in value && Array.isArray(value.roots) && 'send' in value && Array.isArray(value.send)
  && 'problems' in value && Array.isArray(value.problems) && 'asks' in value && Array.isArray(value.asks) && 'open' in value

/** Formats with the page's `Intl`, keeping the latest option sets because building a formatter is slow. */
class Formatters {
  private readonly made = new Map<string, (value: number) => string>()

  /** Format one value. Options the browser refuses print the plain value. */
  format(kind: string, value: number, options: string): string {
    const key = kind + options
    let format = this.made.get(key)
    if (format === undefined) {
      if (this.made.size >= MAX_FORMATTERS) this.made.clear()
      try {
        const [locale, settings] = JSON.parse(options) as [string | string[], Intl.NumberFormatOptions & Intl.DateTimeFormatOptions]
        const intl = kind === 'date' ? new Intl.DateTimeFormat(locale, settings) : new Intl.NumberFormat(locale, settings)
        format = value => intl.format(value)
      } catch (_misspelledOption) {
        // The program's mistake must not remove the value.
        format = String
      }
      this.made.set(key, format)
    }
    try {
      return format(value)
    } catch (_invalidDate) {
      return String(value)
    }
  }
}

/** One program with its own QuickJS runtime, so its state and memory are separate from every other program. */
class Program {
  private readonly runtime: QuickJSRuntime
  private readonly context: QuickJSContext
  private readonly compiler = new ProgramCompiler()
  private script: string | undefined
  private frame: GuestFrame = { roots: [], send: [], open: null, asks: [], problems: [] }
  private counts: readonly number[] = []
  private problems: CompiledProgram['problems'] = []

  constructor(engine: QuickJSWASMModule, private readonly limits: SandboxLimits, formatters: Formatters) {
    this.runtime = engine.newRuntime()
    this.runtime.setMemoryLimit(limits.memoryBytes)
    this.runtime.setMaxStackSize(STACK_BYTES)
    this.context = this.runtime.newContext()
    const format = this.context.newFunction('dshFormat', (kind, value, options) => this.context.newString(
      formatters.format(this.context.getString(kind), this.context.getNumber(value), this.context.getString(options))))
    this.context.setProp(this.context.global, 'dshFormat', format)
    format.dispose()
    // Source launches run through a transpiler that wraps functions in `__name(…)`, which the guest does not have.
    this.evaluate(`((__name)=>(${installGuest.toString()}))((f)=>f)(${JSON.stringify(COMPONENTS)},${limits.maxNodes})`)
  }

  load(blocks: readonly string[], final: boolean): UiFrame {
    const { script, counts, problems } = this.compiler.compile(blocks, final)
    this.counts = counts
    this.problems = problems
    if (script !== this.script) {
      this.script = script
      this.frame = this.call(`dshLoad(${JSON.stringify(script)})`)
    }
    return { ...this.result(), send: [], open: null }
  }

  event(handler: string, value: unknown): UiFrame {
    this.frame = this.call(`dshEvent(${JSON.stringify(handler)},${value === undefined ? 'undefined' : JSON.stringify(value)})`)
    return this.result()
  }

  supply(lists: Partial<HarnessLists>): UiFrame {
    this.frame = this.call(`dshLists(${JSON.stringify(JSON.stringify(lists))})`)
    return this.result()
  }

  private result(): UiFrame {
    const { frame, counts } = this
    const problems = this.problems.map((syntax, index) =>
      [...syntax, ...frame.problems.filter(([block]) => block === index).map(([, message]) => message)])
    return { ...frame, counts, problems }
  }

  dispose(): void {
    this.context.dispose()
    this.runtime.dispose()
  }

  private call(expression: string): GuestFrame {
    const text = this.evaluate(expression)
    /* v8 ignore start -- the renderer in guest.ts always returns a frame as JSON text */
    const frame: unknown = typeof text === 'string' ? JSON.parse(text) : undefined
    if (!isFrame(frame)) throw new Error('The program returned no interface')
    /* v8 ignore stop */
    return frame
  }

  private evaluate(code: string): unknown {
    this.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + this.limits.runMs))
    const result = this.context.evalCode(code)
    if (result.error !== undefined) {
      const error: unknown = this.context.dump(result.error)
      result.error.dispose()
      /* v8 ignore next -- QuickJS reports its own Error objects; the renderer catches what a program throws */
      throw new Error(typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error))
    }
    const value: unknown = this.context.dump(result.value)
    result.value.dispose()
    return value
  }
}

function run(program: Program, request: Exclude<WorkerRequest, { readonly kind: 'close' }>): UiFrame {
  switch (request.kind) {
    case 'source': return program.load(request.blocks, request.final)
    case 'event': return program.event(request.handler, request.value)
    case 'lists': return program.supply(request.lists)
  }
}

/** Every open program of one Worker. */
export class Sandbox {
  private readonly programs = new Map<number, Program>()
  private readonly formatters = new Formatters()
  private engine: Promise<QuickJSWASMModule> | undefined

  /** @param limits - bounds applied to each program. */
  constructor(private readonly limits: SandboxLimits) {}

  /**
   * Handle one page request. The caller waits for each reply before the next request.
   * @param request - source text, control event, or close.
   * @returns the reply; a program that exceeds a limit is discarded and reported as an error.
   */
  async handle(request: WorkerRequest): Promise<WorkerReply> {
    const { id, program } = request
    if (request.kind === 'close') {
      const open = this.programs.get(program)
      this.programs.delete(program)
      open?.dispose()
      return { id }
    }
    const open = this.programs.get(program) ?? await this.start(program)
    try {
      return { id, frame: run(open, request) }
    } catch (error) {
      // An interrupted QuickJS runtime cannot be freed. Later programs get another interpreter, and this one is
      // collected when the programs that still use it close.
      this.programs.delete(program)
      this.engine = undefined
      /* v8 ignore next -- every failure of a run is an Error */
      return { id, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async start(id: number): Promise<Program> {
    this.engine ??= newQuickJSWASMModuleFromVariant(release)
    const program = new Program(await this.engine, this.limits, this.formatters)
    this.programs.set(id, program)
    return program
  }
}
