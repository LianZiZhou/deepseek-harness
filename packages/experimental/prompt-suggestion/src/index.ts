/**
 * Cache-reusing single-turn prompt suggestion plugin (#17).
 *
 * After a completed interactive turn, optionally predicts one concise likely
 * next user prompt by replaying the warm conversation prefix (reusing the
 * provider's KV cache) with a trailing suggestion instruction, aborting
 * immediately if the model attempts a tool call, filtering the candidate
 * through a 12-rule quality gate, and backing off on unused streaks or cold
 * caches.
 *
 * @module @deepseek-ai/dsh-prompt-suggestion
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import z from '@deepseek-ai/schemastery'
import {
  BlockAssembler,
  type GenerateOptions,
  type RequestMessage,
} from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { filterPromptSuggestion } from './filter.ts'

export type {
  FilterOptions,
  FilterRejectionRule,
  FilterResult,
} from './filter.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'prompt-suggestion': true
  }
}

/** One active prompt suggestion armed for a Session. */
export interface PromptSuggestion {
  readonly turn: number
  readonly text: string
  readonly createdAt: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    promptSuggestion: PromptSuggestionService
  }
  interface Events {
    /**
     * Emitted whenever a session's armed suggestion changes (or clears to `null`).
     * @param payload.sessionId - the Session whose suggestion changed.
     * @param payload.suggestion - the armed suggestion, or `null` when cleared.
     * @mode emit
     */
    'prompt-suggestion/updated'(payload: { sessionId: SessionId; suggestion: PromptSuggestion | null }): void
  }
}

/** Configuration for {@link PromptSuggestionService}. */
export interface PromptSuggestionConfig {
  /** Enable automatic post-turn suggestion arming. Defaults to `true`. */
  enabled?: boolean
  /** Maximum idle duration (ms) for warm-cache eligibility. Defaults to `300000` (5 min). */
  warmCacheWindowMs?: number
  /** Consecutive ignored suggestions before entering cooldown backoff. Defaults to `3`. */
  maxUnusedStreak?: number
  /** Number of completed turns to skip while backed off after hitting `maxUnusedStreak`. Defaults to `3`. */
  backoffTurns?: number
  /** Maximum output tokens for the suggestion call. Defaults to `48`. */
  maxTokens?: number
}

const SUGGESTION_PROMPT = [
  'Predict the single most likely short follow-up prompt the user would type next.',
  'Reply with ONLY the user prompt text on one line (under 15 words), no quotes, no explanation, and do NOT call any tools.',
  'If no natural follow-up exists, reply with exactly: none',
].join('\n')

interface SessionSuggestionState {
  current: PromptSuggestion | null
  unusedStreak: number
  backoffRemaining: number
  lastAssistantAt: number
  unattended: boolean
  sequence: number
  controller: AbortController | null
}

/** Single-turn cache-reusing prompt suggestion service. */
export class PromptSuggestionService extends Service {
  static inject = ['llm']

  static Config: z<PromptSuggestionConfig> = z.object({
    enabled: z.boolean().default(true),
    warmCacheWindowMs: z.number().step(1).min(0).default(300_000),
    maxUnusedStreak: z.number().step(1).min(1).default(3),
    backoffTurns: z.number().step(1).min(1).default(3),
    maxTokens: z.number().step(1).min(8).max(128).default(48),
  })

  private readonly config: Required<PromptSuggestionConfig>
  private readonly states = new WeakMap<Session, SessionSuggestionState>()
  private readonly activeControllers = new Set<AbortController>()
  private readonly inFlight = new Set<Promise<void>>()
  private readonly now: () => number

