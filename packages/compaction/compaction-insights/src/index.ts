/**
 * Scores and compact-at sizes computed from the user's own requests (`ctx.compactionInsights`).
 * @module @deepseek-ai/dsh-compaction-insights
 */

import { scheduler } from 'node:timers/promises'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  compactAtTokens, modelCompactionSizes, type CompactionBalance,
} from '@deepseek-ai/dsh-compaction'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { REQUEST_HISTORY_KEY, requestHistoryDefinition, type RequestHistory, type SessionHistory } from './history.ts'
import { describeModel, type ModelHistory, type ModelSizes } from './insights.ts'
import type { CompactionInsights, ModelInsight } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    compactionInsights: CompactionInsightsService
  }
}

const DAY_MS = 24 * 60 * 60_000
const MINUTE_MS = 60_000

/** Applied while no preferences service is mounted. */
const STANDARD_BALANCE: CompactionBalance = {
  keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true,
}

/** Plugin configuration. */
export interface Config {
  /** 各会话按路由的最后一次有效请求筛选，入选后计入该路由保留的全部请求。 */
  historyDays: number
  /** Minutes between two calculations in the background. */
  refreshMinutes: number
  /** Requests to one model from which its score and its sizes are given. */
  minRequests: number
  /** Most Sessions from the time before this plugin whose logs one calculation reads. */
  backfillSessions: number
}

/** The Sessions one calculation counts. */
interface Collected {
  /** Number of Sessions with a request in the period. */
  readonly sessions: number
  /** 同一会话在用过的每个模型下至多出现一次。 */
  readonly models: readonly ModelHistory[]
  /** Sessions of the period without a stored state, newest first. */
  readonly unread: readonly SessionHeader[]
}

/** Folds the token counts of every Session and computes scores and sizes from them. */
export class CompactionInsightsService extends TypertRemoteService {
  static inject = ['llm', 'sessions', 'sessionData', 'sessionProjections', 'sessionQuery', 'typert']

  static Config = z.object({
    historyDays: z.natural().min(1).default(30),
    refreshMinutes: z.natural().min(1).max(24 * 60).default(60),
    minRequests: z.natural().min(1).default(50),
    backfillSessions: z.natural().default(20),
  })

  private history!: ProjectionHandle<SessionHistory>
  /** Counts read from logs that no stored state covers; `null` for a log that cannot be read. */
  private readonly backfilled = new Map<SessionId, SessionHistory | null | undefined>()
  private readonly lifetime = new AbortController()
  private latest: CompactionInsights | undefined
  private running: Promise<CompactionInsights> | undefined

  /**
   * @param ctx - Host context.
   * @param config - resolved entry config.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'compactionInsights')
    ctx.effect(() => () => { this.lifetime.abort() }, 'compaction-insights: running calculation')
  }

  /** Register the Session state, then compute again and again until disposal. */
  protected async [Service.init](): Promise<void> {
    this.history = await this.ctx.sessionProjections.register(requestHistoryDefinition)
    this.ctx.effect(() => {
      const timer = setInterval(() => { void this.refreshInBackground() }, this.config.refreshMinutes * MINUTE_MS)
      timer.unref()
      return () => { clearInterval(timer) }
    }, 'compaction-insights: refresh timer')
  }

  /**
   * Read the newest result, or compute the first one from the Sessions counted so far.
   * @returns figures of every model used in the period.
   */
  @Remote
  async read(): Promise<CompactionInsights> {
    return this.latest ?? this.running ?? this.compute()
  }

  /**
   * Read some older Sessions that are not counted yet, then compute everything again. Calls during a calculation
   * share its result.
   * @returns the new figures.
   */
  @Remote
  refresh(): Promise<CompactionInsights> {
    this.running ??= this.backfill().then(() => this.compute()).finally(() => { this.running = undefined })
    return this.running
  }

  private async refreshInBackground(): Promise<void> {
    try {
      await this.refresh()
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      this.ctx.logger.warn('compaction-insights: the figures of the user\'s requests were not updated')
      this.ctx.logger.warn(error)
    }
  }

  /** Read logs that no stored state covers, one at a time. */
  private async backfill(): Promise<void> {
    const { signal } = this.lifetime
    const { unread } = await this.collect()
    for (const { id } of unread.slice(0, this.config.backfillSessions)) {
      try {
        this.backfilled.set(id, await this.readLog(id))
      } catch (error) {
        signal.throwIfAborted()
        // A damaged log must not keep the others from being counted, nor be read again every hour.
        this.backfilled.set(id, null)
        this.ctx.logger.debug('compaction-insights: Session "%s" is left out', id)
        this.ctx.logger.debug(error)
      }
      await scheduler.yield()
    }
  }

