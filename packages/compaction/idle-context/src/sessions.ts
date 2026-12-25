/** What is known about each Session since its last answer, and what a rule makes of it. */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GenerateOptions, TokenUsage } from '@deepseek-ai/dsh-llm'
import { planIdle } from './plan.ts'
import type { IdleFacts, IdlePlan } from './plan.ts'
import type { IdleStatus, IdleStop, ResolvedIdleRule } from './types.ts'

/** One Session from its last answered request until the next one. */
export interface IdleSession {
  readonly agent: Agent
  readonly provider: string
  readonly model: string
  readonly answeredAt: number
  /** The request as the conversation sent it; absent when it was not seen or can no longer be repeated. */
  request: GenerateOptions | undefined
  /** Absent until the adapter described the model. */
  facts: IdleFacts | undefined
  touchedAt: number
  sent: number
  cachedTokens: number
  /** Failures in a row; a success starts over. */
  failures: number
  /** Earliest time of the next refresh after a failure. */
  retryAt: number
  /** Earliest compaction after the Host was not running at the planned time. */
  compactFrom: number
  refreshStop: IdleStop | undefined
  compactStop: IdleStop | undefined
  compacted: boolean
  running: 'refresh' | 'compact' | undefined
  /** Ends the running operation. */
  readonly abort: AbortController
}

/** A Session's rule, and the times that are left of its plan. */
export interface IdleView {
  readonly plan: IdlePlan
  readonly refreshAt: number | undefined
  readonly refreshStop: IdleStop | undefined
  readonly compactAt: number | undefined
  readonly compactStop: IdleStop | undefined
}

/**
 * Count the tokens of one answered request.
 * @param usage - the usage the adapter reported.
 * @returns every prompt token and the reply, or `undefined` without a report.
 */
export function contextTokens(usage: Readonly<TokenUsage> | undefined): number | undefined {
  return usage === undefined ? undefined : promptTokens(usage) + usage.outputTokens
}

/**
 * Count the prompt tokens of one request.
 * @param usage - the usage the adapter reported.
 * @returns uncached, cache-read, and cache-written tokens together.
 */
export function promptTokens(usage: Readonly<TokenUsage>): number {
  return usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
}

/**
 * Apply a rule to a Session.
 * @param session - the idle Session.
 * @param rule - the rule of its model.
 * @returns the plan with everything removed that already happened or stopped, or `undefined` until the model is described.
 */
export function viewSession(session: IdleSession, rule: ResolvedIdleRule): IdleView | undefined {
  const { facts } = session
  if (facts === undefined) return undefined
  const { answeredAt, touchedAt, sent } = session
  // A stopped refresh is planned as if it were turned off, so that the compaction no longer waits for it.
  const refreshing = rule.refresh && session.refreshStop === undefined && session.request !== undefined
  const plan = planIdle({ ...rule, refresh: refreshing }, facts, { answeredAt, touchedAt, refreshes: sent })
  const compactAt = session.compacted || session.compactStop !== undefined ? undefined : plan.compact?.at
  let refreshStop = session.refreshStop ?? plan.refresh?.skip
  if (refreshStop === undefined && session.request === undefined) refreshStop = 'rewritten'
  if (refreshStop === undefined && plan.refresh?.left === 0) refreshStop = 'finished'
  return {
    plan,
    refreshAt: plan.refresh?.nextAt === undefined ? undefined : Math.max(plan.refresh.nextAt, session.retryAt),
    refreshStop: rule.refresh ? refreshStop : undefined,
    compactAt: compactAt === undefined ? undefined : Math.max(compactAt, session.compactFrom),
    compactStop: session.compactStop ?? plan.compact?.skip,
  }
}

/**
 * Describe an idle Session for the clients that follow it.
 * @param session - the idle Session.
 * @param rule - the rule of its model.
 * @returns the status, or `undefined` while neither feature is on or the model is not described yet.
 */
export function describeSession(session: IdleSession, rule: ResolvedIdleRule): IdleStatus | undefined {
  const view = viewSession(session, rule)
  if (view === undefined || !(rule.refresh || rule.compact)) return undefined
  const { plan, refreshAt, refreshStop, compactAt, compactStop } = view
  const { provider, model, answeredAt, running, sent, cachedTokens } = session
  const size = session.facts?.contextTokens
  const left = plan.refresh?.left ?? 0
  const refresh = {
    running: running === 'refresh', sent, cachedTokens,
    ...Number.isFinite(left) ? { left } : {},
    ...refreshAt === undefined ? {} : { nextAt: refreshAt },
    ...refreshStop === undefined ? {} : { stop: refreshStop },
  }
  const compact = {
    running: running === 'compact', done: session.compacted,
    ...compactAt === undefined ? {} : { at: compactAt },
    ...compactStop === undefined ? {} : { stop: compactStop },
  }
  return {
    provider, model, answeredAt,
    ...size === undefined ? {} : { contextTokens: size },
    ...plan.lifetimeMs === undefined || plan.expiresAt === undefined
      ? {}
      : { cache: { lifetimeMs: plan.lifetimeMs, expiresAt: plan.expiresAt } },
    ...rule.refresh ? { refresh } : {},
    ...rule.compact ? { compact } : {},
  }
}
