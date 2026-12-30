/**
 * Prompt-cache refreshes and compaction of Sessions the user has left idle (`ctx.idleContext`).
 * @module @deepseek-ai/dsh-idle-context
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
// Type-only: the Loader's `loader/volatile-update` merge.
import type {} from '@deepseek-ai/cordis-plugin-loader'
// Type-only: the optional settings service's Context merge.
import type {} from '@deepseek-ai/dsh-settings'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { IdleFeed } from './feed.ts'
import { EARLIEST_COMPACT_MS, parseDuration } from './plan.ts'
import type { IdleFacts } from './plan.ts'
import { contextTokens, describeSession, promptTokens, viewSession } from './sessions.ts'
import type { IdleSession } from './sessions.ts'
import { assertSettings, ruleFor } from './settings.ts'
import type {
  IdleRefreshOutcome, IdleRule, IdleStatusFrame, IdleStop, ProviderIdleRules, ResolvedIdleRule,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cache refreshes and compaction of idle Sessions. */
    idleContext: IdleContextService
  }
  interface Events {
    /**
     * Compact the history of an Agent that has been idle for the time the user chose. The compaction backend of the
     * Agent's preset answers without calling `next()`.
     * @param payload.agent - the idle Agent.
     * @param payload.signal - ends when the service stops.
     * Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent.
     * @param next - delegate; the innermost default resolves to `null`, which means that nothing was compacted.
     * @mode waterfall
     */
    'idle-context/compact'(this: Scoped<Agent>, payload: { agent: Agent; signal: AbortSignal }, next: () => Promise<CompactionResult | null>): Promise<CompactionResult | null>
  }
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    /** Repeats a conversation's last request with a one-token reply, so that its prompt cache does not expire. */
    'cache-refresh': true
  }
}

/** Plugin configuration; the settings pages edit every volatile field. */
export interface Config {
  /** Rule of every model; each absent field has its shipped default, and both features are off. */
  rule: Volatile<IdleRule>
  /** Rules by provider id. */
  providers: Volatile<Record<string, ProviderIdleRules>>
  /** Refresh only this many of the most recently used Sessions; 0 sets no limit. */
  maxRefreshedSessions: Volatile<number>
  /** Show what is planned for the open Session below the message box. */
  showStatus: Volatile<boolean>
  /** Longest time a refresh request may take, in milliseconds. */
  requestTimeoutMs: number
  /** Time between two attempts of a failed refresh, in milliseconds. */
  retryDelayMs: number
  /** Attempts after which a refresh that keeps failing stops. */
  maxAttempts: number
  /** Longest time between two looks at the clock, in milliseconds; a computer that slept is noticed after it. */
  checkIntervalMs: number
}

const ruleSchema: z<IdleRule> = z.object({
  refresh: z.boolean(),
  cacheLifetime: z.string(),
  refreshLead: z.string(),
  refreshFor: z.string(),
  refreshLimit: z.number(),
  refreshMinContext: z.string(),
  afterMiss: z.union([z.const('stop'), z.const('continue')]),
  compact: z.boolean(),
  compactAfter: z.string(),
  compactMinContext: z.string(),
})

/** Refreshes prompt caches and compacts idle Sessions; the `idleContext` Remote namespace reports what is planned. */
export class IdleContextService extends TypertRemoteService {
  static inject = ['agents', 'llm', 'typert']

  static Config = z.object({
    rule: ruleSchema.default({}).volatile(),
    providers: z.dict(z.object({ rule: ruleSchema, models: z.dict(ruleSchema) })).default({}).volatile(),
    maxRefreshedSessions: z.natural().default(3).volatile(),
    showStatus: z.boolean().default(true).volatile(),
    requestTimeoutMs: z.natural().min(1).default(60_000),
    retryDelayMs: z.natural().min(1).default(20_000),
    maxAttempts: z.natural().min(1).default(3),
    checkIntervalMs: z.natural().min(1).default(60_000),
  })

