/** Real engine composition with scripted providers and compaction preferences. */

import { onTestFinished } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactAt, CompactionBalance, CompactionControl, CompactionProgressUpdate, CompactionSummaryPreference } from '@deepseek-ai/dsh-compaction'
import LlmRuntime, { createAssistantMessage, createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmFailure, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import BasicCompactionEngine from '../src/index.ts'
import type { BasicCompactionConfig } from '../src/index.ts'

/** Provider and model of the conversation; its adapter is registered under the same name. */
export const TALK = { provider: 'talk', model: 'talk' }

/** One scripted response. */
export type Reply = (options: GenerateOptions, index: number) => AsyncIterable<StreamChunk>

/** Streams `text` in two deltas, with usage. */
export function writes(text: string): Reply {
  return async function* () {
    const half = Math.ceil(text.length / 2)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: text.slice(0, half) }
    yield { type: 'text-delta', index: 0, text: text.slice(half) }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Ends without content for the given provider failure. */
export function fails(failure: LlmFailure): Reply {
  return async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure } }
  }
}

/** Uses each reply once and repeats the last one. */
export function inTurn(...replies: readonly Reply[]): Reply {
  return (options, index) => {
    const reply = replies[Math.min(index, replies.length - 1)]
    if (reply === undefined) throw new Error('the script holds no reply')
    return reply(options, index)
  }
}

/** One provider whose models share the same metadata and script. */
export class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly reply: Reply,
    private readonly info: Partial<LlmResolvedModelInfo> = {},
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 }, ...this.info })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const index = this.requests.length
    this.requests.push(options)
    yield* this.reply(options, index)
  }

  /** Text of the final message of one request: the summarization directive. */
  directive(index = 0): string {
    const content = this.requests[index]?.messages.at(-1)?.content ?? []
    return content.map(block => block.type === 'text' ? block.text : '').join('')
  }
}

/** Compaction preferences that a test changes at any time. */
export class ScriptedControl extends Service implements CompactionControl {
  preference: CompactionSummaryPreference = { fallback: true }
  sizes: Record<string, CompactAt> = {}
  choices: CompactionBalance = { keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }

  constructor(ctx: Context) {
    super(ctx, 'compactionControl')
  }

  summary(): CompactionSummaryPreference {
    return this.preference
  }

  compactAt(target: { readonly provider: string; readonly model: string }): CompactAt | undefined {
    return this.sizes[`${target.provider}/${target.model}`]
  }

  balance(): CompactionBalance {
    return this.choices
  }
}

/** The composition of one test. */
export interface Harness {
  readonly ctx: Context
  readonly engine: BasicCompactionEngine
  readonly control: ScriptedControl
  /** Every progress update, in order. */
  readonly progress: CompactionProgressUpdate[]
  /** Every logged warning. */
  readonly warnings: string[]
}

/**
 * Mount the engine with its real dependencies.
 * @param adapters - adapters by provider name; `talk` answers the conversation.
 * @param config - engine configuration; automatic listeners stay off unless it enables them.
 * @param Engine - engine class under test.
 * @returns the composition, disposed when the test finishes.
 */
export async function harness(
  adapters: Readonly<Record<string, LlmAdapter>>,
  config: BasicCompactionConfig = {},
  Engine: typeof BasicCompactionEngine = BasicCompactionEngine,
): Promise<Harness> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(TokenMeter)
  for (const [provider, adapter] of Object.entries(adapters)) ctx.llm.registerAdapter([provider], adapter)
  const control = new ScriptedControl(ctx)
  const progress: CompactionProgressUpdate[] = []
  ctx.on('compaction/progress', ({ update }) => { progress.push(update) })
  const warnings: string[] = []
  const engine = new Engine(ctx, { auto: false, ...config })
  ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
  return { ctx, engine, control, progress, warnings }
}

/**
 * Append one user message.
 * @param session - session that receives it.
 * @param tokens - approximate size.
 */
export function ask(session: Session, tokens: number): void {
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'q'.repeat(tokens * 4) }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

/**
 * Append one step: a user message and its answer.
 * @param session - session that receives both.
 * @param tokens - approximate size of the two together.
 * @param turn - open turn that owns the step.
 * @param step - number of the step in that turn.
 */
export function exchange(session: Session, tokens: number, turn: number, step: number): void {
  session.append('step/start', { turn, step })
  ask(session, tokens / 2)
  session.append('assistant/message', {
    turn, step, stream: [],
    message: createAssistantMessage({ content: [{ type: 'text', text: 'a'.repeat(tokens * 2) }], source: TALK }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step })
}

/**
 * One closed turn of a user message and an answer of `tokens` in total, then an open turn.
 * @param ctx - context holding the session store.
 * @param tokens - approximate size of the history.
 * @param open - whether a turn stays open, as automatic compaction needs.
 * @returns the live session.
 */
export async function conversation(ctx: Context, tokens: number, open = true): Promise<Session> {
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('conversation') })
  session.append('turn/start', { turn: 1 })
  session.append('request/header', { reason: 'initial', header: { config: TALK } })
  exchange(session, tokens, 1, 1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  if (open) session.append('turn/start', { turn: 2 })
  return session
}

/**
 * The parts of an idle agent that the engine reads.
 * @param session - session the agent owns.
 * @param selected - model selected for the next request.
 * @param maintenance - agent-owned cancellation of a manual compaction.
 * @returns the agent.
 */
export function agentOf(
  session: Session,
  selected: { provider: string; model: string } = TALK,
  maintenance = new AbortController().signal,
): Agent {
  return {
    id: session.id,
    session,
    options: TALK,
    model: { current: () => selected },
    runMaintenance: <T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> => task(maintenance),
  } as Agent
}

/**
 * Propose a step on one model, as the agent loop does before it commits the claimed input.
 * @param ctx - context of the engine.
 * @param agent - agent taking the step.
 * @param modelSelection - model the step selects.
 * @returns the decision after every listener ran.
 */
export function preStep(
  ctx: Context, agent: Agent, modelSelection: { provider: string; model: string } = TALK,
): Promise<PreStepDecision> {
  return agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    { modelSelection, messages: [], turn: 2, step: 1, signal: new AbortController().signal },
    () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
  )
}
