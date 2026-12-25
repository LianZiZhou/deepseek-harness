/**
 * Basic replay-aware compaction backend.
 *
 * @module @deepseek-ai/dsh-compaction-basic
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { compactionInstruction, CompactionEngine, ManualCompactionError, maxCompactTokens } from '@deepseek-ai/dsh-compaction'
import type {
  CompactAt, CompactionBalance, CompactionProgressUpdate, CompactionResult, CompactionRunTrigger, CompactionTrigger,
  ModelCompactionSizes,
} from '@deepseek-ai/dsh-compaction'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { EpochHeader, Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, errorChain } from '@deepseek-ai/dsh-llm'
import type { LlmCallConfig, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
// Type-only: makes the optional services available to `ctx.get()`.
import type {} from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import type {} from '@deepseek-ai/dsh-idle-context'
import type {} from '@deepseek-ai/dsh-spill'
import { answeredRouteProjectionDefinition } from './answered-route.ts'
import type { AnsweredRoute } from './answered-route.ts'
import { CompactionCircuitBreaker, CompactionPause } from './breakers.ts'
import {
  precomputeThresholdTokens,
  resolveCompactSpec,
  resolveConfig,
  resolveFallbackSpec,
  resolveOptionalSpec,
  resolveQuoteTokens,
  resolveTargetPolicy,
  resolveUserMessageTokens,
  switchCompactAt,
  TargetPressureConfigError,
} from './config.ts'
import {
  CompactionPrecomputer,
  type PrecomputeTrigger,
} from './precompute.ts'
import {
  assertNoActiveCompaction,
  compactSurfaceRegion,
  priceRange,
  selectCompactableRange,
  summarizationInputOf,
} from './region.ts'
import type { CompactableRange } from './region.ts'
import { leavesRoom, pressureRoom, RequestSize } from './pressure-room.ts'
import type { PressureRoom } from './pressure-room.ts'
import { contentText } from './recent-messages.ts'
import type { FileText } from './recent-messages.ts'
import { isSummaryInputFailure, isSummarySizeFailure, summarizeWithLlm } from './summarizer.ts'
import type { SummarizationInput, SummaryCall, SummaryResult, SummaryRoute } from './summarizer.ts'
import type {
  BasicCompactionConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedTargetPolicy,
} from './types.ts'
import { checkpointSummary, surfaceEvent, userMessages } from './user-messages.ts'

export type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedTargetPolicy,
} from './types.ts'
export type {
  BreakerDecision,
  CompactionBreakerOptions,
  SessionBreakerState,
} from './breakers.ts'
export type {
  PrecomputeSnapshot,
  PrecomputeTrigger,
} from './precompute.ts'

type RegionOptions = Parameters<typeof compactSurfaceRegion>[5]

/** How one summary is requested; a background summary is usable only while this stays equal. */
interface SummaryPlan {
  /** Complete summarization directive. */
  readonly instruction: string
  /** First model to ask; `undefined` when neither the configuration nor the conversation names one. */
  readonly route: SummaryRoute | undefined
  /** Whether the user chose `route` in the compaction preferences. */
  readonly chosen: boolean
  /**
   * Model that repeats a failed request: the conversation's own model, for any
   * failure; the model currently selected for the conversation, unless the
   * input was the cause; or none.
   */
  readonly fallback: 'conversation' | 'selected' | 'none'
  /** The conversation's own model, when it has one; its policy sets the output caps of every request except one on the selected model. */
  readonly conversation: SummaryRoute | undefined
}

/** Sizes of one resolved policy that a pressure check compares with, and what a compaction keeps or repeats. */
type PressureSpec = Pick<ResolvedCompactSpec, 'thresholdTokens' | 'largestTokens' | 'retainTokens' | 'userMessageTokens'>

/**
 * Size of the request without the history that a pressure compaction replaces: the system prompt, the tool
 * schemas, the kept tail, and every node no response has followed.
 */
function keptTokens(session: Session, size: RequestSize, { retainTokens }: PressureSpec): number {
  return size.without(selectCompactableRange(session, size.measurement, size.estimate(retainTokens), true))
}

/** Name the size that a request has reached, with the threshold behind it when compaction starts later. */
function startOfCompaction(limitTokens: number, { thresholdTokens }: PressureSpec): string {
  return limitTokens === thresholdTokens
    ? `threshold ${thresholdTokens}`
    : `${limitTokens}, where compaction starts for threshold ${thresholdTokens}`
}

/** What governs the next pressure compaction on one route. */
interface PressureTrigger {
  /** Size the user chose for the route, also while it is paused. */
  readonly compactAt: CompactAt | undefined
  /** Counts the outcome: the pause of that size, or of the configured threshold when there is no size or it is paused. */
  readonly pause: CompactionPause
}

/** Where one route compacts under a {@link PressureTrigger}. */
interface PressureLevel {
  readonly contextWindow: number
  readonly spec: ResolvedCompactSpec
  /** Threshold of the size the user chose, also while it is paused. */
  readonly chosenTokens: number | undefined
  /** Whether steps request no summary. */
  readonly paused: boolean
}

/** A pressure compaction that brought the next request below the limit. */
interface PressureOutcome {
  readonly result: CompactionResult
  /** Whether it leaves enough room below the threshold in force. */
  readonly hasRoom: boolean
  /** Whether it leaves enough room below the size the user chose; `false` without such a size. */
  readonly chosenHasRoom: boolean
}

/** Whether two routes name the same provider and model. */
function sameModel(
  a: Pick<SummaryRoute, 'provider' | 'model'> | undefined,
  b: Pick<SummaryRoute, 'provider' | 'model'> | undefined,
): boolean {
  return a !== undefined && b !== undefined && a.provider === b.provider && a.model === b.model
}

/** Detach a route that names both provider and model; any other value is no route. */
function completeRoute(route: { provider?: string; model?: string } | undefined): SummaryRoute | undefined {
  if (route?.provider === undefined || route.provider.length === 0
    || route.model === undefined || route.model.length === 0) return undefined
  return { provider: route.provider, model: route.model }
}

/**
 * The header a step on a newly selected route will request under, or undefined
 * when the selection keeps the latest durable route. The previous reasoning
 * effort never carries over; a previous output cap carries over only when the
 * caller set it, so the destination adapter materializes its own defaults.
 */