  private readonly sessions = new Map<SessionId, IdleSession>()
  /** Last request of each conversation; it becomes part of an {@link IdleSession} once it is answered. */
  private readonly requests = new WeakMap<Agent['session'], GenerateOptions>()
  private readonly feed = new IdleFeed()
  private readonly lifetime = new AbortController()
  private timer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param ctx - Host context.
   * @param config - resolved entry config.
   * @throws {Error} when a stored setting has a value this service cannot apply.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'idleContext')
    assertSettings(config)
    // Outermost, so the candidate arrives parsed; a refused edit leaves the stored settings unchanged.
    ctx.on('internal/config', (fiber, next) => {
      const candidate = next() as Config
      if (fiber === ctx.fiber) assertSettings(candidate)
      return candidate
    }, { prepend: true })
    // The settings page renders its own form, so the generic page must not also generate a raw one.
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => {
      this.feed.allChanged()
      this.schedule()
    })
    ctx.effect(() => () => {
      clearTimeout(this.timer)
      this.lifetime.abort()
      this.feed.close()
      for (const { abort } of this.sessions.values()) abort.abort()
      this.sessions.clear()
    }, 'idle-context: timer and running requests')
    this.observe()
  }

  /** Watch every conversation, whichever preset realm its Agent runs in. */
  private observe(): void {
    const { ctx } = this
    ctx.on('llm/stream', (options, next) => {
      const session = options.sessionId === undefined ? undefined : ctx.agents.get(options.sessionId)?.session
      if (session !== undefined && isAgentLoopRequest(options)) this.requests.set(session, options)
      return next()
    }, { global: true })
    ctx.on('agent/request-finish', async ({ agent, config, reason, usage, startTime }, next) => {
      const action = await next()
      if (action !== undefined || reason.kind === 'error' || reason.kind === 'aborted') return action
      const request = this.requests.get(agent.session)
      this.requests.delete(agent.session)
      // A subagent ends with its task, so nobody returns to its conversation.
      if (agent.session.header.origin !== 'subagent') this.answered(agent, config, request, usage, startTime)
      return action
    }, { global: true })
    ctx.on('agent/status', ({ agent, status }) => {
      const session = this.sessions.get(agent.id)
      if (session?.agent !== agent) return
      if (status === 'running') session.abort.abort()
      this.changed(agent.id)
    }, { global: true })
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.sessions.get(agent.id)?.agent === agent) this.forget(agent.id)
    }, { global: true })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'compaction/summary') return
      const idle = this.sessions.get(session.id)
      if (idle?.agent.session !== session) return
      idle.compacted = true
      idle.request = undefined
      this.changed(session.id)
    }, { global: true })
  }

  /** Start over from an answered request. */
  private answered(
    agent: Agent, { provider, model, reasoningEffort }: { provider: string; model: string; reasoningEffort?: string },
    request: GenerateOptions | undefined, usage: Readonly<TokenUsage> | undefined, startTime: number,
  ): void {
    this.sessions.get(agent.id)?.abort.abort()
    const session: IdleSession = {
      agent, provider, model, answeredAt: startTime, touchedAt: startTime, request,
      facts: undefined, sent: 0, cachedTokens: 0, failures: 0, retryAt: 0, compactFrom: 0,
      refreshStop: undefined, compactStop: undefined, compacted: false, running: undefined, abort: new AbortController(),
    }
    this.sessions.set(agent.id, session)
    void this.readFacts(session, reasoningEffort, contextTokens(usage)).then((facts) => {
      session.facts = facts
      if (this.sessions.get(agent.id) === session) this.changed(agent.id)
    })
  }

  /** Ask the adapter about the cache of a Session's model. */
  private async readFacts(
    { provider, model }: IdleSession, reasoningEffort: string | undefined, size: number | undefined,
  ): Promise<IdleFacts> {
    const known = size === undefined ? {} : { contextTokens: size }
    try {
      const { promptCache, context, reasoning } = await this.ctx.llm.resolveModelInfo(provider, model)
      const reasons = (reasoningEffort ?? reasoning?.defaultEffort ?? 'off') !== 'off'
      return {
        ...known,
        ...context === undefined ? {} : { contextWindow: context.contextWindow },
        repeatable: !(promptCache?.kind === 'timed' && promptCache.reasoningBudget === true && reasons),
        ...promptCache?.kind === 'off' ? { cacheOff: true } : {},
        ...promptCache?.kind === 'timed' ? cacheFacts(promptCache) : {},
      }
    } catch (error) {
      // The rule can still name a lifetime, and the conversation's own requests report the failure.
      this.ctx.logger.debug('idle-context: model "%s" of provider "%s" is not described', model, provider)
      this.ctx.logger.debug(error)
      return { ...known, repeatable: true }
    }
  }

  private forget(sessionId: SessionId): void {
    this.sessions.get(sessionId)?.abort.abort()
    this.sessions.delete(sessionId)
    this.changed(sessionId)
  }

  private changed(sessionId: SessionId): void {
    this.feed.changed(sessionId)
    this.schedule()
  }

  private rule(session: IdleSession): ResolvedIdleRule {
    return ruleFor(this.config, session)
  }

  /** Wait for the next planned step, and look at the clock now and then in case the computer sleeps. */
  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    let due = Number.POSITIVE_INFINITY
    for (const session of this.sessions.values()) {
      if (session.agent.status !== 'idle' || session.running !== undefined) continue
      const view = viewSession(session, this.rule(session))
      due = Math.min(due, view?.refreshAt ?? due, view?.compactAt ?? due)
    }
    if (!Number.isFinite(due)) return
    const waitMs = Math.min(this.config.checkIntervalMs, Math.max(0, due - Date.now()))
    this.timer = setTimeout(() => { this.check() }, waitMs)
    this.timer.unref()
  }

  /** Start every step that is due. */
  private check(): void {
    const now = Date.now()
    // Two looks at the clock lie at most one interval apart, so a longer delay means that the process did not run.
    const slept = (at: number): boolean => now - at > 2 * this.config.checkIntervalMs
    for (const session of this.sessions.values()) {
      if (session.agent.status !== 'idle' || session.running !== undefined) continue
      const rule = this.rule(session)
      const view = viewSession(session, rule)
      if (view === undefined) continue
      const { compactAt, refreshAt, plan } = view
      if (compactAt !== undefined && compactAt <= now) {
        if (slept(compactAt)) {
          // The user may just have come back, so the idle time starts over.
          session.compactFrom = now + Math.min(parseDuration(rule.compactAfter) ?? EARLIEST_COMPACT_MS, EARLIEST_COMPACT_MS)
          this.feed.changed(session.agent.id)
        } else void this.compact(session)
      } else if (refreshAt !== undefined && refreshAt <= now) {
        const stop = this.refreshStop(session, plan.expiresAt, now)
        if (stop === undefined) void this.refresh(session, rule)
        else {
          session.refreshStop = stop
          this.feed.changed(session.agent.id)
        }
      }
    }
    this.schedule()
  }

  /** Why a refresh that is due must not be sent. */
  private refreshStop(session: IdleSession, expiresAt: number | undefined, now: number): IdleStop | undefined {
    if (expiresAt !== undefined && now >= expiresAt) return 'expired'
    const most = this.config.maxRefreshedSessions.get()
    const newer = [...this.sessions.values()].filter(other => other.answeredAt > session.answeredAt && this.rule(other).refresh)
    return most > 0 && newer.length >= most ? 'other-sessions' : undefined
  }

  /** Repeat the last request; never rejects. */
  private async refresh(session: IdleSession, rule: ResolvedIdleRule): Promise<IdleRefreshOutcome> {
    const { request, abort } = session
    if (request === undefined) return 'unavailable'
    session.running = 'refresh'
    this.changed(session.agent.id)
    const startedAt = Date.now()
    const timeout = AbortSignal.timeout(this.config.requestTimeoutMs)
    const { reason, usage } = await this.repeat(request, AbortSignal.any([abort.signal, timeout]))
    session.running = undefined
    // The conversation went on, and its own request keeps the cache.
    if (abort.signal.aborted) return 'unavailable'
    const outcome = this.settleRefresh(session, rule, startedAt, reason, usage)
    this.changed(session.agent.id)
    return outcome
  }

  private settleRefresh(
    session: IdleSession, rule: ResolvedIdleRule, startedAt: number, reason: FinishReason | undefined, usage: TokenUsage | undefined,
  ): IdleRefreshOutcome {
    if (reason === undefined || reason.kind === 'error' || reason.kind === 'aborted') {
      session.failures += 1
      session.retryAt = Date.now() + this.config.retryDelayMs
      if (session.failures >= this.config.maxAttempts) session.refreshStop = 'failed'
      this.ctx.logger.warn(`idle-context: the prompt cache of ${session.provider}/${session.model} was not refreshed: `
        + (reason === undefined ? 'the response had no end' : reason.failure.message))
      return 'failed'
    }
    session.failures = 0
    session.retryAt = 0
    session.sent += 1
    session.touchedAt = startedAt
    const cached = usage?.cacheReadTokens
    session.cachedTokens += cached ?? 0
    // Without a cache figure the provider does not say whether the cache was there.
    if (usage === undefined || cached === undefined || cached * 2 >= promptTokens(usage)) return 'refreshed'
    if (rule.afterMiss === 'stop') session.refreshStop = 'cache-lost'
    return 'cache-lost'
  }

  /** Send a request again with the shortest reply; its text is not used and nothing is written to the Session. */
  private async repeat(request: GenerateOptions, signal: AbortSignal): Promise<{ reason?: FinishReason; usage?: TokenUsage }> {
    let usage: TokenUsage | undefined
    let reason: FinishReason | undefined
    // The runtime reports every failure as the final chunk.
    for await (const chunk of this.ctx.llm.stream({ ...request, maxTokens: 1, purpose: 'cache-refresh', signal })) {
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type === 'finish') reason = chunk.reason
    }
    return { ...reason === undefined ? {} : { reason }, ...usage === undefined ? {} : { usage } }
  }

  /** Ask the backend of the Agent's preset to compact; never rejects. */
  private async compact(session: IdleSession): Promise<void> {
    const { agent } = session
    session.running = 'compact'
    this.changed(agent.id)
    try {
      const result = await agentEvents(this.ctx, agent)
        .waterfall('idle-context/compact', { signal: this.lifetime.signal }, () => Promise.resolve(null))
      if (result === null) session.compactStop = 'nothing-to-compact'
      else session.compacted = true
    } catch (error) {
      session.compactStop = 'failed'
      this.ctx.logger.warn(`idle-context: the idle Session ${agent.id} was not compacted: ${String(error)}`)
    }
    session.running = undefined
    this.changed(agent.id)
  }

  /**
   * Whether a refresh or a compaction of a Session is planned or running, so that its Agent must stay loaded.
   * @param sessionId - the Session.
   * @returns `false` also for a Session without an Agent.
   */
  pending(sessionId: SessionId): boolean {
    const session = this.sessions.get(sessionId)
    if (session === undefined) return false
    const view = viewSession(session, this.rule(session))
    return session.running !== undefined || view?.refreshAt !== undefined || view?.compactAt !== undefined
  }

  /**
   * Follow what is planned for one Session while it is idle and the user wants to see it.
   *
   * The Gateway names this call's Session resource from `sessionId` through the session controller's
   * resolver. The call does not load the Session.
   * @param sessionId - Session to follow.
   * @param signal - Remote generation lifetime.
   * @returns the current status, then every change, until cancellation.
   */
  @Remote({ mode: 'stream' })
  async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<IdleStatusFrame> {
    let sentBefore: string | undefined
    for await (const _change of this.feed.follow(sessionId, signal)) {
      const session = this.sessions.get(sessionId)
      const shown = this.config.showStatus.get() && session?.agent.status === 'idle'
      const status = shown ? describeSession(session, this.rule(session)) : undefined
      const text = JSON.stringify(status ?? null)
      if (text === sentBefore) continue
      sentBefore = text
      yield status === undefined ? { kind: 'none' } : { kind: 'status', now: Date.now(), status }
    }
  }

  /**
   * Refresh the prompt cache of one idle Session now, also when refreshes are off for its model.
   * @param sessionId - the Session.
   * @returns what the request found.
   */
  @Remote
  async refreshNow(sessionId: SessionId): Promise<IdleRefreshOutcome> {
    const session = this.sessions.get(sessionId)
    if (session?.agent.status !== 'idle' || session.running !== undefined) return 'unavailable'
    const outcome = await this.refresh(session, this.rule(session))
    if (outcome === 'refreshed') {
      // The cache is there again, so an earlier stop no longer holds.
      session.refreshStop = undefined
      this.changed(sessionId)
    }
    return outcome
  }
}

/** Read a lifetime the adapter states; one it spells in an unknown way counts as unknown. */
function cacheFacts({ duration, writeCost }: { duration: string; writeCost?: number }): Partial<IdleFacts> {
  const lifetimeMs = parseDuration(duration)
  return { ...lifetimeMs === undefined ? {} : { lifetimeMs }, ...writeCost === undefined ? {} : { writeCost } }
}

export default IdleContextService
