/** 当前 Host 中由服务商指定重试时间、由用户授权的单轮续跑。 */

import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import type { Context } from '@deepseek-ai/cordis'
import { resumeDecision, type Agent, type RequestFinishPayload } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace'
import type { Config } from './index.ts'
import { effectiveMode, indexRateLimits } from './rules.ts'
import type { RateLimitOffer, RateLimitOfferId } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 会话的限流续跑状态和本次授权。 */
    rateLimitResume: RateLimitResumeService
  }
}

interface Waiting {
  kind: 'waiting'
  agent: Agent
  offer: RateLimitOffer
  timer?: ReturnType<typeof setTimeout>
}

type State =
  | { kind: 'resuming'; agent: Agent }
  | {
    kind: 'failed'
    agent: Agent
    turn: number
    failure: LlmFailure
    provider: string
    model: string
    resetAt: number
    enabled: boolean
  }
  | Waiting

/** 同一会话的所有订阅共享一次授权；停止服务即放弃所有等待。 */
export class RateLimitResumeService extends TypertRemoteService {
  static inject = ['agents']

  private readonly states = new Map<SessionId, State>()
  private readonly followers = new Map<SessionId, Set<() => void>>()
  private readonly lifetime: AbortSignal

  /**
   * @param owner - 拥有定时器和会话监听器的 Host 上下文。
   * @param config - 手动继续插件持有的实时偏好和时钟检查间隔。
   */
  constructor(private readonly owner: Context, private readonly config: Config) {
    super(owner, 'rateLimitResume')
    this.lifetime = owner.fiber.signal
    owner.on('agent/request-finish', async (request, next) => {
      const action = await next()
      if (action === undefined && !this.lifetime.aborted && !request.signal.aborted) this.finished(request)
      return action
    }, { global: true, prepend: true })
    owner.on('session/event', (session, event) => {
      const state = this.states.get(session.id)
      if (state?.agent.session === session) this.observed(state, event)
    }, { global: true })
    owner.on('agent/status', ({ agent, status }) => {
      const state = this.states.get(agent.id)
      if (state?.agent !== agent) return
      if (status === 'idle' && state.kind === 'waiting') this.publish(state)
      else if (status === 'idle' || state.kind !== 'resuming') this.clear(agent.id)
    }, { global: true })
    owner.on('agent/disposed', ({ agent }) => {
      if (this.states.get(agent.id)?.agent === agent) this.clear(agent.id)
    }, { global: true })
    owner.on('session/disposed', (session) => {
      if (this.states.get(session.id)?.agent.session === session) this.clear(session.id)
    }, { global: true })
    owner.on('workspace/session-stop', ({ sessionIds }) => {
      for (const id of sessionIds) this.clear(id)
    })
    owner.on('workspace/session-archived', ({ sessionId }) => { this.clear(sessionId) })
    owner.on('workspace/session-release', ({ sessionId }) => { this.clear(sessionId) })
    owner.on('workspace/session-activity', async ({ sessionId }, next) => {
      const rest = await next()
      const state = this.states.get(sessionId)
      if (state?.kind !== 'waiting' || !state.offer.enabled) return rest
      const activity: SessionActivity = { kind: 'rate-limit-resume', items: [{ id: String(state.offer.seq) }] }
      return [activity, ...rest]
    })
    owner.effect(() => () => {
      for (const id of this.states.keys()) this.clear(id)
      this.followers.clear()
    }, 'rate-limit-resume: release pending offers')
  }

  /** 撤销已关闭路由的待续跑轮次。已开始的续跑仍需防止连续自动重试。 */
  cancelDisabled(): void {
    const rules = this.currentRules()
    for (const [id, state] of this.states) {
      if (state.kind === 'resuming') continue
      const route = state.kind === 'failed' ? state : state.offer
      if (!rules || effectiveMode(rules, route) === 'off') this.clear(id)
    }
  }

