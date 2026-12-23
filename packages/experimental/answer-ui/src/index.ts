/**
 * Interactive answers: the main model writes small working interfaces inside its answers, or asks a local model for one
 * through the `render_ui` tool. The Client package runs and draws the programs.
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-answer-ui
 */
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { isAbsolute } from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { LocalModel } from './local-model.ts'
import { ANSWER_UI_SECTION, HARNESS_ACCESS, LOCAL_MODEL_SYSTEM, RENDER_UI_DESCRIPTION, RENDER_UI_HARNESS, RENDER_UI_TOOL } from './prompt.ts'
import type { Generator, LocalModelStatus } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Interactive answers and the local model that can write them. */
    answerUi: AnswerUiService
  }
}

/** Plugin configuration. */
export interface Config {
  /** Absolute directory for downloaded model weights; the bundle row sets it under the DSH home. */
  storageDir: string
  /** `agent`: the main model writes interfaces in its answers. `local`: it calls `render_ui` and a local model writes them. */
  generator: Volatile<Generator>
  /** Hugging Face `repository:quantization` or an absolute GGUF path; empty selects weights by this machine's memory. */
  localModel: Volatile<string>
  /** llama.cpp server program: a PATH name or an absolute path. */
  localServer: Volatile<string>
  /** Base URL of a running OpenAI-compatible server; empty starts llama.cpp here. */
  localEndpoint: Volatile<string>
  /** Minutes without a request before the local server stops. */
  idleMinutes: Volatile<number>
  /**
   * Let interfaces read the user's session titles and plugin list, open sessions, and suggest plugins. Model-written
   * programs receive that data, so the Plugins page asks the user to accept the risks first.
   */
  harnessAccess: Volatile<boolean>
  /** Context window of the local server, in tokens. */
  contextTokens: number
  /** Longest interface program the local model may write, in tokens. */
  maxOutputTokens: number
  /** Longest wait for prepared weights to load, in milliseconds. */
  startTimeoutMs: number
  /** Longest `render_ui` call, in milliseconds, including loading. */
  generateTimeoutMs: number
}

const SECTION = 'answer-ui'
/** After the reusable tool instructions and before the local paths that start at `HARNESS_SOURCE`. */
const SECTION_ORDER = 9_900
/** Placed after other runtime context, because only presets with a fixed persona receive it. */
const CONTEXT_ORDER = 900

/** Program text of one running call. */
interface LiveCall {
  text: string
  changed: PromiseWithResolvers<void>
}