function switchedHeader(previous: EpochHeader | undefined, selection: Readonly<ModelSelection>): EpochHeader | undefined {
  if (previous === undefined || completeRoute(previous.config) === undefined) return undefined
  if (previous.config.provider === selection.provider && previous.config.model === selection.model) return undefined
  const config: LlmCallConfig = { ...previous.config, ...selection }
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort
  if (previous.adapterDefaults?.maxTokens === true) delete config.maxTokens
  const header: EpochHeader = { ...previous, config }
  delete header.adapterDefaults
  return header
}

/** Resolve the exact provider/model durably routed for the latest request. */
function routedTarget(session: Session): SummaryRoute | undefined {
  return completeRoute(session.requestHeader()?.config)
}

/**
 * Output tokens the routed request reserves, which the provider charges to the
 * same window as the prompt. The effective envelope's own cap wins; otherwise
 * the adapter's per-request default, which the adapter materializes when that
 * envelope omits one. No declared cap means no reservation.
 */
function reservedCompletionTokens(header: EpochHeader, defaultMaxTokens: number | undefined): number {
  return header.config.maxTokens ?? defaultMaxTokens ?? 0
}

/**
 * Resolve the route that summarizes the conversation and selects its policy
 * override. The route that last answered already accepted this history; the
 * latest header may name a route whose only request overflowed.
 * @param agent - supplies the latest header and the live fallback options.
 * @param answered - route recorded on the latest assistant message; `null` before the first one.
 * @returns the first complete route among `answered`, the latest header, and the agent options.
 */
function conversationTarget(
  agent: Agent,
  answered: AnsweredRoute,
): SummaryRoute | undefined {
  return completeRoute(answered ?? undefined) ?? routedTarget(agent.session) ?? completeRoute(agent.options)
}

/** Schemas of the policy fields shared by the default policy and exact model overrides. */
const policySchemas = {
  thresholdRatio: z.number(),
  thresholdCapTokens: z.number().step(1).min(1),
  headroomTokens: z.number().step(1).min(0),
  retainTail: z.boolean(),
  retainRatio: z.number(),
  retainTokens: z.number().step(1).min(0),
  quoteRatio: z.number(),
  quoteTokens: z.number().step(1).min(0),
  userMessageTokens: z.number().step(1).min(0),
  quoteBeforeSummary: z.boolean(),
  includeFailedToolCalls: z.boolean(),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  maxTokens: z.number().step(1).min(1),
  minSummaryTokens: z.number().step(1).min(1),
  maxSummaryOmissions: z.number().step(1).min(0),
  summaryToolResultLimits: z.object({
    thresholdChars: z.number().step(1).min(1),
    headChars: z.number().step(1).min(0),
    tailChars: z.number().step(1).min(0),
  }),
  maxPressureFailures: z.number().step(1).min(1),
  maxOverflowRetries: z.number().step(1).min(0),
}

const modelPolicy: z<ModelCompactPolicyConfig> = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  ...policySchemas,
})

/**
 * Dependency-light compaction backend using `ctx.tokenMeter` for pressure,
 * recent-dialogue budgets, cited source events, and summary-convergence pricing.
 *
 * `summarize()` is the sole subclass customization hook; the replay and durable
 * mutation strategy stays fixed so every pricing decision uses the singleton
 * token meter.
 */