  constructor(
    ctx: Context,
    config: PromptSuggestionConfig = {},
    now: () => number = () => Date.now(),
  ) {
    super(ctx, 'promptSuggestion')
    this.now = now
    this.config = {
      enabled: config.enabled ?? true,
      warmCacheWindowMs: config.warmCacheWindowMs ?? 300_000,
      maxUnusedStreak: config.maxUnusedStreak ?? 3,
      backoffTurns: config.backoffTurns ?? 3,
      maxTokens: config.maxTokens ?? 48,
    }

    ctx.effect(() => {
      const stopEvents = ctx.on('session/event', (session, event) => {
        if (event.type === 'assistant/message') {
          this.getState(session).lastAssistantAt = this.now()
          return
        }
        if (event.type === 'turn/start') {
          const state = this.getState(session)
          // If an armed suggestion was not explicitly accepted before the next turn started, count it as unused.
          if (state.current !== null) {
            this.recordUnused(session, state)
          }
          this.clearAndAbort(session)
          return
        }
        if (event.type === 'turn/end' && event.data.reason.kind === 'completed' && this.config.enabled) {
          this.armAfterTurn(session, event.data.turn)
        }
      })
      const stopDisposed = ctx.on('agent/disposed', ({ agent }) => {
        this.clearAndAbort(agent.session)
      })
      return () => {
        stopEvents()
        stopDisposed()
        this.abortAll()
      }
    }, 'prompt-suggestion listeners')
  }

  private getState(session: Session): SessionSuggestionState {
    let state = this.states.get(session)
    if (state === undefined) {
      state = {
        current: null,
        unusedStreak: 0,
        backoffRemaining: 0,
        lastAssistantAt: 0,
        unattended: session.header.origin === 'subagent',
        sequence: 0,
        controller: null,
      }
      this.states.set(session, state)
    }
    return state
  }

  /**
   * Mark a session as unattended (e.g. headless/background daemon), suppressing suggestions.
   * @param session - the Session to mark.
   * @param unattended - whether suggestions are suppressed; `true` also clears the armed suggestion.
   */
  setUnattended(session: Session, unattended: boolean): void {
    const state = this.getState(session)
    state.unattended = unattended
    if (unattended) this.clearAndAbort(session)
  }

  /**
   * Return the currently armed suggestion for a Session.
   * @param session - the Session to read.
   * @returns the armed suggestion, or `null`.
   */
  current(session: Session): PromptSuggestion | null {
    return this.getState(session).current
  }

  /**
   * Inspect backoff/unused-streak telemetry for a Session.
   * @param session - the Session to read.
   * @returns the unused suggestion streak and the remaining backoff turns.
   */
  stats(session: Session): { readonly unusedStreak: number; readonly backoffRemaining: number } {
    const state = this.getState(session)
    return { unusedStreak: state.unusedStreak, backoffRemaining: state.backoffRemaining }
  }

  /**
   * Accept the current suggestion: consumes it and resets the unused streak & backoff.
   * @param session - the Session whose suggestion is accepted.
   * @returns the consumed suggestion, or `null` when none was armed.
   */
  accept(session: Session): PromptSuggestion | null {
    const state = this.getState(session)
    const taken = state.current
    state.current = null
    state.unusedStreak = 0
    state.backoffRemaining = 0
    if (taken !== null) {
      this.ctx.emit('prompt-suggestion/updated', { sessionId: session.id, suggestion: null })
    }
    return taken
  }

  /**
   * Dismiss the current suggestion explicitly and advance the unused streak.
   * @param session - the Session whose suggestion is dismissed.
   */
  dismiss(session: Session): void {
    const state = this.getState(session)
    if (state.current !== null) {
      this.recordUnused(session, state)
    }
    this.clearAndAbort(session)
  }