  /**
   * 订阅单个会话，不加载历史会话，也不恢复上个 Host 的计时。
   * @param sessionId - 目标会话。
   * @param signal - 此订阅的取消信号，不影响其他订阅或已授权的等待。
   * @returns 当前状态及后续变化；没有可用授权时为 null。
   */
  @Remote({ mode: 'stream' })
  async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<RateLimitOffer | null> {
    const lifetime = AbortSignal.any([signal, this.lifetime])
    if (lifetime.aborted) return
    const followers = this.followers.get(sessionId) ?? new Set<() => void>()
    let changed = Promise.withResolvers<void>()
    const wake = (): void => { changed.resolve() }
    this.followers.set(sessionId, followers.add(wake))
    const release = (): void => {
      if (followers.delete(wake) && !followers.size) this.followers.delete(sessionId)
      wake()
    }
    using _abort = addAbortListener(lifetime, release)
    try {
      while (!lifetime.aborted) {
        changed = Promise.withResolvers<void>()
        yield this.current(sessionId)?.offer ?? null
        await changed.promise
      }
    } finally {
      release()
    }
  }

  /**
   * 更改这一次等待，不写偏好。
   * @param sessionId - 目标会话。
   * @param id - 当前 Host 为本次失败生成的唯一标识。
   * @param enabled - 到期时是否继续。
   * @returns 当前授权已设置为指定值时为 true；失效或错轮时为 false。
   */
  @Remote('setEnabled')
  setEnabled(sessionId: SessionId, id: RateLimitOfferId, enabled: boolean): boolean {
    const state = this.states.get(sessionId)
    if (state?.kind !== 'waiting' || state.offer.id !== id) return false
    if (enabled && (state.offer.resetAt <= Date.now() || !this.available(state))) return false
    if (!enabled && state.offer.resetAt <= Date.now()) {
      this.clear(sessionId)
      return true
    }
    if (state.offer.enabled !== enabled) {
      state.offer = { ...state.offer, enabled }
      this.changed(sessionId)
    }
    return true
  }

  private currentRules(): ReturnType<typeof indexRateLimits> | undefined {
    if (!this.config.autoResumeEnabled.get()) return
    return indexRateLimits({
      autoResume: this.config.autoResume.get(),
      rateLimitExceptions: this.config.rateLimitExceptions.get(),
    })
  }

  private finished({ agent, turn, config, reason, endTime }: RequestFinishPayload): void {
    if (reason.kind !== 'error') return
    const { failure } = reason
    const { code, providerRetryAfterMs } = failure
    if ((code !== 'RATE_LIMIT' && code !== 'QUOTA') || providerRetryAfterMs === undefined || providerRetryAfterMs <= 0) return
    const { origin } = agent.session.header
    if (origin === 'subagent' || origin === 'side' || this.owner.agents.get(agent.id) !== agent) return
    const boundary = this.owner.agents.turnBoundaryOf(agent.session)
    if (boundary.openTurnStartSeq === null || boundary.lastTurn !== turn) return
    const resetAt = Math.ceil(endTime + providerRetryAfterMs)
    if (Number.isNaN(new Date(resetAt).getTime()) || resetAt <= Date.now()) return
    const { provider, model } = config
    const route = agent.model.current()
    if (route?.provider !== provider || route.model !== model) return
    const rules = this.currentRules()
    if (!rules) return
    const mode = effectiveMode(rules, config)
    if (mode === 'off') return
    this.states.set(agent.id, {
      kind: 'failed', agent, turn, failure, provider, model, resetAt,
      enabled: mode === 'auto' && this.states.get(agent.id)?.kind !== 'resuming',
    })
  }