  /**
   * Fold the log of one stored Session. The lease has its own function, because esbuild rethrows an earlier error from a
   * `using` inside a loop.
   */
  private async readLog(id: SessionId): Promise<SessionHistory | undefined> {
    using observation = await this.ctx.sessionQuery.observeSession(id, { projectionMode: 'none', signal: this.lifetime.signal })
    return observation.data.getState(REQUEST_HISTORY_KEY)?.value as SessionHistory | undefined
  }

  private async compute(): Promise<CompactionInsights> {
    const { historyDays, minRequests } = this.config
    const computedAt = Date.now()
    const { sessions, models: histories, unread } = await this.collect()
    const models: ModelInsight[] = []
    const balance = this.ctx.get('compactionControl')?.balance() ?? STANDARD_BALANCE
    for (const history of histories) {
      models.push(await describeModel(history, await this.sizesOf(history), balance, minRequests))
    }
    this.lifetime.signal.throwIfAborted()
    this.latest = {
      computedAt,
      historyDays,
      minRequests,
      sessions,
      unreadSessions: unread.length,
      models: models.toSorted((left, right) => right.requests - left.requests),
    }
    return this.latest
  }

  /** Gather the token counts of the period without reading a log. */
  private async collect(): Promise<Collected> {
    const { signal } = this.lifetime
    const since = Date.now() - this.config.historyDays * DAY_MS
    const records = await this.ctx.sessionQuery.listSessions(signal)
    const models = new Map<string, ModelHistory & { readonly histories: RequestHistory[] }>()
    let sessions = 0
    const unread: SessionHeader[] = []
    const listed = new Set<SessionId>()
    for (const record of records) {
      const { header } = record
      // Subagents and side conversations end long before they compact.
      if (header.origin === 'subagent' || header.origin === 'side') continue
      listed.add(header.id)
      const history = this.historyOf(header)
      if (history === undefined) {
        if (header.createdAt >= since && isReadable(record)) unread.push(header)
        continue
      }
      if (history === null) continue
      let counted = false
      for (const entry of [history.current, ...history.previous]) {
        if (entry.route === null || entry.lastTime < since) continue
        const { provider, model } = entry.route
        const key = JSON.stringify([provider, model])
        const group = models.get(key) ?? { provider, model, histories: [] }
        group.histories.push(entry)
        models.set(key, group)
        counted = true
      }
      if (counted) sessions += 1
    }
    for (const id of this.backfilled.keys()) if (!listed.has(id)) this.backfilled.delete(id)
    return { sessions, models: [...models.values()], unread }
  }

  /** Token counts of one Session: live, stored, or read from its log earlier; `undefined` without any of them. */
  private historyOf(header: SessionHeader): SessionHistory | null | undefined {
    const live = this.ctx.sessions.get(header.id)
    if (live !== undefined) return this.history.stateOf(live)
    // The service decodes a stored state through the schema of its definition.
    const stored = this.ctx.sessionData.getStatesFromCache(header, [REQUEST_HISTORY_KEY])?.states[REQUEST_HISTORY_KEY]
    return stored as SessionHistory | undefined ?? this.backfilled.get(header.id)
  }

  /** Window and sizes of one model; `undefined` when no adapter knows them now. */
  private async sizesOf({ provider, model }: ModelHistory): Promise<ModelSizes | undefined> {
    try {
      const { context, defaultMaxTokens = 0 } = await this.ctx.llm.resolveModelInfo(provider, model, this.lifetime.signal)
      if (context === undefined) return undefined
      const { contextWindow } = context
      const { defaultTokens, largestTokens } = modelCompactionSizes(this.ctx, { provider, model }, contextWindow, defaultMaxTokens)
      const chosen = this.ctx.get('compactionControl')?.compactAt({ provider, model })
      return {
        contextWindow,
        defaultTokens,
        largestTokens,
        currentTokens: chosen === undefined ? defaultTokens ?? largestTokens : compactAtTokens(chosen, contextWindow, largestTokens),
      }
    } catch (error) {
      // A provider that was removed still has Sessions; their figures need no window.
      this.ctx.logger.debug('compaction-insights: model "%s" of provider "%s" has no known window', model, provider)
      this.ctx.logger.debug(error)
      return undefined
    }
  }
}

/** Whether a log can be read without converting it first. */
function isReadable({ formatStatus }: SessionRecord): boolean {
  return formatStatus !== 'migration-required'
}

export default CompactionInsightsService