  /** Await all in-flight suggestion generation calls (useful for tests/shutdown). */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight])
  }

  private recordUnused(_session: Session, state: SessionSuggestionState): void {
    state.unusedStreak += 1
    if (state.unusedStreak >= this.config.maxUnusedStreak) {
      state.backoffRemaining = this.config.backoffTurns
    }
  }

  private clearAndAbort(session: Session): number {
    const state = this.getState(session)
    state.sequence += 1
    if (state.controller !== null) {
      state.controller.abort(new Error('prompt-suggestion superseded'))
      this.activeControllers.delete(state.controller)
      state.controller = null
    }
    if (state.current !== null) {
      state.current = null
      this.ctx.emit('prompt-suggestion/updated', { sessionId: session.id, suggestion: null })
    }
    return state.sequence
  }

  /**
   * Check eligibility gates (unattended, backoff, warm-cache) and launch generation.
   * @param session - the Session whose turn ended.
   * @param turn - the turn that ended.
   * @returns whether generation started.
   */
  armAfterTurn(session: Session, turn: number): boolean {
    const state = this.getState(session)
    if (state.unattended) return false
    if (state.backoffRemaining > 0) {
      state.backoffRemaining -= 1
      if (state.backoffRemaining === 0) state.unusedStreak = 0
      return false
    }
    // Warm-cache gate: only fire while the provider's prompt cache is still warm.
    if (state.lastAssistantAt > 0 && this.now() - state.lastAssistantAt > this.config.warmCacheWindowMs) {
      return false
    }
    const header = session.requestHeader()
    if (header === undefined || !header.config.provider || !header.config.model) return false

    const seq = this.clearAndAbort(session)
    const controller = new AbortController()
    state.controller = controller
    this.activeControllers.add(controller)

    const task = (async () => {
      try {
        const candidate = await this.generateCandidate(session, controller)
        if (controller.signal.aborted || state.sequence !== seq || candidate === null) return
        const previousUserPrompt = this.lastUserPromptText(session)
        const filtered = filterPromptSuggestion(candidate, {
          ...previousUserPrompt === undefined ? {} : { previousUserPrompt },
        })
        if (!filtered.accepted) return
        const suggestion: PromptSuggestion = {
          turn,
          text: filtered.text,
          createdAt: this.now(),
        }
        state.current = suggestion
        this.ctx.emit('prompt-suggestion/updated', { sessionId: session.id, suggestion })
      } catch (error: unknown) {
        this.ctx.logger.debug('prompt-suggestion skipped due to error: %s', String(error))
      } finally {
        this.activeControllers.delete(controller)
        if (state.controller === controller) state.controller = null
      }
    })()

    this.inFlight.add(task)
    void task.finally(() => {
      this.inFlight.delete(task)
    })
    return true
  }

  private lastUserPromptText(session: Session): string | undefined {
    const nodes = session.surface.nodes
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
      const event = session.eventAt(nodes[i]!)
      if (event?.type === 'user/message' && event.data.source.kind === 'user') {
        const text = event.data.content
          .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
          .map(b => b.text)
          .join(' ')
          .trim()
        if (text.length > 0) return text
      }
    }
    return undefined
  }

  private async generateCandidate(
    session: Session,
    controller: AbortController,
  ): Promise<string | null> {
    const header = session.requestHeader()
    if (header === undefined || !header.config.provider || !header.config.model) return null

    // Replay the exact current surface prefix so the provider's KV cache is hit,
    // appending the suggestion directive as the final user message.
    const prefixMessages: RequestMessage[] = []
    for (const seq of session.surface.nodes) {
      // oxlint-disable-next-line typescript/no-deprecated
      const event = session.eventAt(seq)
      if (event === undefined) continue
      if (
        event.type === 'system/message'
        || event.type === 'user/message'
        || event.type === 'assistant/message'
        || event.type === 'tool/result'
      ) {
        const derived = session.deriveEventMessage(event)
        if (derived !== null) prefixMessages.push(derived)
      }
    }
    prefixMessages.push({
      role: 'user',
      content: [{ type: 'text', text: SUGGESTION_PROMPT }],
    })

    const options: GenerateOptions = {
      provider: header.config.provider,
      model: header.config.model,
      messages: prefixMessages,
      toolHistory: session.toolHistory(),
      ...header.tools === undefined ? {} : { tools: [...header.tools] },
      maxTokens: this.config.maxTokens,
      temperature: 0,
      sessionId: session.id,
      purpose: 'prompt-suggestion',
      signal: controller.signal,
    }

    const assembler = new BlockAssembler()
    for await (const chunk of this.ctx.llm.stream(options)) {
      if (controller.signal.aborted) return null
      // Tool-call abort guard: immediately abort if the model attempts a tool call.
      if (
        chunk.type === 'tool-call-delta'
        || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
        || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')
      ) {
        controller.abort(new Error('prompt-suggestion aborted on tool-call output'))
        return null
      }
      assembler.push(chunk)
    }
    if (assembler.finish.kind !== 'stop' && assembler.finish.kind !== 'max-tokens') return null
    return assembler.blocks()
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map(b => b.text)
      .join('')
  }

  private abortAll(): void {
    for (const c of [...this.activeControllers]) {
      c.abort(new Error('prompt-suggestion service disposed'))
    }
    this.activeControllers.clear()
  }
}

export default PromptSuggestionService