/** Read the labels of a program's controls and figures, so the main model knows what the user can see. */
function labelsOf(source: string): string[] {
  /* v8 ignore next -- a match always has its only group */
  return [...new Set(Array.from(source.matchAll(/\b(?:label|title)="([^"\n]{1,80})"/g), match => match[1] ?? ''))].slice(0, 20)
}

/** Adds interactive answers to the main model and serves the Client half. */
export default class AnswerUiService extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'subprocess', 'typert']
  static Config = z.object({
    storageDir: z.string().required(),
    generator: z.union(['agent', 'local'] as const).default('agent').volatile(),
    localModel: z.string().default('').volatile(),
    localServer: z.string().default('llama-server').volatile(),
    localEndpoint: z.string().default('').volatile(),
    idleMinutes: z.natural().min(1).max(1_440).default(10).volatile(),
    harnessAccess: z.boolean().default(false).volatile(),
    contextTokens: z.natural().min(4_096).default(16_384),
    maxOutputTokens: z.natural().min(256).default(4_096),
    startTimeoutMs: z.natural().min(1_000).default(180_000),
    generateTimeoutMs: z.natural().min(1_000).default(900_000),
  })

  private readonly model: LocalModel
  private readonly live = new Map<string, LiveCall>()
  /** Settles when another call starts. */
  private started = Promise.withResolvers<void>()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'answerUi')
    if (!isAbsolute(config.storageDir)) {
      throw new TypeError(`answer-ui: storageDir must be an absolute path, got ${JSON.stringify(config.storageDir)}`)
    }
    const endpoint = config.localEndpoint.get().trim()
    if (endpoint !== '' && !/^https?:$/.test(URL.parse(endpoint)?.protocol ?? '')) {
      throw new TypeError(`answer-ui: localEndpoint must be an http or https URL, got ${JSON.stringify(endpoint)}`)
    }
    this.model = new LocalModel(ctx, {
      storageDir: config.storageDir, model: config.localModel.get().trim(), server: config.localServer.get().trim() || 'llama-server', endpoint,
      idleMinutes: config.idleMinutes.get(), contextTokens: config.contextTokens, maxOutputTokens: config.maxOutputTokens,
      startTimeoutMs: config.startTimeoutMs,
      system: config.harnessAccess.get() ? `${LOCAL_MODEL_SYSTEM}\n\n${HARNESS_ACCESS}` : LOCAL_MODEL_SYSTEM,
    })
    ctx.effect(() => () => this.model.dispose(), 'answer-ui: local model')
    ctx.on('loader/volatile-update', () => {
      void ctx.fiber.restart().catch((error: unknown) => { ctx.logger.error(error) })
    })
    if (config.generator.get() === 'local') this.registerTool()
    else this.registerInstructions()
    // The Plugins page draws this configuration's form, so Settings builds none from the schema.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Teach the main model the `ui` format. Subagents report to another model, so they do not receive it. */
  private registerInstructions(): void {
    const { systemPrompt } = this.ctx
    const instructions = this.config.harnessAccess.get() ? `${ANSWER_UI_SECTION}\n\n${HARNESS_ACCESS}` : ANSWER_UI_SECTION
    const isSubagent = (session: Session | undefined): boolean => session?.header.origin === 'subagent'
    systemPrompt.section({
      name: SECTION, order: SECTION_ORDER, interpolate: false,
      text: ({ session }) => isSubagent(session) ? '' : instructions,
    })
    // A preset with a complete persona drops every other section, so its Sessions read the instructions as context.
    const complete = new WeakSet<Session>()
    this.ctx.on('system-prompt/assemble', async (assembly, { session }, next) => {
      if (session !== undefined) {
        if (assembly.sections.some(section => section.complete === true)) complete.add(session)
        else complete.delete(session)
      }
      const result = await next()
      if (session === undefined || isSubagent(session)) return result
      // The context text was read before this assembly showed whether the persona is complete.
      const text = complete.has(session) ? instructions : ''
      return { ...result, contexts: result.contexts.map(entry => entry.name === SECTION ? { ...entry, text } : entry) }
    })
    systemPrompt.context({
      name: SECTION, order: CONTEXT_ORDER, required: true, interpolate: false,
      text: ({ session }) => session !== undefined && complete.has(session) && !isSubagent(session) ? instructions : '',
    })
  }

  private registerTool(): void {
    this.ctx.tools.register(defineTool({
      name: RENDER_UI_TOOL,
      description: this.config.harnessAccess.get() ? `${RENDER_UI_DESCRIPTION} ${RENDER_UI_HARNESS}` : RENDER_UI_DESCRIPTION,
      timeoutMs: this.config.generateTimeoutMs,
      parameters: {
        title: { type: 'string', required: true, description: 'Short title in the user\'s language.' },
        brief: {
          type: 'string', required: true,
          description: 'What the user changes, with default values and ranges; which results appear and their exact formulas; the language of the labels.',
        },
        data: { type: 'string', description: 'Rows and figures to show, complete and exact, as JSON.' },
      },
      output: {
        schema: {
          type: 'object', additionalProperties: false,
          properties: {
            source: { type: 'string', required: true },
            elapsedMs: { type: 'integer', required: true },
          },
        },
        render: (args, value) => {
          const labels = labelsOf(value.source)
          return [{ type: 'text', text: `The user sees "${args.title}" below your answer.${labels.length === 0 ? '' : ` It contains: ${labels.join('; ')}.`}` }]
        },
        presentationMeta: (_args, value) => ({ answerUi: { source: value.source, elapsedMs: value.elapsedMs } }),
      },
      execute: async (args, exec) => {
        if (args.brief.trim() === '') throw new ToolArgsError(['brief must describe the interface'])
        const started = performance.now()
        const source = await this.withLiveText(exec, onText =>
          this.model.generate({ title: args.title, brief: args.brief, data: args.data ?? '' }, onText, exec.signal))
        return { source, elapsedMs: Math.round(performance.now() - started) }
      },
    }))
  }

  /** Publish a call's text to {@link follow} while it runs. */
  private async withLiveText(exec: ToolExecution, run: (onText: (text: string) => void) => Promise<string>): Promise<string> {
    const key = `${exec.agent?.session.id ?? ''}/${exec.callId}`
    const call: LiveCall = { text: '', changed: Promise.withResolvers() }
    this.live.set(key, call)
    this.started.resolve()
    this.started = Promise.withResolvers()
    const publish = (text: string): void => {
      call.text = text
      const { changed } = call
      call.changed = Promise.withResolvers()
      changed.resolve()
    }
    try {
      return await run(publish)
    } finally {
      this.live.delete(key)
      call.changed.resolve()
    }
  }

  /**
   * Describe the local model and whether this machine can run it.
   * @returns the state the Plugins page shows.
   */
  @Remote
  async localStatus(): Promise<LocalModelStatus> {
    return await this.model.status()
  }

  /** Download and load the local model; {@link localStatus} reports progress. */
  @Remote
  prepareLocal(): void {
    this.model.prepare()
  }

  /**
   * Stop the local server and free its memory.
   * @returns after its processes exit.
   */
  @Remote
  async stopLocal(): Promise<void> {
    await this.model.stop().catch((error: unknown) => {
      throw new RemoteError('answerUi/local-model', 'The local model did not stop', { code: 'LOCAL_UI_STOP_FAILED' }, { cause: error })
    })
  }

  /**
   * Receive the text of a running `render_ui` call.
   * @param sessionId - Session of the call.
   * @param callId - tool call.
   * @param signal - Client observation lifetime.
   * @returns the complete text so far, once per change, until the call ends.
   */
  @Remote({ mode: 'stream' })
  async *follow(sessionId: SessionId, callId: string, signal: AbortSignal): AsyncIterable<string> {
    const key = `${sessionId}/${callId}`
    const stopped = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    let seen = false
    let sent = ''
    while (!signal.aborted) {
      const call = this.live.get(key)
      if (call === undefined && seen) return
      seen = call !== undefined
      // The Client can ask before the call starts to execute.
      const { promise } = (call?.changed ?? this.started)
      if (call !== undefined && call.text !== sent) {
        sent = call.text
        yield sent
      }
      await Promise.race([promise, stopped])
    }
  }
}
