/**
 * Post-turn structured summary plugin (#17).
 *
 * Produces a structured status snapshot (`statusCategory`, `statusDetail`,
 * `needsAction`, `recentAction`) after each completed turn using a fast
 * deterministic heuristic path with an optional LLM structured-JSON fallback,
 * guarded by a per-session supersede sequence counter so stale async writes
 * never overwrite newer turns.
 *
 * @module @deepseek-ai/dsh-turn-summary
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import { BlockAssembler, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionId, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'

/** Durable plugin-record key persisted in the Session log. */
const TURN_SUMMARY_RECORD = 'plugin:turn-summary/entry' as const

/** Closed vocabulary of post-turn session status categories. */
export type TurnStatusCategory = 'working' | 'completed' | 'needs-action' | 'error' | 'aborted'

const ALLOWED_CATEGORIES: ReadonlySet<string> = new Set<TurnStatusCategory>([
  'working', 'completed', 'needs-action', 'error', 'aborted',
])

/** Durable structured summary recorded after a turn settles. */
export interface TurnSummaryRecord {
  readonly turn: number
  readonly statusCategory: TurnStatusCategory
  readonly statusDetail: string
  readonly needsAction: boolean
  readonly recentAction: string
  readonly source: 'heuristic' | 'llm'
  readonly createdAt: number
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'turn-summary': true
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    /** Durable structured status summary persisted after a turn settles. */
    'plugin:turn-summary/entry': TurnSummaryRecord
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    turnSummary: TurnSummaryRecord | null
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    turnSummary: TurnSummaryService
  }
  interface Events {
    /**
     * Emitted when a session's post-turn summary updates.
     * @param payload.sessionId - the Session whose summary updated.
     * @param payload.summary - the updated summary record.
     * @mode emit
     */
    'turn-summary/updated'(payload: { sessionId: SessionId; summary: TurnSummaryRecord }): void
  }
}

/** Configuration for {@link TurnSummaryService}. */
export interface TurnSummaryConfig {
  /** Use LLM structured JSON synthesis for ambiguous completed turns. Defaults to `false` (heuristic only). */
  useLlmFallback?: boolean
  /** Optional explicit provider for LLM fallback; defaults to session request header. */
  provider?: string
  /** Optional explicit model for LLM fallback; defaults to session request header. */
  model?: string
  /** Maximum output tokens for the LLM fallback. Defaults to `180`. */
  maxTokens?: number
}

const TURN_SUMMARY_SYSTEM = [
  'Return strictly one JSON object summarizing the assistant turn:',
  '{"statusCategory":"completed"|"needs-action"|"working"|"error"|"aborted","statusDetail":"<=80 chars","needsAction":boolean,"recentAction":"<=80 chars"}',
  'Return JSON only with no markdown fences or extra commentary.',
].join('\n')

const turnSummaryRecordSchema: zod.ZodType<TurnSummaryRecord> = zod.object({
  turn: zod.number(),
  statusCategory: zod.enum(['working', 'completed', 'needs-action', 'error', 'aborted']),
  statusDetail: zod.string(),
  needsAction: zod.boolean(),
  recentAction: zod.string(),
  source: zod.enum(['heuristic', 'llm']),
  createdAt: zod.number(),
}).strict()

const turnSummaryStateSchema = turnSummaryRecordSchema.nullable()

/** Session projection retaining the most recent post-turn summary record. */
const turnSummaryProjectionDefinition = {
  key: 'turnSummary',
  stateVersion: 1,
  stateSchema: turnSummaryStateSchema,
  init: (): TurnSummaryRecord | null => null,
  apply: (state: TurnSummaryRecord | null, event: SessionEvent): TurnSummaryRecord | null => {
    const record = pluginRecordOf(event)
    if (record?.type !== TURN_SUMMARY_RECORD) return state
    const parsed = turnSummaryRecordSchema.safeParse(record.data)
    return parsed.success ? parsed.data : state
  },
  wire: {
    viewSchema: turnSummaryStateSchema,
    view: (state: TurnSummaryRecord | null): TurnSummaryRecord | null => state,
  },
} satisfies ProjectionDefinition<'turnSummary', TurnSummaryRecord | null>

function clip(text: string, max = 96): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= max) return oneLine
  return `${oneLine.slice(0, Math.max(1, max - 1))}…`
}

/** Extract the final assistant text and tool names from a specific turn. */
function inspectTurnEvents(events: readonly SessionEvent[], turn: number): {
  readonly assistantText: string
  readonly toolNames: readonly string[]
  readonly toolErrorCount: number
} {
  let assistantText = ''
  const toolNames: string[] = []
  let toolErrorCount = 0
  for (const event of events) {
    if (event.type === 'assistant/message' && event.data.turn === turn) {
      const texts = event.data.message.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map(b => b.text)
        .join(' ')
      if (texts.trim().length > 0) assistantText = texts.trim()
    } else if (event.type === 'tool/call' && event.data.turn === turn) {
      toolNames.push(event.data.name)
    } else if (event.type === 'tool/result' && event.data.turn === turn && event.data.message.isError) {
      toolErrorCount += 1
    }
  }
  return { assistantText, toolNames, toolErrorCount }
}