  private observed(state: State, event: SessionEvent): void {
    const { agent } = state
    if (state.kind === 'resuming') {
      // 续跑在取得新回复或收到用户输入前再次失败，必须重新取得本次授权。
      if (event.type === 'turn/end' || event.type === 'assistant/message'
        || (event.type === 'user/message' && event.data.source.kind === 'user')) this.clear(agent.id)
      return
    }
    if (event.type === 'model/selection') {
      const route = state.kind === 'failed' ? state : state.offer
      if (event.data.provider !== route.provider || event.data.model !== route.model) this.clear(agent.id)
      return
    }
    if (event.type === 'turn/start' || event.type === 'step/start' || event.type === 'user/message'
      || (event.type === 'agent/inbox/spliced' && event.data.inserted.length)) {
      this.clear(agent.id)
      return
    }
    if (event.type !== 'turn/end') return
    this.clear(agent.id)
    const { turn, reason } = event.data
    if (state.kind !== 'failed' || state.turn !== turn || reason.kind !== 'error') return
    const { failure } = state
    if (reason.error.code !== failure.code || reason.error.providerRetryAfterMs !== failure.providerRetryAfterMs
      || reason.error.requestId !== failure.requestId || reason.error.traceId !== failure.traceId
      || reason.error.status !== failure.status || reason.error.message !== failure.message) return
    const { provider, model, resetAt, enabled } = state
    const waiting: Waiting = {
      kind: 'waiting', agent, offer: { id: brandString<RateLimitOfferId>(randomUUID()), seq: event.seq, provider, model, resetAt, enabled },
    }
    this.states.set(agent.id, waiting)
    if (agent.status === 'idle') this.publish(waiting)
  }

  private publish(state: Waiting): void {
    if (state.timer !== undefined) return
    const { agent, offer } = state
    if (offer.resetAt <= Date.now() || !this.available(state) || resumeDecision(agent).kind !== 'resumable') {
      this.clear(agent.id)
      return
    }
    this.owner.agents.withoutInitiator(() => { this.schedule(state) })
    this.changed(agent.id)
  }

  private available({ agent, offer }: Waiting): boolean {
    if (this.lifetime.aborted || this.owner.agents.get(agent.id) !== agent || agent.status !== 'idle'
      || agent.inbox.nextStep.length || agent.inbox.nextTurn.length
      || this.owner.get('workspaceRegistry')?.archivedSessionIds.includes(agent.id)) return false
    const route = agent.model.current()
    return route?.provider === offer.provider && route.model === offer.model
  }

  private current(id: SessionId): Waiting | undefined {
    const state = this.states.get(id)
    if (state?.kind !== 'waiting' || state.timer === undefined) return
    if (!state.offer.enabled && state.offer.resetAt <= Date.now()) return
    return this.available(state) ? state : undefined
  }

  private schedule(state: Waiting): void {
    const { agent } = state
    const delay = Math.min(this.config.checkIntervalMs, state.offer.resetAt - Date.now())
    state.timer = setTimeout(() => {
      if (this.states.get(agent.id) !== state) return
      if (state.offer.resetAt > Date.now()) {
        this.schedule(state)
        return
      }
      void this.resumeWhenIdle(state)
    }, delay)
    state.timer.unref()
  }

  private async resumeWhenIdle(state: Waiting): Promise<void> {
    const { agent } = state
    try {
      // 维护期间 Agent 也显示 idle，但此时不能开始新轮次。
      if (state.offer.enabled) await agent.whenIdle()
      if (this.states.get(agent.id) !== state) return
      if (state.offer.resetAt > Date.now()) {
        this.schedule(state)
        return
      }
      this.clear(agent.id)
      if (!state.offer.enabled || !this.available(state)) return
      const decision = resumeDecision(agent)
      if (decision.kind !== 'resumable') return
      this.states.set(agent.id, { kind: 'resuming', agent })
      decision.resume()
    } catch (error: unknown) {
      const current = this.states.get(agent.id)
      if (current === state || (current?.agent === agent && current.kind === 'resuming')) this.clear(agent.id)
      if (!this.lifetime.aborted) this.owner.logger.warn(`Session ${agent.id}: automatic resume failed; continue manually. ${String(error)}`)
    }
  }

  private clear(id: SessionId): void {
    const state = this.states.get(id)
    this.states.delete(id)
    if (state?.kind === 'waiting' && state.timer !== undefined) {
      clearTimeout(state.timer)
      this.changed(id)
    }
  }

  private changed(id: SessionId): void {
    for (const wake of this.followers.get(id) ?? []) wake()
  }
}
