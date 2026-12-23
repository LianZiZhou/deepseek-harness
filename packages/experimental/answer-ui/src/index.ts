/**
 * Interactive answers: the main model writes small working interfaces inside its answers, or has a subagent write one
 * through the `render_ui` tool. The Client package runs and draws the programs.
 * @see [Use this package](../README.md#use-this-package)
 * @module @deepseek-ai/dsh-answer-ui
 */
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-subagent'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { errorMessage, HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  ANSWER_UI_SECTION, GENERATOR_CHOICE, HARNESS_ACCESS, RENDER_UI_DESCRIPTION, RENDER_UI_HARNESS, RENDER_UI_SECTION, RENDER_UI_TOOL,
  WRITER_INSTRUCTIONS,
} from './prompt.ts'
import type { Generator } from './types.ts'
import { AnswerUiError, writeInterface } from './writer.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Interactive answers and the text of interfaces that subagents are writing. */
    answerUi: AnswerUiService
  }
}

/** Plugin configuration. */
export interface Config {
  /**
   * Who writes interfaces. `auto`: the main model chooses for each one. `agent`: it writes them in its answers.
   * `subagent`: it calls `render_ui`. `local`, which selected a local model in earlier versions, now means `auto`.
   */
  generator: Volatile<Generator | 'local'>
  /**
   * Reasoning effort of the subagents that write interfaces, by an id that their model offers. Omitted: the least that
   * the model offers, because the format is fully stated and the user waits for the program.
   */
  subagentReasoningEffort: Volatile<string | undefined>
  /**
   * Let interfaces read the user's session titles and plugin list, open sessions, and suggest plugins. Model-written
   * programs receive that data, so the Plugins page asks the user to accept the risks first.
   */
  harnessAccess: Volatile<boolean>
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

/** Whether another model, not the user, reads this Session's answers. */
function isSubagent(session: Session | undefined): boolean {
  return session?.header.origin === 'subagent'
}

/** Adds interactive answers to the main model and serves the Client half. */
export default class AnswerUiService extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'typert']
  static Config = z.object({
    generator: z.union(['auto', 'agent', 'subagent', 'local'] as const).default('auto').volatile(),
    subagentReasoningEffort: z.string().min(1).volatile(),
    harnessAccess: z.boolean().default(false).volatile(),
  })

  private readonly generator: Generator
  private readonly live = new Map<string, LiveCall>()
  /** Settles when another call starts. */
  private started = Promise.withResolvers<void>()
  /** Ends the subagents of this plugin when it unloads. */
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'answerUi')
    const saved = config.generator.get()
    if (saved === 'local') {
      ctx.logger.warn('answer-ui: the local model was removed, so `generator: local` and its settings have no effect. The main model now chooses between writing an interface itself and having a subagent write it.')
    }
    this.generator = saved === 'local' ? 'auto' : saved
    ctx.effect(() => () => { this.lifetime.abort(new Error('Interactive answers were turned off or changed.')) }, 'answer-ui: subagents')
    ctx.on('loader/volatile-update', () => {
      void ctx.fiber.restart().catch((error: unknown) => { ctx.logger.error(error) })
    })
    this.registerInstructions()
    if (this.generator !== 'agent') ctx.inject(['subagents', 'llm'], (child) => { this.registerTool(child) })
    // The Plugins page draws this configuration's form, so Settings builds none from the schema.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  }

  /** Tell the main model when and how to show an interface. Subagents report to another model, so they do not receive it. */
  private registerInstructions(): void {
    const { systemPrompt, tools } = this.ctx
    const harness = this.config.harnessAccess.get() ? [HARNESS_ACCESS] : []
    const instructions = ({ scope }: AssembleContext): string => {
      // A preset can hide the tool, and then only the main model can write interfaces.
      const callable = tools.get(RENDER_UI_TOOL, scope) !== undefined
      if (this.generator === 'subagent') return callable ? RENDER_UI_SECTION : ''
      return [ANSWER_UI_SECTION, ...callable ? [GENERATOR_CHOICE] : [], ...harness].join('\n\n')
    }
    systemPrompt.section({
      name: SECTION, order: SECTION_ORDER, interpolate: false,
      text: context => isSubagent(context.session) ? '' : instructions(context),
    })
    // A preset with a complete persona drops every other section, so its Sessions read the instructions as context.
    const complete = new WeakSet<Session>()
    this.ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const { session } = context
      if (session !== undefined) {
        if (assembly.sections.some(section => section.complete === true)) complete.add(session)
        else complete.delete(session)
      }
      const result = await next()
      if (session === undefined || isSubagent(session)) return result
      // The context text was read before this assembly showed whether the persona is complete.
      const text = complete.has(session) ? instructions(context) : ''
      return { ...result, contexts: result.contexts.map(entry => entry.name === SECTION ? { ...entry, text } : entry) }
    })
    systemPrompt.context({
      name: SECTION, order: CONTEXT_ORDER, required: true, interpolate: false,
      text: context => context.session !== undefined && complete.has(context.session) && !isSubagent(context.session) ? instructions(context) : '',
    })
  }

  /** Offer `render_ui`, whose program a subagent writes. */
  private registerTool(ctx: Context): void {
    const harness = this.config.harnessAccess.get()
    const instructions = harness ? `${WRITER_INSTRUCTIONS}\n\n${HARNESS_ACCESS}` : WRITER_INSTRUCTIONS
    const fallback = this.generator === 'auto' ? 'Write it yourself in a `ui` block, or answer without one.' : 'Answer without an interface.'
    ctx.tools.register(defineTool({
      name: RENDER_UI_TOOL,
      host: 'independent',
      description: harness ? `${RENDER_UI_DESCRIPTION} ${RENDER_UI_HARNESS}` : RENDER_UI_DESCRIPTION,
      isConcurrencySafe: () => true,
      parameters: {
        title: { type: 'string', required: true, description: 'Short title in the user\'s language.' },
        brief: {
          type: 'string', required: true,
          description: 'A short request, usually under 120 words: what the user changes, with defaults; which results appear, with a formula only where it is not common knowledge; the language of the labels. The subagent knows the components and chooses the layout, ranges and wording.',
        },
        data: { type: 'string', description: 'Rows and figures the user gave or you gathered, complete and exact, as JSON. Omit it when `brief` states them.' },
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
        const parent = exec.agent
        if (parent === undefined) throw new ToolContextUnavailableError('render_ui needs the agent whose answer shows the interface')
        if (isSubagent(parent.session)) {
          throw new AnswerUiError('render_ui shows an interface in the main conversation, and a subagent has no answer there. Report the figures as text.', 'ANSWER_UI_SUBAGENT_SESSION')
        }
        const started = performance.now()
        const signal = AbortSignal.any([exec.signal, this.lifetime.signal])
        try {
          const source = await this.withLiveText(`${parent.session.id}/${exec.callId}`, onText => writeInterface(ctx, {
            parent, instructions, onText, signal, effort: this.config.subagentReasoningEffort.get(), request: { title: args.title, brief: args.brief, data: args.data ?? '' },
          }))
          return { source, elapsedMs: Math.round(performance.now() - started) }
        } catch (error) {
          exec.signal.throwIfAborted()
          throw new AnswerUiError(
            `The subagent did not write the interface: ${errorMessage(error).replace(/\.$/, '')}. ${fallback}`,
            error instanceof HarnessError ? error.code : 'ANSWER_UI_UNFINISHED', { cause: error },
          )
        }
      },
    }))
  }

  /** Publish a call's text to {@link follow} while it runs. */
  private async withLiveText(key: string, run: (onText: (text: string) => void) => Promise<string>): Promise<string> {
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