/** Heuristic fast-path classifier for a settled turn. */
function buildHeuristicTurnSummary(
  turn: number,
  reason: TurnEndReason,
  events: readonly SessionEvent[],
): TurnSummaryRecord {
  const { assistantText, toolNames, toolErrorCount } = inspectTurnEvents(events, turn)
  let recentAction: string
  if (toolNames.length > 0) {
    const failedSuffix = toolErrorCount > 0 ? ` (${toolErrorCount} failed)` : ''
    recentAction = clip(`Used ${[...new Set(toolNames)].slice(0, 3).join(', ')}${failedSuffix}`, 80)
  } else if (assistantText.length > 0) {
    recentAction = clip(assistantText, 80)
  } else {
    recentAction = `Completed turn ${turn}`
  }

  switch (reason.kind) {
    case 'aborted':
      return {
        turn,
        statusCategory: 'aborted',
        statusDetail: clip(`Turn interrupted (${reason.reason.kind})`, 80),
        needsAction: true,
        recentAction,
        source: 'heuristic',
        createdAt: Date.now(),
      }
    case 'error':
      return {
        turn,
        statusCategory: 'error',
        statusDetail: clip(reason.error.message || reason.error.code, 80),
        needsAction: true,
        recentAction,
        source: 'heuristic',
        createdAt: Date.now(),
      }
    case 'max-tokens':
      return {
        turn,
        statusCategory: 'needs-action',
        statusDetail: 'Response reached the output token limit',
        needsAction: true,
        recentAction,
        source: 'heuristic',
        createdAt: Date.now(),
      }
    case 'completed':
    default: {
      const asksQuestion = /\?\s*$/.test(assistantText)
        || /\b(would you like|should i|do you want|please confirm|let me know)\b/i.test(assistantText)
      let statusDetail: string
      if (assistantText.length > 0) {
        statusDetail = clip(assistantText, 80)
      } else if (asksQuestion) {
        statusDetail = 'Waiting for user confirmation'
      } else {
        statusDetail = 'Completed turn'
      }
      return {
        turn,
        statusCategory: asksQuestion ? 'needs-action' : 'completed',
        statusDetail,
        needsAction: asksQuestion,
        recentAction,
        source: 'heuristic',
        createdAt: Date.now(),
      }
    }
  }
}

/** Parse and validate structured JSON returned by the optional LLM fallback. */
function parseLlmTurnSummary(
  raw: string,
  turn: number,
): TurnSummaryRecord | null {
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    const parsed: unknown = JSON.parse(cleaned)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    const category = obj['statusCategory']
    const detail = obj['statusDetail']
    const needsAction = obj['needsAction']
    const recentAction = obj['recentAction']
    if (
      typeof category !== 'string'
      || !ALLOWED_CATEGORIES.has(category)
      || typeof detail !== 'string'
      || detail.trim().length === 0
      || typeof needsAction !== 'boolean'
      || typeof recentAction !== 'string'
      || recentAction.trim().length === 0
    ) {
      return null
    }
    return {
      turn,
      statusCategory: category as TurnStatusCategory,
      statusDetail: clip(detail, 80),
      needsAction,
      recentAction: clip(recentAction, 80),
      source: 'llm',
      createdAt: Date.now(),
    }
  } catch {
    return null
  }
}

interface SessionRunState {
  sequence: number
  controller: AbortController | null
}

/** Post-turn structured summary service with supersede race guard. */
export class TurnSummaryService extends Service {
  static inject = ['sessionProjections']
  /**
   * 解析备用模型返回的轮次摘要，JSON 无效或字段不符合要求时返回 `null`。
   * @param raw - 可带代码围栏的 JSON 文本。
   * @param turn - 写入摘要记录的轮次编号。
   * @returns 校验并截短文本后的摘要，或 `null`。
   */
  static readonly parseLlmSummary = parseLlmTurnSummary

  static Config: z<TurnSummaryConfig> = z.object({
    useLlmFallback: z.boolean().default(false),
    provider: z.string(),
    model: z.string(),
    maxTokens: z.number().step(1).min(32).max(512).default(180),
  })

  private readonly config: Required<Pick<TurnSummaryConfig, 'useLlmFallback' | 'maxTokens'>> & {
    readonly provider?: string
    readonly model?: string
  }
  private readonly runStates = new WeakMap<Session, SessionRunState>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly inFlight = new Set<Promise<void>>()
  private readonly projection: Promise<ProjectionHandle<TurnSummaryRecord | null>>