export class BasicCompactionEngine extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config: z<BasicCompactionConfig> = z.object({
    ...policySchemas,
    modelPolicies: z.array(modelPolicy),
    userReplyTools: z.array(z.string()),
    saveRecord: z.boolean(),
    auto: z.boolean(),
    maxConsecutiveFailures: z.number().step(1).min(0),
    rapidRefillTurnWindow: z.number().step(1).min(1),
    maxRapidRefills: z.number().step(1).min(0),
    enablePrecompute: z.boolean(),
    precomputeThresholdRatio: z.number(),
    idlePrecomputeDelayMs: z.number().step(1).min(0),
    cacheExpiryPrecomputeMs: z.number().step(1).min(0),
  })

  /** Resolved and validated compaction configuration. */
  readonly config: ResolvedConfig
  /** Per-session consecutive-failure and rapid-refill circuit breakers of the configured threshold (#14). */
  readonly breakers: CompactionCircuitBreaker
  /** Per-session non-blocking background summary precomputer (#14). */
  readonly precomputer: CompactionPrecomputer

  private readonly warnedPressureConfigTargets = new Set<string>()
  private readonly overflowRetries = new WeakMap<Agent, number>()
  private readonly overflowAgents = new WeakMap<Session, Agent>()
  private readonly precomputeTimers = new Map<Session, Set<ReturnType<typeof setTimeout>>>()
  /** Pause of the configured threshold; its breaker is {@link breakers}. */
  private readonly configuredPause: CompactionPause
  /** Pause of the size the user chose. */
  private readonly chosenPause: CompactionPause
  /** Route and user preferences that the pauses of each session belong to. */
  private readonly governedBy = new WeakMap<Session, { readonly target: string; readonly preferences: string }>()
  /** Registered at construction; `summarize()` awaits it, so no read precedes readiness. */
  private readonly answeredRoute: Promise<ProjectionHandle<AnsweredRoute>>

  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    this.breakers = new CompactionCircuitBreaker(this.config)
    this.configuredPause = new CompactionPause(this.breakers)
    this.chosenPause = new CompactionPause(new CompactionCircuitBreaker(this.config))
    this.precomputer = new CompactionPrecomputer()
    this.answeredRoute = this.ctx.sessionProjections.register(answeredRouteProjectionDefinition)
    this.ctx.effect(() => () => {
      this.clearAllPrecomputeTimers()
      this.precomputer.abortAll()
    }, 'compaction-basic precompute cleanup')
    // The user turns idle compaction on in the settings, independently of the pressure policy.
    this.ctx.on('idle-context/compact', ({ agent, signal }) => this.compactWhileIdle(agent, signal, 'idle'))
    if (this.config.auto) this._registerAutomaticCompaction()
  }

  /** Fail plugin activation when the answered-route projection cannot register. */
  protected async [Service.init](): Promise<void> {
    await this.answeredRoute
  }

  /**
   * Register between-step pressure, model-switch pressure, and request-overflow
   * recovery. Pressure and overflow dispatch through `compactIfNeeded`; a model
   * switch prices the step's selected route at pre-step, before the claimed
   * input is committed to the step. All summaries use `summarize`.
   */
  private _registerAutomaticCompaction(): void {
    const { ctx } = this
    const logResult = (result: CompactionResult, trigger: string): void => {
      ctx.logger.info(
        `compaction (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, `
        + `~${result.shadowedTokenCount} tokens)`,
      )
    }

    ctx.on('agent/pre-step', async (
      { agent, signal, modelSelection },
      next,
    ): Promise<PreStepDecision> => {
      if (signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      this.clearPrecomputeTimers(agent.session)
      const switched = switchedHeader(agent.session.requestHeader(), modelSelection)
      if (switched !== undefined) {
        // The step's route is fixed here, and the claimed input is still
        // recoverable: a failure returns it to the queue instead of losing it
        // behind `step/start`. The previous route summarizes the history.
        try {
          const outcome = await this.compactPressure(agent, switched, signal, this.pressureTrigger(agent.session, switched), true)
          if (outcome !== null) logResult(outcome.result, 'model switch')
        } catch (error: unknown) {
          signal.throwIfAborted()
          const message = error instanceof Error ? error.message : String(error)
          throw new LlmError(
            `Could not switch to ${modelSelection.provider}/${modelSelection.model}: the conversation could not be compacted to fit (${message}). `
            + 'Try again, switch back to the previous model, or choose one with a larger context window.',
            'MODEL_SWITCH_COMPACTION_FAILED',
            { cause: error },
          )
        }
        return next()
      }
      try {
        const result = await this.compactIfNeeded(agent, 'pressure', signal)
        if (result !== null) logResult(result, 'step pressure')
      } catch (error: unknown) {
        if (error instanceof TargetPressureConfigError) {
          if (this.warnedPressureConfigTargets.has(error.targetKey)) return next()
          this.warnedPressureConfigTargets.add(error.targetKey)
        }
        const message = error instanceof Error ? error.message : String(error)
        ctx.logger.warn(`step compaction failed: ${message}; continuing the turn`)
      }
      return next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      this.overflowAgents.set(agent.session, agent)
      if (status === 'idle') {
        this.overflowRetries.delete(agent)
        if (this.config.enablePrecompute) {
          this.armIdlePrecomputeTimers(agent)
        }
      } else {
        this.clearPrecomputeTimers(agent.session)
      }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.clearPrecomputeTimers(agent.session)
      this.precomputer.invalidate(agent.session, 'agent disposed')
    })
    // Track turn cadence for rapid-refill breaker, reset overflow retries on
    // successful responses, invalidate precompute on compaction, and trigger
    // non-blocking background precomputation when enabled.
    ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/start') {
        for (const { breaker } of [this.configuredPause, this.chosenPause]) breaker.observeTurn(session, event.data.turn)
        return
      }
      if (event.type === 'compaction/summary') {
        this.precomputer.invalidate(session, 'compaction committed')
        return
      }
      const agent = this.overflowAgents.get(session)
      if (event.type === 'assistant/message') {
        if (agent !== undefined) {
          this.overflowRetries.delete(agent)
          if (this.config.enablePrecompute) {
            void this.maybeSchedulePrecompute(agent, 'api_response')
          }
        }
        return
      }
      if (event.type === 'turn/end' && agent !== undefined && this.config.enablePrecompute) {
        void this.maybeSchedulePrecompute(agent, 'after_turn')
      }
    })

    ctx.on('agent/request-finish', async (
      { agent, reason, signal },
      next,
    ) => {
      // LlmRuntime lowers a request's output cap to the room its input leaves and reports that cap
      // on a reply cut there; the reply is sent again.
      const cut = reason.kind === 'max-tokens' && reason.maxTokens !== undefined
      const overflowed = (reason.kind === 'error' || reason.kind === 'aborted')
        && reason.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
      if ((!cut && !overflowed) || signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      const target = routedTarget(agent.session)
      if (target === undefined) return next()
      const policy = this.targetPolicy(target)
      const retries = this.overflowRetries.get(agent) ?? 0
      if (retries >= policy.maxOverflowRetries) return next()

      // Resolves whether the compaction replaced the surface the retry is built from.
      const recover = async (): Promise<boolean> => {
        const generation = agent.session.surface.replaceGeneration
        let result: CompactionResult | null
        try {
          result = await this.compactIfNeeded(agent, 'context-overflow', signal)
        } catch (recoveryError: unknown) {
          const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
          // A model-free prune can land before later summary work fails. That
          // durable reduction is sufficient retry proof; do not discard it just
          // because the optional second phase threw. Cancellation still wins.
          if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
            ctx.logger.warn(
              `context-overflow compaction failed after durable surface progress: ${message}; `
              + 'retrying from the replacement surface',
            )
            return true
          }
          const unrecovered = cut ? 'sending the request again unchanged' : 'preserving the original request error'
          ctx.logger.warn(
            `context-overflow compaction failed: ${message}; ${signal.aborted
              ? 'cancellation prevents retry'
              : unrecovered}`,
          )
          return false
        }
        if (signal.aborted || agent.session.surface.replaceGeneration <= generation) return false
        if (result !== null) logResult(result, 'context overflow recovery')
        return true
      }

      if (cut) {
        if (selectCompactableRange(agent.session, this.ctx.tokenMeter.measure(agent.session), 0, false) === null) {
          return next()
        }
        // A reply cut at a lowered output cap is sent again once, whether or not the compaction succeeds.
        this.overflowRetries.set(agent, retries + 1)
        return { kind: 'retry', beforeResend: async () => { await recover() } }
      }
      if (!await recover()) return next()
      this.overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  }

  /**
   * Evaluate whether the session has crossed `precomputeThresholdRatio` and, if
   * so, launch non-blocking background summarization for the next compactable
   * span. The background summary prepares for the threshold that the next
   * pressure check applies, and is not requested while that check would request
   * none. Never mutates the Session or throws to callers.
   * @param agent - agent whose next compaction is prepared.
   * @param trigger - why the background summary is considered now.
   * @returns whether a new background request started.
   */
  async maybeSchedulePrecompute(agent: Agent, trigger: PrecomputeTrigger): Promise<boolean> {
    if (!this.config.enablePrecompute || this.balance()?.background === false) return false
    const header = agent.session.requestHeader()
    if (header === undefined || routedTarget(agent.session) === undefined) return false
    const governing = this.pressureTrigger(agent.session, header)
    try {
      const { spec, paused } = await this.pressureLevel(agent.session, header, governing, false)
      if (paused) return false
      const plan = await this.planSummary(agent)
      assertNoActiveCompaction(agent.session, 'precompute compaction')
      const precomputeThreshold = precomputeThresholdTokens(this.config, spec.thresholdTokens)
      const size = new RequestSize(this.ctx.tokenMeter, agent.session, header)
      const room = pressureRoom(spec, keptTokens(agent.session, size, spec))
      if (size.totalTokens < precomputeThreshold + room.limitTokens - spec.thresholdTokens) return false
      if (this.pruningPass(agent.session, size, spec, room).suffices) return false
      const range = selectCompactableRange(agent.session, size.measurement, size.estimate(spec.retainTokens), true)
      if (range === null) return false
      const input = summarizationInputOf(
        this.regionDependencies(agent.session, range.start, range.end), agent.session, range.start, range.end,
      )
      return this.precomputer.schedule(
        agent.session,
        range.start,
        range.end,
        JSON.stringify(plan),
        trigger,
        (sig, report) => this.summarize(input, agent, sig, { reason: 'initial', report }),
      )
    } catch {
      return false
    }
  }

  private armIdlePrecomputeTimers(agent: Agent): void {
    const session = agent.session
    this.clearPrecomputeTimers(session)
    const timers = new Set<ReturnType<typeof setTimeout>>()
    this.precomputeTimers.set(session, timers)
    const addTimer = (delayMs: number, trigger: PrecomputeTrigger): void => {
      if (delayMs <= 0) return
      const handle = setTimeout(() => {
        timers.delete(handle)
        if (agent.status === 'idle') {
          void this.maybeSchedulePrecompute(agent, trigger)
        }
      }, delayMs)
      handle.unref()
      timers.add(handle)
    }
    addTimer(this.config.idlePrecomputeDelayMs, 'idle')
    addTimer(this.config.cacheExpiryPrecomputeMs, 'cache_expired')
  }

  private clearPrecomputeTimers(session: Session): void {
    const timers = this.precomputeTimers.get(session)
    if (timers === undefined) return
    this.precomputeTimers.delete(session)
    for (const handle of timers) clearTimeout(handle)
  }

  private clearAllPrecomputeTimers(): void {
    for (const timers of this.precomputeTimers.values()) {
      for (const handle of timers) clearTimeout(handle)
    }
    this.precomputeTimers.clear()
  }

  /** Context size the user chose for one model; `undefined` leaves the decision to this backend's configuration. */
  private chosenCompactAt(target: SummaryRoute): CompactAt | undefined {
    return this.ctx.get('compactionControl')?.compactAt({ provider: target.provider, model: target.model })
  }

  /** What the user gives up for what; `undefined` without the preference service. */
  private balance(): CompactionBalance | undefined {
    return this.ctx.get('compactionControl')?.balance()
  }

  override configuredSizes(
    target: Pick<SummaryRoute, 'provider' | 'model'>, contextWindow: number, reservedOutputTokens: number,
  ): ModelCompactionSizes {
    if (!this.config.auto) return { defaultTokens: undefined, largestTokens: 0 }
    const policy = resolveTargetPolicy(this.config, target)
    const spec = resolveOptionalSpec(policy, contextWindow, reservedOutputTokens)
    return {
      defaultTokens: spec?.thresholdTokens,
      largestTokens: maxCompactTokens(contextWindow, reservedOutputTokens, policy.minSummaryTokens),
    }
  }

  /** Policy of one conversation model with the amounts the user wants kept. */
  private targetPolicy(target: Pick<SummaryRoute, 'provider' | 'model'>): ResolvedTargetPolicy {
    return resolveTargetPolicy(this.config, target, this.balance())
  }

  /**
   * Decide which threshold and which pause govern the next pressure compaction
   * on one route. Pauses belong to the route and the preferences they were
   * reached under, so a change of either since the last call ends them first; a
   * change of the route leaves the circuit breaker of the configured threshold.
   */
  private pressureTrigger(session: Session, header: EpochHeader): PressureTrigger {
    const target = `${header.config.provider}/${header.config.model}`
    const compactAt = this.chosenCompactAt(header.config)
    const preferences = JSON.stringify([compactAt, this.ctx.get('compactionControl')?.summary(), this.balance()])
    const last = this.governedBy.get(session)
    this.governedBy.set(session, { target, preferences })
    if (last !== undefined && last.preferences !== preferences) {
      this.resetPauses(session)
    } else if (last !== undefined && last.target !== target) {
      this.chosenPause.reset(session)
      this.configuredPause.clearFailures(session)
    }
    const { maxPressureFailures } = this.targetPolicy(header.config)
    const paused = compactAt === undefined || this.chosenPause.cause(session, maxPressureFailures) !== undefined
    return { compactAt, pause: paused ? this.configuredPause : this.chosenPause }
  }

  /** End every pause of one session. */
  private resetPauses(session: Session): void {
    this.configuredPause.reset(session)
    this.chosenPause.reset(session)
  }

  /**
   * Price the threshold of one route, and log each pause once. While the size
   * the user chose is paused, the configured threshold applies when it is
   * larger, else the largest size that can start a compaction; when neither is
   * larger, steps request no summary. A model switch ignores pauses.
   */
  private async pressureLevel(
    session: Session, header: EpochHeader, trigger: PressureTrigger, modelSwitch: boolean, signal?: AbortSignal,
  ): Promise<PressureLevel> {
    const target = header.config
    const targetKey = `${target.provider}/${target.model}`
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    if (info.context === undefined) {
      throw new TargetPressureConfigError(
        targetKey,
        `compaction-basic: no context capacity for ${targetKey}; `
        + 'configure contextWindow on that adapter model',
      )
    }
    const policy = this.targetPolicy(target)
    const { contextWindow } = info.context
    const reservedTokens = reservedCompletionTokens(header, info.defaultMaxTokens)
    const compactAt = modelSwitch
      ? switchCompactAt(policy, contextWindow, reservedTokens, trigger.compactAt)
      : trigger.compactAt
    const spec = resolveCompactSpec(policy, contextWindow, reservedTokens, compactAt)
    const chosenTokens = compactAt === undefined ? undefined : spec.thresholdTokens
    const chosen = { contextWindow, spec, chosenTokens }
    if (modelSwitch || trigger.pause === this.chosenPause) return { ...chosen, paused: false }

    const fallback = chosenTokens === undefined
      ? spec
      : resolveFallbackSpec(policy, contextWindow, reservedTokens, chosenTokens)
    if (chosenTokens !== undefined) {
      this.warnPaused(session, this.chosenPause, policy, `the chosen size of ${chosenTokens} tokens`, fallback === undefined
        ? 'no larger size can start a compaction'
        : `the threshold of ${fallback.thresholdTokens} tokens applies instead`)
    }
    if (fallback === undefined) return { ...chosen, paused: true }
    const paused = this.warnPaused(
      session, this.configuredPause, policy, `${fallback.thresholdTokens} tokens`, 'steps request no summary',
    )
    return { ...chosen, spec: fallback, paused }
  }

  /** Log a pause the first time a step finds it. */
  private warnPaused(
    session: Session, pause: CompactionPause, policy: ResolvedTargetPolicy, size: string, consequence: string,
  ): boolean {
    const cause = pause.cause(session, policy.maxPressureFailures)
    if (cause !== undefined && pause.claimReport(session)) {
      const { provider, model } = policy.target
      this.ctx.logger.warn(
        `automatic compaction of ${provider}/${model} at ${size} is paused ${cause}: ${consequence}. `
        + 'A manual compaction or a changed compaction preference ends the pause.',
      )
    }
    return cause !== undefined
  }

  /**
   * Decide how a summary requested now is written. A model the user chose
   * replaces both the configured summary target and the conversation's route.
   * Choosing the conversation's own model without an effort of its own changes
   * nothing about the request, so its failures follow the conversation's rules.
   * @param agent - supplies the conversation's route.
   * @param request - what the user asked this compaction to keep or drop.
   * @returns the directive, the model, and the handling of a failure.
   */
  private async planSummary(agent: Agent, request?: string): Promise<SummaryPlan> {
    const conversation = conversationTarget(agent, (await this.answeredRoute).stateOf(agent.session))
    const preference = this.ctx.get('compactionControl')?.summary()
    const instruction = compactionInstruction({ guidance: preference?.guidance, request })
    const choice = preference?.route
    if (preference !== undefined && choice !== undefined
      && !(preference.fallback && choice.reasoningEffort === undefined && sameModel(choice, conversation))) {
      return {
        instruction,
        route: {
          provider: choice.provider,
          model: choice.model,
          ...choice.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: brandString<ReasoningEffortId>(choice.reasoningEffort) },
        },
        chosen: true,
        fallback: preference.fallback ? 'conversation' : 'none',
        conversation,
      }
    }
    const policy = this.summaryPolicy(conversation)
    if (choice === undefined && policy.summarizationProvider.length > 0) {
      return {
        instruction,
        route: { provider: policy.summarizationProvider, model: policy.summarizationModel },
        chosen: false,
        fallback: 'none',
        conversation,
      }
    }
    return { instruction, route: conversation, chosen: false, fallback: 'selected', conversation }
  }

  /** Summary settings of one conversation model, or the defaults without one. */
  private summaryPolicy(conversation: SummaryRoute | undefined): ResolvedConfig | ResolvedTargetPolicy {
    return conversation === undefined ? this.config : this.targetPolicy(conversation)
  }

  /**
   * Summarize the replayed conversation region through a direct one-shot
   * `ctx.llm.stream()` call whose prefix reuses the conversation's own system
   * prompt, tools, and messages so the provider's KV cache is not invalidated.
   * The call goes to the model the user chose for summaries, else the
   * configured summary target, else the route recorded on the latest assistant
   * message, then the latest request header, then the agent options.
   *
   * With `fallback` in the user's preference, any failure of the chosen model
   * except cancellation is repeated on the conversation's own route. When that
   * route fails for a reason other than the request's input or cancellation,
   * the call is repeated once on the model currently selected for the next
   * request, under that model's policy. A configured target, or a chosen model
   * without `fallback`, has no other model.
   * Override this sole hook for a template or remote summarizer.
   * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
   * @param agent - supplies the session history, fallback model, and session id.
   * @param signal - optional cancellation forwarded to the adapter.
   * @param call - the user's request for this compaction and the observer of the response; an override that
   *   reports nothing shows no live progress.
   * @returns safe text summary blocks and the exact auxiliary call envelope and output.
   */
  protected async summarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
    call: SummaryCall = { reason: 'initial' },
  ): Promise<SummaryResult> {
    const plan = await this.planSummary(agent, call.request)
    const send = (
      route: SummaryRoute | undefined, reason: SummaryCall['reason'], policy = this.summaryPolicy(plan.conversation),
    ): Promise<SummaryResult> => summarizeWithLlm(this.ctx, policy, input, agent, {
      route,
      chosen: plan.chosen && route === plan.route,
      instruction: plan.instruction,
      reason,
      ...call.report === undefined ? {} : { report: call.report },
    }, signal)

    let { route } = plan
    let { reason } = call
    if (plan.fallback === 'conversation' && route !== undefined) {
      try {
        return await send(route, reason)
      } catch (error: unknown) {
        if (signal?.aborted === true || plan.conversation === undefined) throw error
        this.warnSummaryRetry(error, route, plan.conversation, "conversation's own")
      }
      route = plan.conversation
      reason = 'fallback-model'
    }
    try {
      return await send(route, reason)
    } catch (error: unknown) {
      if (signal?.aborted === true || route === undefined
        || plan.fallback === 'none' || isSummaryInputFailure(error)) throw error
      const selected = completeRoute(agent.model.current())
      if (selected === undefined || sameModel(selected, route) || sameModel(selected, plan.route)) throw error
      this.warnSummaryRetry(error, route, selected, 'selected')
      return send(selected, 'fallback-model', this.summaryPolicy(selected))
    }
  }

  private warnSummaryRetry(error: unknown, failed: SummaryRoute, next: SummaryRoute, role: string): void {
    this.ctx.logger.warn(
      `compaction summary on ${failed.provider}/${failed.model} failed: ${errorChain(error)}; `
      + `retrying on the ${role} model ${next.provider}/${next.model}`,
    )
  }

  /**
   * Compact for replayed step-boundary pressure or one provider-confirmed context
   * overflow. Both triggers price the latest durable routed request envelope;
   * overflow bypasses the normal threshold and the circuit breakers so it can force
   * one useful balanced reduction. Either way the answered history becomes one
   * checkpoint. Pressure leaves tool results no assistant message has followed
   * after the checkpoint; overflow recovery replaces them too.
   * @param agent - agent whose latest durable routed request is measured.
   * @param trigger - normal step-boundary pressure or context-overflow recovery.
   * @param signal - live turn cancellation signal forwarded to summarization.
   * @returns the latest summary compaction result, or `null` when no summary ran.
   */
  override async compactIfNeeded(
    agent: Agent,
    trigger: CompactionTrigger,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const header = agent.session.requestHeader()
    if (header === undefined || routedTarget(agent.session) === undefined) return null
    switch (trigger) {
      case 'pressure':
        return this.compactStepPressure(agent, header, signal)
      case 'context-overflow': {
        const size = new RequestSize(this.ctx.tokenMeter, agent.session)
        await this.ctx.get('toolResultPruner')?.pruneSession(agent.session, { includeRecent: true })
        signal.throwIfAborted()
        size.refresh()
        const range = selectCompactableRange(agent.session, size.measurement, 0, false)
        if (range === null) return null
        const fixedTokens = size.without(range)
        try {
          const result = await this.compactOpenTurnRange(range.start, range.end, agent, 'context-overflow', signal)
          this.configuredPause.recordSuccess(agent.session)
          size.refresh()
          for (const [pause, compactAt] of [
            [this.configuredPause, undefined], [this.chosenPause, this.chosenCompactAt(header.config)],
          ] as const) {
            const spec = this.routedSpec(agent.session, compactAt)
            if (spec !== undefined && leavesRoom(size.totalTokens, spec.thresholdTokens, fixedTokens)) pause.reset(agent.session)
          }
          return result
        } catch (error: unknown) {
          if (!signal.aborted) this.breakers.recordFailure(agent.session)
          throw error
        }
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(trigger, 'compaction trigger')
    }
  }

  /**
   * Step-boundary pressure on the routed model. The pause that governs the step
   * counts the outcome; a failed attempt counts even when its own compaction
   * committed. A compaction that leaves enough room below a threshold is no rapid
   * refill of it, and ends the pause of the size the user chose also when the
   * larger threshold started it.
   */
  private async compactStepPressure(
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const { session } = agent
    const trigger = this.pressureTrigger(session, header)
    try {
      const outcome = await this.compactPressure(agent, header, signal, trigger, false)
      if (outcome === null) return null
      trigger.pause.recordSuccess(session)
      if (outcome.hasRoom) trigger.pause.reset(session)
      if (outcome.chosenHasRoom) this.chosenPause.reset(session)
      return outcome.result
    } catch (error: unknown) {
      if (!(error instanceof TargetPressureConfigError) && !signal.aborted) {
        trigger.pause.recordFailure(session, isSummarySizeFailure(error))
      }
      throw error
    }
  }

  /**
   * Price the proposed header. A step compacts at the threshold, or later when
   * {@link pressureRoom} raises it. Switch checks require history below the
   * threshold and ignore pauses, and a paused step stops after the model-free
   * pass. A threshold that the user chose or `thresholdCapTokens` sets does not
   * decide whether a model can take over: a history the destination has room for
   * proceeds even when it could not be compacted below that size.
   */
  private async compactPressure(
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
    trigger: PressureTrigger,
    modelSwitch: boolean,
  ): Promise<PressureOutcome | null> {
    const { session } = agent
    const size = new RequestSize(this.ctx.tokenMeter, session, header)
    const prune = this.ctx.get('toolResultPruner')
    const { contextWindow, spec, chosenTokens, paused } = await this.pressureLevel(session, header, trigger, modelSwitch, signal)
    assertNoActiveCompaction(session, 'automatic pressure compaction')
    if (size.totalTokens < spec.thresholdTokens) return null
    const fixedTokens = keptTokens(session, size, spec)
    const belowCapacity = chosenTokens !== undefined || spec.capped
    // A switch is refused at a threshold that follows from the window: nothing has been sent to the new model yet,
    // so the results nobody has read can still be cut to fit below it.
    const room = pressureRoom(
      modelSwitch && !belowCapacity ? { ...spec, largestTokens: spec.thresholdTokens } : spec, fixedTokens,
    )
    const { limitTokens, leastHistoryTokens } = room
    if (size.totalTokens < limitTokens) return null
    const mayProceed = (): boolean => modelSwitch && belowCapacity && size.totalTokens < spec.largestTokens

    // The model-free pass and the summary are alternatives: a summary request over an untouched
    // surface reuses the provider's prefix cache and can consume the background summary.
    // The pass runs when it frees enough by itself or nothing else can.
    const compactable = paused ? null : selectCompactableRange(session, size.measurement, size.estimate(spec.retainTokens), true)
    const pass = this.pruningPass(session, size, spec, room)
    // A switch is refused above the limit, so no request to the new model could ever follow the
    // results that a summary must leave whole. They are cut when they leave a checkpoint too little room.
    const includeRecent = modelSwitch && !pass.suffices && room.cramped
    if (prune !== undefined && (pass.suffices || includeRecent || compactable === null)) {
      await prune.pruneSession(session, { includeRecent, freeTokens: pass.freeTokens })
      signal.throwIfAborted()
      assertNoActiveCompaction(session, 'automatic pressure compaction')
      size.refresh()
      if (size.totalTokens < limitTokens) return null
    }
    if (paused) return null

    const range = await this.preparedRange(agent, size, room)
      ?? selectCompactableRange(session, size.measurement, size.estimate(spec.retainTokens), true)
    if (range === null) {
      if (!modelSwitch || mayProceed()) return null
      throw new Error(
        'no safe compaction range can reduce context below threshold '
        + `(${size.totalTokens} estimated tokens >= ${startOfCompaction(limitTokens, spec)})`,
      )
    }
    // What a summary keeps fills the window by itself, and replacing the little history beside it would free
    // too little to matter. Results nobody has read are history at the next step.
    if (!modelSwitch && size.totalTokens - fixedTokens < leastHistoryTokens) return null
    const besideTokens = size.without(range)
    // Less than before when results nobody has read were cut.
    const staysTokens = Math.min(fixedTokens, besideTokens)
    let result: CompactionResult
    try {
      result = await this.compactRange(
        range.start,
        range.end,
        agent,
        {
          owner: 'current-turn',
          stability: 'whole-surface',
          ...modelSwitch ? { trigger: 'model-switch', nextHeader: header } : { trigger: 'pressure' },
          contextWindow,
          thresholdTokens: limitTokens,
          quoteTokens: spec.quoteTokens,
          userMessageTokens: spec.userMessageTokens,
          quoteBeforeSummary: spec.quoteBeforeSummary,
          includeFailedToolCalls: spec.includeFailedToolCalls,
          userReplyTools: this.config.userReplyTools,
          checkpointLimitTokens: size.estimate(limitTokens - besideTokens),
          maxSummaryOmissions: spec.maxSummaryOmissions,
          toolResultLimits: spec.summaryToolResultLimits,
        },
        signal,
      )
    } catch (error: unknown) {
      if (signal.aborted || !mayProceed()) throw error
      this.ctx.logger.warn(
        `model switch compaction failed: ${errorChain(error)}; `
        + `${header.config.provider}/${header.config.model} has room for the history`,
      )
      return null
    }
    size.refresh()
    // Messages newer than a background summary are left for the next compaction, so they do not show that this one
    // had no effect.
    const settledTokens = size.totalTokens - (besideTokens - staysTokens)
    const hasRoom = leavesRoom(settledTokens, spec.thresholdTokens, staysTokens)
    if (size.totalTokens < limitTokens || mayProceed() || (hasRoom && !modelSwitch)) {
      return {
        result,
        hasRoom,
        chosenHasRoom: chosenTokens !== undefined && leavesRoom(settledTokens, chosenTokens, staysTokens),
      }
    }

    throw /* plain-error: Both callers report any failure by its message; the model-switch caller supplies the code. */ new Error(
      'compaction still above threshold '
      + `(${size.totalTokens} estimated tokens >= ${startOfCompaction(limitTokens, spec)})`,
    )
  }

  /**
   * Price the pruning pass that would bring the request down to a useful size. It goes on into the newest
   * results that were read, because a summary would replace them as well, unless a kept tail would hold them.
   * It does not suffice while the user's words are missing that a new checkpoint would repeat, or when the user
   * wants no result shortened before a summary.
   */
  private pruningPass(
    session: Session, size: RequestSize, spec: PressureSpec, room: PressureRoom,
  ): { readonly freeTokens: number; readonly suffices: boolean } {
    const needed = size.estimate(size.totalTokens - room.usefulTokens)
    const freeTokens = spec.retainTokens > 0 ? 0 : needed
    const prunable = this.ctx.get('toolResultPruner')?.prunableTokens(session, { freeTokens }) ?? 0
    const suffices = this.balance()?.trimToolResults !== false && prunable > 0 && prunable >= needed
      && !this.userWordsCrowdedOut(session, size, spec, room)
    return { freeTokens, suffices }
  }

  /**
   * Whether the newest checkpoint left out words of the user because the messages beside it filled the window,
   * and the next checkpoint would have room for them.
   */
  private userWordsCrowdedOut(session: Session, size: RequestSize, spec: PressureSpec, room: PressureRoom): boolean {
    if (room.cramped || spec.userMessageTokens === 0) return false
    const checkpoint = size.measurement.nodes.findLast(({ seq }) => checkpointSummary(session, surfaceEvent(session, seq)) !== undefined)
    if (checkpoint === undefined) return false
    const event = surfaceEvent(session, checkpoint.seq)
    const summary = checkpointSummary(session, event)?.data
    if (event.type !== 'user/message' || summary?.contextTokens === undefined) return false
    if (!pressureRoom(spec, summary.contextTokens.after - size.tokens(checkpoint.tokens)).cramped) return false
    const fileText: FileText = ref => this.ctx.llm.fileRequestText(ref)
    const text = contentText(event.data.content, fileText)
    return userMessages(session, summary.shadowedSeqs, fileText, new Set(this.config.userReplyTools))
      .some(words => !text.includes(words))
  }

  /**
   * The span of the background summary, when replacing it alone leaves enough room. The messages
   * after it stay on the surface, and its checkpoint can take half of what they leave below the limit.
   */
  private async preparedRange(
    agent: Agent, size: RequestSize, { limitTokens, usefulTokens }: PressureRoom,
  ): Promise<CompactableRange | null> {
    if (this.precomputer.peek(agent.session) === undefined) return null
    const prepared = this.precomputer.prepared(agent.session, JSON.stringify(await this.planSummary(agent)))
    if (prepared === undefined) return null
    const range = priceRange(size.measurement, prepared.startSeq, prepared.endSeq)
    return range !== null && (size.without(range) + limitTokens) / 2 <= usefulTokens ? range : null
  }

  /**
   * Compact one inclusive positional range from the agent-owned surface using
   * the effective token meter for all retention and shrink pricing. Reuses a
   * matching precomputed summary when available. Live progress reports the
   * `manual` trigger, because the caller chose the range.
   * @param start - inclusive first surface-node seq.
   * @param end - inclusive last surface-node seq.
   * @param agent - owner of the target session, used by the summarizer.
   * @param signal - optional summarization cancellation signal.
   * @returns the successful durable compaction result.
   */
  override async compactRegion(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    return this.compactOpenTurnRange(start, end, agent, 'manual', signal)
  }

  /** Compact one range inside the open turn under the budgets of the latest routed request. */
  private compactOpenTurnRange(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    trigger: CompactionRunTrigger,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    const budgets = this.routedBudgets(agent.session)
    // A provider that reported an overflow counts more tokens than the estimate, so the checkpoint repeats half as much.
    const share = trigger === 'context-overflow' ? 0.5 : 1
    return this.compactRange(
      start,
      end,
      agent,
      {
        owner: 'current-turn',
        stability: 'whole-surface',
        trigger,
        ...budgets,
        quoteTokens: Math.floor(budgets.quoteTokens * share),
        userMessageTokens: Math.floor(budgets.userMessageTokens * share),
      },
      signal,
    )
  }

  /** Run one region transaction; a committed manual or idle checkpoint ends every pause of step-boundary summaries. */
  private async compactRange(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    options: RegionOptions,
    signal?: AbortSignal,
    request?: string,
  ): Promise<CompactionResult> {
    const result = await compactSurfaceRegion(
      this.regionDependencies(agent.session, start, end, request), agent.session, start, end, agent, options, signal,
    )
    if (options.trigger === 'manual' || options.trigger === 'idle') this.resetPauses(agent.session)
    return result
  }

  /**
   * Force one useful idle-session compaction below the pressure threshold, and
   * resolve only after its standalone marker pair is durably checkpointed. Tool
   * results no assistant message has followed stay after the checkpoint.
   * @param agent - idle agent whose next-turn admission this call reserves.
   * @param signal - cancellation scoped to this compaction request.
   * @param sourceCommandId - initiating command identity for presentation correlation.
   * @param request - what the user asked this summary to keep or drop; blank text asks for nothing.
   * @returns the committed result, or `null` when no safe useful range exists.
   */
  override compactNow(
    agent: Agent,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
    request?: string,
  ): Promise<CompactionResult | null> {
    return this.compactWhileIdle(agent, signal, 'manual', sourceCommandId, request)
  }

  /** Compact an Agent between two turns, for the user or because the user has been away. */
  private compactWhileIdle(
    agent: Agent,
    signal: AbortSignal,
    trigger: 'manual' | 'idle',
    sourceCommandId?: CommandId,
    request?: string,
  ): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const range = selectCompactableRange(
            agent.session,
            this.ctx.tokenMeter.measure(agent.session),
            0,
            true,
          )
          if (range === null) {
            assertNoActiveCompaction(agent.session, 'manual compaction')
            return null
          }
          return await this.compactRange(
            range.start,
            range.end,
            agent,
            {
              owner: null,
              stability: 'selected-span',
              trigger,
              ...this.routedBudgets(agent.session),
              ...sourceCommandId === undefined ? {} : { sourceCommandId },
              flush: async () => {
                await this.ctx.sessions.flush(agent.session)
              },
            },
            operationSignal,
            request,
          )
        } catch (error: unknown) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError(
              'cancelled',
              'manual compaction was cancelled',
              { cause: error },
            )
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error: unknown) {
      throw new ManualCompactionError(
        'busy',
        'manual compaction requires an idle agent with no waking queued work',
        { cause: error },
      )
    }
  }

  /**
   * Recent-dialogue settings, summary retry limits, and known capacity under the
   * latest routed request's policy and context window. The log alone supplies the
   * capacity: `request/context` its window, and the header its output reservation.
   */
  private routedBudgets(session: Session): Pick<
    RegionOptions,
    'quoteTokens' | 'userMessageTokens' | 'quoteBeforeSummary' | 'includeFailedToolCalls' | 'userReplyTools'
    | 'maxSummaryOmissions' | 'toolResultLimits' | 'contextWindow' | 'thresholdTokens'
  > {
    const target = routedTarget(session)
    const contextWindow = session.requestContext()?.contextWindow
    const policy = target === undefined ? this.config : this.targetPolicy(target)
    const spec = target === undefined ? undefined : this.routedSpec(session, this.chosenCompactAt(target))
    return {
      quoteTokens: spec?.quoteTokens ?? resolveQuoteTokens(policy, contextWindow),
      userMessageTokens: spec?.userMessageTokens ?? resolveUserMessageTokens(policy, contextWindow),
      quoteBeforeSummary: policy.quoteBeforeSummary,
      includeFailedToolCalls: policy.includeFailedToolCalls,
      userReplyTools: this.config.userReplyTools,
      maxSummaryOmissions: policy.maxSummaryOmissions,
      toolResultLimits: policy.summaryToolResultLimits,
      ...contextWindow === undefined ? {} : { contextWindow },
      ...spec === undefined ? {} : { thresholdTokens: this.startTokens(session, spec) },
    }
  }

  /** Request size at which the next pressure check would compact the session. */
  private startTokens(session: Session, spec: ResolvedCompactSpec): number {
    const size = new RequestSize(this.ctx.tokenMeter, session)
    return pressureRoom(spec, keptTokens(session, size, spec)).limitTokens
  }

  /**
   * Budgets of the latest routed request from the log alone, or `undefined` without a route or a known
   * window. A window without a pressure budget has none either; it still takes an explicit compaction.
   */
  private routedSpec(session: Session, compactAt: CompactAt | undefined): ResolvedCompactSpec | undefined {
    const header = session.requestHeader()
    const target = routedTarget(session)
    const contextWindow = session.requestContext()?.contextWindow
    if (header === undefined || target === undefined || contextWindow === undefined) return undefined
    return resolveOptionalSpec(
      this.targetPolicy(target), contextWindow, reservedCompletionTokens(header, undefined), compactAt,
    )
  }

  /** Bind the effective token meter, the live progress event, and the dynamically dispatched summarizer hook. */
  private regionDependencies(
    session: Session,
    start: SessionSeq,
    end: SessionSeq,
    request?: string,
  ): Parameters<typeof compactSurfaceRegion>[0] {
    let consumedPrecompute = false
    let reportedListenerFailure = false
    const progress = (update: CompactionProgressUpdate): void => {
      try {
        this.ctx.emit('compaction/progress', { session, update })
      } catch (error: unknown) {
        // A display must not decide whether a compaction succeeds. A failing listener usually fails on every chunk.
        if (reportedListenerFailure) return
        reportedListenerFailure = true
        this.ctx.logger.warn(`compaction progress listener failed: ${errorChain(error)}`)
      }
    }
    return {
      meter: this.ctx.tokenMeter,
      fileText: ref => this.ctx.llm.fileRequestText(ref),
      progress,
      summarize: async (input, owner, reason, report, abort) => {
        if (!consumedPrecompute) {
          consumedPrecompute = true
          if (this.precomputer.peek(owner.session) !== undefined) {
            const plan = JSON.stringify(await this.planSummary(owner, request))
            const precomputed = await this.precomputer.consume(owner.session, start, end, plan, abort, (update, replayed) => {
              report(update.kind === 'request' ? { ...update, precomputed: replayed } : update)
            })
            abort?.throwIfAborted()
            if (precomputed !== null) return precomputed
          }
        }
        return this.summarize(input, owner, abort, {
          reason,
          ...request === undefined ? {} : { request },
          report: (update) => { report(update.kind === 'request' ? { ...update, precomputed: false } : update) },
        })
      },
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', {
        session: agent.session,
        sourceEventSeqs,
        error,
        ...signal === undefined ? {} : { signal },
      }, () => false),
      shorten: (content, limits) => this.ctx.get('toolResultPruner')?.pruneContent(content, limits) ?? null,
      saveRecord: async (compactionId, render, signal) => {
        const store = this.config.saveRecord ? this.ctx.get('spillStore') : undefined
        if (store === undefined) return undefined
        try {
          return await untilAborted(store.saveText({
            owner: { sessionId: session.id },
            source: { kind: 'compaction-record', compactionId },
            suggestedName: 'conversation.txt',
            content: render(),
          }), signal)
        } catch (error: unknown) {
          signal?.throwIfAborted()
          // The checkpoint then names no copy of this span; the Session log still holds it.
          this.ctx.logger.warn(`compaction cannot save the messages it replaces: ${errorChain(error)}`)
          return undefined
        }
      },
    }
  }
}

/** Settle with `work`, or reject with the signal's reason once it aborts; the work itself continues. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work
  const aborted = Promise.withResolvers<never>()
  const abort = (): void => { aborted.reject(signal.reason) }
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([work, aborted.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export default BasicCompactionEngine