  constructor(ctx: Context, config: TurnSummaryConfig = {}) {
    super(ctx, 'turnSummary')
    this.config = {
      useLlmFallback: config.useLlmFallback ?? false,
      maxTokens: config.maxTokens ?? 180,
      ...config.provider !== undefined ? { provider: config.provider } : {},
      ...config.model !== undefined ? { model: config.model } : {},
    }
    this.projection = ctx.sessionProjections.register(turnSummaryProjectionDefinition)

    ctx.effect(() => {
      const stopEvents = ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/start') {
          this.supersede(session)
          return
        }
        if (event.type === 'turn/end') {
          this.scheduleTurnSummary(session, event.data.turn, event.data.reason)
        }
      })
      const stopDisposed = ctx.on('agent/disposed', ({ agent }) => {
        this.supersede(agent.session)
      })
      return () => {
        stopEvents()
        stopDisposed()
        this.abortAll()
      }
    }, 'turn-summary listeners')
  }

  protected async [Service.init](): Promise<void> {
    await this.projection
  }

  /**
   * Read the latest persisted post-turn summary for a Session.
   * @param session - the Session to read.
   * @returns the latest summary, or `null` before the first one.
   */
  async current(session: Session): Promise<TurnSummaryRecord | null> {
    return (await this.projection).stateOf(session)
  }

  /** Await all currently running background summary tasks (useful for tests/shutdown). */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight])
  }

  private getState(session: Session): SessionRunState {
    let state = this.runStates.get(session)
    if (state === undefined) {
      state = { sequence: 0, controller: null }
      this.runStates.set(session, state)
    }
    return state
  }

  private supersede(session: Session): number {
    const state = this.getState(session)
    state.sequence += 1
    if (state.controller !== null) {
      state.controller.abort(new Error('turn-summary superseded'))
      this.activeControllers.delete(state.controller)
      state.controller = null
    }
    return state.sequence
  }

  private scheduleTurnSummary(session: Session, turn: number, reason: TurnEndReason): void {
    const seq = this.supersede(session)
    const state = this.getState(session)
    // oxlint-disable-next-line typescript/no-deprecated -- Inspecting recent turn events to classify outcome.
    const events = session.snapshotEvents()
    const heuristic = buildHeuristicTurnSummary(turn, reason, events)

    // Fast path: non-completed turns or heuristic-only mode commit on a microtask
    // (avoiding synchronous re-entry into session.append during session/event dispatch).
    if (!this.config.useLlmFallback || reason.kind !== 'completed') {
      const task = Promise.resolve().then(() => {
        if (state.sequence !== seq) return
        appendPluginRecord(session, TURN_SUMMARY_RECORD, heuristic)
        this.ctx.emit('turn-summary/updated', { sessionId: session.id, summary: heuristic })
      })
      this.inFlight.add(task)
      void task.finally(() => {
        this.inFlight.delete(task)
      })
      return
    }

    const controller = new AbortController()
    state.controller = controller
    this.activeControllers.add(controller)

    const task = (async () => {
      try {
        const llmSummary = await this.tryLlmSummary(session, turn, events, controller.signal)
        if (controller.signal.aborted || state.sequence !== seq) return
        const chosen = llmSummary ?? heuristic
        appendPluginRecord(session, TURN_SUMMARY_RECORD, chosen)
        this.ctx.emit('turn-summary/updated', { sessionId: session.id, summary: chosen })
      } catch {
        if (!controller.signal.aborted && state.sequence === seq) {
          appendPluginRecord(session, TURN_SUMMARY_RECORD, heuristic)
          this.ctx.emit('turn-summary/updated', { sessionId: session.id, summary: heuristic })
        }
      } finally {
        this.activeControllers.delete(controller)
        if (state.controller === controller) state.controller = null
      }
    })()

    this.inFlight.add(task)
    void task.finally(() => {
      this.inFlight.delete(task)
    })
  }

  private async tryLlmSummary(
    session: Session,
    turn: number,
    events: readonly SessionEvent[],
    signal: AbortSignal,
  ): Promise<TurnSummaryRecord | null> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return null
    const headerRoute = session.requestHeader()?.config
    const provider = this.config.provider ?? headerRoute?.provider
    const model = this.config.model ?? headerRoute?.model
    if (!provider || !model) return null

    const info = inspectTurnEvents(events, turn)
    const prompt = [
      `Turn: ${turn}`,
      `Tools used: ${info.toolNames.length > 0 ? info.toolNames.join(', ') : 'none'}`,
      `Tool errors: ${info.toolErrorCount}`,
      `Assistant final response: ${clip(info.assistantText, 600)}`,
    ].join('\n')

    const options: GenerateOptions = {
      provider,
      model,
      system: TURN_SUMMARY_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: this.config.maxTokens,
      temperature: 0,
      sessionId: session.id,
      purpose: 'turn-summary',
      signal,
    }
    const assembler = new BlockAssembler()
    for await (const chunk of llm.stream(options)) {
      if (signal.aborted) return null
      assembler.push(chunk)
    }
    if (assembler.finish.kind !== 'stop' && assembler.finish.kind !== 'max-tokens') return null
    const text = assembler.blocks()
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('')
    return parseLlmTurnSummary(text, turn)
  }

  private abortAll(): void {
    for (const c of [...this.activeControllers]) {
      c.abort(new Error('turn-summary service disposed'))
    }
    this.activeControllers.clear()
  }
}

export default TurnSummaryService
