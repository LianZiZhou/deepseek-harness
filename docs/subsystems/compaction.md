# Compaction

English | [中文](compaction.zh.md)

The compaction seam — a [capability seam](../glossary.md#capability-seam) split like bash: Service Definition ([dsh-compaction](../../packages/compaction/compaction), `ctx.compaction`), Service Provider (a backend such as [dsh-compaction-basic](../../packages/compaction/compaction-basic)), and human Consumer ([dsh-command-compact](../../packages/compaction/command-compact)). Compaction is **one optional capability**, not part of the agent-loop spine — so its vocabulary lives here, not in [core.md](core.md). A tokenizer- or template-based backend is a sibling package implementing the same interface. Unlike bash, the interface necessarily depends on `dsh-session` and `dsh-llm`: its verbs act on an agent-owned `Session`, and its durable summary event uses the `ContentBlock` vocabulary (see the [compaction capability-seam reference](../../packages/compaction/compaction/README.md)).

Source: [`packages/compaction/compaction/src/types.ts`](../../packages/compaction/compaction/src/types.ts)

## The `compaction/*` session events

Compaction extends [`SessionEventMap`](session.md) with three event types via declaration merging. All three are **log-only** — they record the lock, summary, selected range, shadowed event seqs, token count, and model call without joining the surface. `SurfaceEventType` is deliberately NOT extended (only message-producing events reach the model), so the summary itself rides on a separate `user/message` with `surfaceOp: { op: 'replace', startSeq, endSeq }`. The next model attempt consolidates current system instructions through ordinary `system/message` replacements. The [historical Agent Note](../../.agents/notes/archived/feature/2026-06-18-compaction-capability-seam.md) records the rationale for reusing `user/message`.

| Event | Payload | Role |
|---|---|---|
| `compaction/start` | `{ turn }` | acquires the log-recorded lock; a number identifies the open automatic turn, while `null` identifies a standalone manual attempt |
| `compaction/summary` | `{ summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, omittedSeqs?, toolResultLimits?, shadowedTokenCount, instruction?, contextTokens?, provider, model, reasoningEffort?, maxTokens?, usage?, records? }` | the safe summary projection, optional complete provider output and usage, an `llmStreamCall: true` marker when producing the result consumed exactly one call through this context's `ctx.llm.stream()` (which requires complete `rawOutput`), the shadowed surface-boundary pair (`start`/`end` seqs — a position span, not a numeric interval), the shadowed seqs in surface order, the subset of them the summary request left out (`omittedSeqs`) and the character budgets its long tool results were cut to (`toolResultLimits`) when that request did not fit its model, the estimated token count, the complete summarization directive when it differs from the shipped one (`instruction`), the estimated size of the next model request before and after the replacement (`contextTokens`), the saved copies of the replaced messages that the checkpoint names (`records`, oldest part first), and the summarize call's envelope (`provider`, `model`, plus the reasoning effort the user chose for summaries and its generation cap when one applied) — logged so the one-shot request is reconstructable from log + code (the reconstructability Agent Note); unmarked `rawOutput` does not identify the call path |
| `compaction/end` | `{ turn, error? }` | releases the lock with the same numeric-or-null owner (`error` records an unsuccessful attempt) |

The lock brackets the **whole** operation: `compaction/start` is appended first, then summarization, the `compaction/summary` record, and the `user/message` replacement all land, and only then `compaction/end`. Releasing the lock last turns a crash mid-operation into a detectable orphaned lock (a `compaction/start` with no matching `compaction/end`) rather than a `compaction/end` that falsely claims compaction finished.

The markers are lock time points, not an exclusive container. An unrelated idle injection can appear between a standalone manual start and end while summarization is pending. The manual path revalidates only its selected positional span, so that injected context survives after the replacement checkpoint. A live unmatched start blocks every entry point; an unmatched start before a newer `session/end-seed` is stale evidence from a prior lifecycle and is ignored.

These variants are merged inside a `declare module '@deepseek-ai/dsh-session/types'` block, so — unlike the top-level types on the other subsystem pages — they are not pasted as a drift-checked ` ```ts type-equiv ` block (the `verify-type-equiv` extractor matches only top-level declarations by name). The payload table above is the catalog entry; follow the source link for the authoritative fields.

<a id="image-offload"></a>
## Image offload

`compaction-image-offload` owns the `image/offload` declaration and its pure message projection. Each target identifies a current input node and exact depth-first image occurrences. The event preserves node and message identities and carries no `surfaceOp`. The [package README](../../packages/compaction/compaction-image-offload/README.md) owns recovery policy, registration, and detached replay.

```ts type-equiv
/** Exact input-image occurrences selected by one durable offload decision. */
interface ImageOffloadTarget {
  /** Current message-producing event containing these occurrences. */
  seq: SessionSeq
  /** Zero-based depth-first image indexes within the immutable message. */
  imageIndexes: number[]
}
```

## `CompactionResult`

What a successful compaction returns to its caller: the bookkeeping-event seqs, safe summary projection, shadowed range and seqs, and estimated token count.

```ts type-equiv
/** Result of a successful compaction operation. */
interface CompactionResult {
  /** Stable identity shared by this compaction's complete durable lifecycle. */
  compactionId: CompactionId
  /** Human command that initiated this compaction, when it was manual. */
  sourceCommandId?: CommandId
  /** The seq of the appended `compaction/start` event. */
  startSeq: SessionSeq
  /** The seq of the appended `compaction/summary` event. */
  summarySeq: SessionSeq
  /** The seq of the appended `compaction/end` event. */
  endSeq: SessionSeq
  /** The summary content blocks produced by the backend. */
  summary: ContentBlock[]
  /**
   * The surface-boundary pair that was shadowed: the seqs of the first
   * (`start`) and last (`end`) surface nodes of the replaced range. A
   * surface-POSITION span, not a numeric seq interval — after a prior replace
   * lands a fresh high-seq summary node at an older range's position, `start`
   * can be GREATER than `end`. {@link CompactionResult.shadowedSeqs} is the
   * authoritative set of shadowed nodes, in surface order.
   */
  shadowedRange: { start: SessionSeq; end: SessionSeq }
  /** The seqs of all shadowed surface nodes, in surface order. */
  shadowedSeqs: SessionSeq[]
  /** Estimated token count of the shadowed content. */
  shadowedTokenCount: number
}
```

## The service

Automatic callers state why policy is running; implementations may treat confirmed overflow more aggressively than ordinary pressure.

```ts type-equiv
/** Why automatic policy is asking a backend to consider compaction. */
type CompactionTrigger = 'pressure' | 'context-overflow'
```

`CompactionEngine` exposes `compactIfNeeded(agent, trigger, signal)` for automatic `pressure` or `context-overflow` policy, `compactNow(agent, signal, sourceCommandId?, request?)` for one useful idle-session reduction even below pressure, where `request` says what this summary should keep or drop, and `compactRegion(...)` for an explicit inclusive balanced range that excludes the initial system message. `compactNow()` runs as agent maintenance between turns, returns `null` without writing when no useful range exists, records a standalone `turn: null` bracket before summarization, and flushes a closed attempt before later queued prompts may derive from the new surface. Every backend creates its replacement `user/message` source with `compactCheckpointSource(compactionId, sourceCommandId?)`. Client programs name `CompactionCheckpointSource` and the compaction event vocabulary through the type-only `@deepseek-ai/dsh-compaction/types` subpath; the cordis-free `@deepseek-ai/dsh-compaction/checkpoint` subpath exports the constructor, `CompactionCheckpointSource`, and `isCompactCheckpointSource()` for wire and host consumers, and the package root re-exports them for host consumers. The required transaction identity correlates the replacement checkpoint, while the predicate keeps recognition independent of any one backend. Implementations must forward the supplied signal to summarization. The seam owns no pricing API: the singleton [`ctx.tokenMeter`](token-meter.md) directly owns estimation and replay, while `dsh-compaction-basic` owns retention, event sequencing, routed summarization calls, and their configuration. The optional `configuredSizes()` returns `ModelCompactionSizes`: `defaultTokens` is the deployed pressure threshold before user preferences, or `undefined` if none applies; `largestTokens` is the selection limit, zero if disabled.

Expected manual failures use `ManualCompactionErrorCode`:

```ts type-equiv
/** Expected failure classes for an explicit idle-session compaction request. */
type ManualCompactionErrorCode =
  | 'busy'
  | 'cancelled'
  | 'changed'
  | 'summary'
  | 'commit'
  | 'persistence'
```

`changed` and `summary` close and persist the failed attempt without a summary replacement; image omissions recorded during recovery remain effective. `commit` may follow partial mutation; `persistence` means the in-memory bracket closed but its flush failed. Cancellation remains separate and throws the exact abort reason after required cleanup.

Pressure compaction runs at `agent/pre-step`, against the committed request header or, after a model switch, against the destination that the step selected. Unless an explicit summary target is configured, every summary in a session that holds an assistant message uses the route that produced the latest one, so a destination whose first request overflowed does not summarize its own overflow; when that route fails for a reason other than the request's input or cancellation, compaction-basic retries once on the currently selected model; a failed switch preserves that header and any completed reductions. Once pressure qualifies, compaction-basic asks the optional [`ctx.toolResultPruner`](../../packages/compaction/compaction-tool-result-pruner/README.md) what a pass would free, prunes when that alone suffices, and otherwise summarizes the unpruned history; canonical overflow prunes first in any case. Either way it remeasures through `ctx.tokenMeter`, and pruning can advance the surface without a summary. Failed-request recovery runs through `agent/request-finish` after the failed step closes and returns a retry action only when the surface replacement generation advances, even if later summary work throws after pruning; cancellation still wins. `LlmRuntime` lowers the output cap of a request to the room its input leaves ([LLM service](../../packages/llm/llm/README.md#failures-and-recovery)). With `auto` on, when a reply stops with `max-tokens` and its finish reason carries the lowered cap as `maxTokens`, compaction-basic's `agent/request-finish` listener uses one overflow retry and returns a retry action whose `beforeResend` compacts after the loop logs the discarded attempt, so the request is sent again even when the generation does not advance ([behavior](../../packages/compaction/compaction-basic/README.md#use-this-package)). Region boundaries preserve tool-call/result pairing but not whole turns, allowing early closed steps of one oversized turn to compact. `dsh-compaction-basic` owns thresholds, the retention form and its budgets, overflow caps, and failure handling.

The Service Definition exports `toolPairingBalancedBefore(session, seq)` and `toolPairingBalancedAfter(session, seq)` for the tool-call/result pairing checks before and after a seq. Both validate current surface membership and reject missing seqs and orphan results; the [package contract](../../packages/compaction/compaction/README.md#tool-pairing-boundaries) defines their cache behavior.

<a id="user-preferences"></a>
## User preferences

`ctx.compactionControl` holds what the user decided about compaction. It is optional: a backend reads it with `ctx.get('compactionControl')` each time it plans a compaction, and its own configuration decides whatever the user left open. [`dsh-compaction-control`](../../packages/compaction/compaction-control/README.md) provides it, and [compaction-basic](../../packages/compaction/compaction-basic/README.md#use-this-package) describes how the shipped backend applies each choice. When compactions at a chosen size keep failing or free too little, that backend pauses the size and starts compaction at a larger one: its configured threshold, or the largest size the model can use.

```ts type-equiv
/** Model that writes summaries in place of the conversation's own model. */
interface CompactionSummaryRoute {
  readonly provider: string
  readonly model: string
  /** Reasoning effort sent with the request; absent uses the adapter's default. */
  readonly reasoningEffort?: string
}
```

```ts type-equiv
/** How the user wants summaries written. */
interface CompactionSummaryPreference {
  /** Absent when the conversation's own model writes the summary. */
  readonly route?: CompactionSummaryRoute
  /** Whether a failed request on `route` is repeated on the conversation's own model. */
  readonly fallback: boolean
  /** Replaces the shipped guidance of the summarization directive; absent keeps it. */
  readonly guidance?: string
}
```

```ts type-equiv
/** A parsed compact-at value: an absolute token count, or a percentage of the context window. */
type CompactAt =
  | { readonly kind: 'tokens'; readonly tokens: number }
  | { readonly kind: 'percent'; readonly percent: number }
```

```ts type-equiv
/** How the user balances what a compaction keeps against its cost and its waiting time. */
interface CompactionBalance {
  /** The newest messages and tool calls that a checkpoint repeats after the summary. */
  readonly keepRecent: Exclude<CompactionKeepAmount, 'more'>
  /** The user's earlier words that a checkpoint repeats. */
  readonly keepUserMessages: Exclude<CompactionKeepAmount, 'none'>
  /** `false` never requests a summary before compaction starts; `true` leaves the choice to the backend's configuration. */
  readonly background: boolean
  /** `false` summarizes at once instead of first shortening old tool results where that frees enough room. */
  readonly trimToolResults: boolean
}
```

```ts type-equiv
/** Preferences a compaction backend applies to the compactions it runs. */
interface CompactionControl {
  /**
   * Read the current summary preference.
   * @returns the summary model, fallback choice, and guidance.
   */
  summary(): CompactionSummaryPreference
  /**
   * Read the context size at which one model compacts automatically.
   * @param target - exact provider and model of the conversation.
   * @returns the most specific choice among the model, its provider, and the global default; `undefined` when the user made none.
   */
  compactAt(target: { readonly provider: string; readonly model: string }): CompactAt | undefined
  /**
   * Read what the user gives up for what.
   * @returns the amounts kept word for word and the two choices of how a compaction runs.
   */
  balance(): CompactionBalance
}
```

<a id="figures-of-the-users-own-requests"></a>
## Figures of the user's own requests

`ctx.compactionInsights` measures how the user's Sessions use each model's window. A Session projection folds the token counts of requests and the sizes and durations of compactions; the service computes a score and the price of other compact-at sizes from them in the background. No compaction reads the result: the settings page shows it, and a size changes only when the user applies one. [`dsh-compaction-insights`](../../packages/compaction/compaction-insights/README.md) owns the calculation, its limits, and what is kept.

<a id="idle-conversations"></a>
## Idle conversations

`ctx.idleContext` acts on a Session that the user has left: it repeats the last request before the provider's prompt cache expires, and it asks for a compaction after a chosen idle time. Both are off by default and are set for every model, a provider, or a model. The compaction is requested through the agent-scoped waterfall `idle-context/compact`, whose default result is `null`; compaction-basic answers it with the compaction that `/compact` runs and reports the trigger `idle`. [`dsh-idle-context`](../../packages/compaction/idle-context/README.md) owns the rules, the timing, and the status that clients follow.

<a id="live-progress"></a>
## Live progress

While a transaction runs, its backend emits the Cordis event `compaction/progress` with the session and one update. The updates of one transaction arrive in this order: `start` after `compaction/start` was appended, `request` before each summary request, the `chunk`s of its response, `commit` before the checkpoint is written, and exactly one `end` after `compaction/end`. A second `request` voids the text of the first. A transaction that fails goes to `end` from any point. No update is durable, and a consumer that started late reads the session events instead. A listener that throws must not change the outcome of the compaction.

```ts type-equiv
/** Why a compaction transaction runs. */
type CompactionRunTrigger = 'manual' | 'idle' | 'pressure' | 'context-overflow' | 'model-switch'
```

```ts type-equiv
/**
 * Why a summary request is sent: the first one, the same input again after a recovery listener
 * changed it, a smaller input after the previous one did not fit, or the same input on another
 * model after the previous model failed.
 */
type CompactionRequestReason = 'initial' | 'recovered' | 'smaller-request' | 'fallback-model'
```

```ts type-equiv
/** One step of a running compaction; every update names its transaction. */
type CompactionProgressUpdate = { readonly compactionId: CompactionId } & (
  | {
    /** The transaction wrote `compaction/start` and priced its input. */
    readonly kind: 'start'
    readonly trigger: CompactionRunTrigger
    /** Human command that initiated a manual compaction. */
    readonly sourceCommandId?: CommandId
    /** Estimated size of the next model request before this compaction. */
    readonly contextTokens: number
    /** Estimated size of the messages the checkpoint replaces. */
    readonly shadowedTokens: number
    /** Number of messages the checkpoint replaces. */
    readonly shadowedItems: number
    /** Context window of the conversation's model, when its adapter declares one. */
    readonly contextWindow?: number
    /** Request size at which that model compacts automatically, when known. */
    readonly thresholdTokens?: number
  }
  | {
    /** A summary request is about to be sent. Text of an earlier request of the same transaction is void. */
    readonly kind: 'request'
    readonly provider: string
    readonly model: string
    readonly reason: CompactionRequestReason
    /** Estimated input tokens, including the summarization directive. */
    readonly inputTokens: number
    /** Output cap sent with the request, when one applies. */
    readonly maxOutputTokens?: number
    /** The request started in the background before this transaction; its earlier chunks follow at once. */
    readonly precomputed: boolean
  }
  /** One chunk of the current request's response stream. */
  | { readonly kind: 'chunk'; readonly chunk: StreamChunk }
  /** The summary is complete and the checkpoint is about to replace the messages. */
  | { readonly kind: 'commit' }
  | {
    /** The transaction closed. */
    readonly kind: 'end'
    /** Estimated size of the next model request after a successful compaction. */
    readonly contextTokens?: number
    /** Failure text; absent after success. */
    readonly error?: string
  }
)
```

## Tool-result pruning outcomes

The optional tool-result pruning service reports each durable content replacement, where the complete text was saved, and the aggregate Unicode-code-point reduction. Its public result types live in [`compaction-tool-result-pruner/src/types.ts`](../../packages/compaction/compaction-tool-result-pruner/src/types.ts).

```ts type-equiv
/** Character budgets of one result, without the choice of results. */
type PruneLimits = Pick<ResolvedConfig, 'thresholdChars' | 'headChars' | 'tailChars'>
```

```ts type-equiv
/** Choices of one pruning pass. */
interface PruneOptions {
  /** `true` also prunes the newest and unread results. Defaults to `false`. */
  readonly includeRecent?: boolean
  /**
   * Estimated tokens the pass has to free. When the older results free less, the newest results that an
   * assistant message has followed are pruned too, oldest first, until they do. Defaults to `0`.
   */
  readonly freeTokens?: number
}
```

```ts type-equiv
/** Cited source event and size accounting for one landed surface replacement. */
interface PrunedEntry {
  /** Full-fidelity tool-result event shadowed by the replacement. */
  readonly originalSeq: SessionSeq
  /** Newly appended pruned tool-result event. */
  readonly replacementSeq: SessionSeq
  /** Tool call shared by the original and replacement. */
  readonly callId: ToolCallId
  /** Original text size in Unicode code points. */
  readonly charsBefore: number
  /** Replacement text size in Unicode code points. */
  readonly charsAfter: number
  /** Where the text before this replacement is saved; absent without a spill store or after a failed write. */
  readonly saved?: SpillLocator
}
```

```ts type-equiv
/** Aggregate outcome of one stable-surface pruning pass. */
interface PruneResult {
  /** Replacements in the snapshotted surface order. */
  readonly pruned: readonly PrunedEntry[]
  /** Total Unicode code points removed across replacements. */
  readonly charsRemoved: number
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcompaction--compactionengine-abstract-seam"></a>

### `ctx.compaction` — `CompactionEngine` (abstract seam)

Abstract compaction service. Implementations own trigger policy, retention, and summarization, and may consume a separate measurement service. A successful run replaces the selected surface span with one summary node and prevents concurrent compaction of the same session. The replacement user message uses compactCheckpointSource with the transaction identity so consumers recognize and correlate it independently of the backend. Load one implementation per context as `ctx.compaction`.

```ts cordis-catalog
/**
 * 按当前部署解析一个模型的阈值，不读取用户选择或操作中的会话。
 * @param target - 会话的供应商与模型。
 * @param contextWindow - 模型窗口。
 * @param reservedOutputTokens - 模型默认预留的输出大小。
 * @returns 默认大小与安全上限。
 */
configuredSizes?( target: { provider: string; model: string }, contextWindow: number, reservedOutputTokens: number, ): ModelCompactionSizes

/**
 * Consider automatic compaction for one explicit trigger. Pressure policy
 * uses the latest durable routed request, while context-overflow policy may
 * force a useful balanced reduction even below the normal threshold. Return
 * `null` when no safe range can be compacted. A single oversized retained
 * unit or request envelope cannot be repaired through surface compaction.
 *
 * @param agent - agent context owning the session surface and routing options.
 * @param trigger - normal pressure or provider-confirmed context overflow.
 * @param signal - cancellation signal; model-backed implementations must forward it.
 * @returns the compaction result, or `null` if no compaction was needed.
 */
abstract compactIfNeeded( agent: CompactionAgentContext, trigger: CompactionTrigger, signal: AbortSignal, ): Promise<CompactionResult | null>

/**
 * Explicitly compact useful history even below automatic pressure thresholds.
 * Implementations synchronously start an idle task before any asynchronous
 * work, select a useful range without writing on a no-op, then
 * append a standalone `compaction/start` before summarization. That durable
 * marker is the compaction lock until one `compaction/end` attempt. Later waking
 * prompts remain accepted in FIFO order and start only after the optional
 * durability checkpoint and idle-task settlement. Context injected while the
 * summary runs may sit between the marker pair; only the selected span must
 * remain stable.
 *
 * @param agent - idle agent whose durable history should be compacted.
 * @param signal - cancellation scoped to this compaction request.
 * @param sourceCommandId - initiating command identity for a manual compaction.
 * @param request - what the user asked this summary to keep or drop, added to the summarization directive.
 * @returns the compaction result, or `null` when no safe useful range exists.
 * @throws {@link ManualCompactionError} for expected busy, agent-cancellation,
 * changed-span, summarization/shrink, commit-stage, or persistence failures;
 * an aborted request preserves its exact abort reason. Failed attempts remain
 * visible in the log.
 */
abstract compactNow( agent: ManualCompactAgentContext, signal: AbortSignal, sourceCommandId?: CommandId, request?: string, ): Promise<CompactionResult | null>

/**
 * Compact a balanced range of conversation nodes into a single summary node.
 * The initial system node, when present, lies outside the selected range.
 * `start` and `end` name an inclusive span by surface position, not numeric seq
 * order; replacements can make visible seqs non-monotonic. Both edges must be
 * balanced so assistant tool calls remain paired with their results. A model-
 * backed implementation forwards cancellation and rejects active, missing,
 * reversed, or unbalanced ranges. The target session is `agent.session`.
 * Its replacement user message must use {@link compactCheckpointSource} with
 * the transaction's `CompactionId`.
 * Use {@link toolPairingBalancedBefore} and {@link toolPairingBalancedAfter}
 * for the edge checks.
 *
 * @param start - first surface seq, inclusive.
 * @param end - last surface seq, inclusive.
 * @param agent - context whose session is mutated and whose routing options guide summarization.
 * @param signal - optional cancellation; model-backed implementations must forward it.
 * @throws when compaction is active or the range is missing, reversed, or unbalanced.
 * @returns the appended event seqs, summary, replaced range, and token accounting.
 */
abstract compactRegion( start: SessionSeq, end: SessionSeq, agent: CompactionAgentContext, signal?: AbortSignal, ): Promise<CompactionResult>
```

Types: [CommandId](commands.md) · [SessionSeq](session.md)

Source: [`packages/compaction/compaction/src/index.ts`](../../packages/compaction/compaction/src/index.ts)

<a id="ctxcompactioncontrol--compactioncontrol"></a>

### `ctx.compactionControl` — `CompactionControl`

Preferences a compaction backend applies to the compactions it runs.

```ts cordis-catalog
/**
 * Read the current summary preference.
 * @returns the summary model, fallback choice, and guidance.
 */
summary(): CompactionSummaryPreference

/**
 * Read the context size at which one model compacts automatically.
 * @param target - exact provider and model of the conversation.
 * @returns the most specific choice among the model, its provider, and the global default; `undefined` when the user made none.
 */
compactAt(target: { readonly provider: string; readonly model: string }): CompactAt | undefined

/**
 * Read what the user gives up for what.
 * @returns the amounts kept word for word and the two choices of how a compaction runs.
 */
balance(): CompactionBalance
```

Source: [`packages/compaction/compaction/src/control.ts`](../../packages/compaction/compaction/src/control.ts)

<a id="ctxcompactioninsights--compactioninsightsservice"></a>

### `ctx.compactionInsights` — `CompactionInsightsService`

Folds the token counts of every Session and computes scores and sizes from them.

```ts cordis-catalog
/**
 * Read the newest result, or compute the first one from the Sessions counted so far.
 * @returns figures of every model used in the period.
 */
@Remote async read(): Promise<CompactionInsights>

/**
 * Read some older Sessions that are not counted yet, then compute everything again. Calls during a calculation
 * share its result.
 * @returns the new figures.
 */
@Remote refresh(): Promise<CompactionInsights>
```

Source: [`packages/compaction/compaction-insights/src/index.ts`](../../packages/compaction/compaction-insights/src/index.ts)

<a id="ctxidlecontext--idlecontextservice"></a>

### `ctx.idleContext` — `IdleContextService`

Refreshes prompt caches and compacts idle Sessions; the `idleContext` Remote namespace reports what is planned.

```ts cordis-catalog
/**
 * Whether a refresh or a compaction of a Session is planned or running, so that its Agent must stay loaded.
 * @param sessionId - the Session.
 * @returns `false` also for a Session without an Agent.
 */
pending(sessionId: SessionId): boolean

/**
 * Follow what is planned for one Session while it is idle and the user wants to see it.
 *
 * The Gateway names this call's Session resource from `sessionId` through the session controller's
 * resolver. The call does not load the Session.
 * @param sessionId - Session to follow.
 * @param signal - Remote generation lifetime.
 * @returns the current status, then every change, until cancellation.
 */
@Remote({ mode: 'stream' }) async *follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<IdleStatusFrame>

/**
 * Refresh the prompt cache of one idle Session now, also when refreshes are off for its model.
 * @param sessionId - the Session.
 * @returns what the request found.
 */
@Remote async refreshNow(sessionId: SessionId): Promise<IdleRefreshOutcome>
```

Types: [SessionId](core.md)

Source: [`packages/compaction/idle-context/src/index.ts`](../../packages/compaction/idle-context/src/index.ts)

<a id="ctxtoolresultpruner--toolresultpruner"></a>

### `ctx.toolResultPruner` — `ToolResultPruner`

Deterministic head/middle/tail pruning for current tool-result surface nodes.

```ts cordis-catalog
/**
 * Measure text content in Unicode code points; non-text blocks cost zero.
 * @param blocks - tool-result content to measure.
 * @returns total Unicode code points across text blocks.
 */
measureContent(blocks: readonly ContentBlock[]): number

/**
 * Replace an over-budget text middle while retaining rich-block order.
 * Text slicing is by Unicode code point, not UTF-16 code unit, so a retained
 * boundary cannot split a surrogate pair. Grapheme clusters may still split.
 * @param blocks - original tool-result content.
 * @param limits - the three budgets for this call in place of the configured ones; validated like the plugin configuration.
 * @param saved - saved copy of the original text, which the marker then names. A marker longer than the budgets
 *   leave room for shortens the kept head.
 * @returns pruned content, or `null` when the text is within budget.
 * @throws when `limits` is not a valid configuration.
 */
pruneContent( blocks: readonly ContentBlock[], limits?: PruneLimits, saved?: SpillRef, ): ContentBlock[] | null

/**
 * Price what a pass over the current surface would free, without changing the Session.
 * @param session - session whose current surface is read.
 * @param options - which results the pass covers.
 * @returns estimated tokens removed, before the markers name their saved copies.
 */
prunableTokens(session: Session, options: PruneOptions = {}): number

/**
 * Prune the over-budget tool results of the current surface. The newest
 * {@link ToolResultPruneConfig.keepRecentResults} results, and every result no
 * assistant message has followed, stay whole unless `options.includeRecent`;
 * `options.freeTokens` releases the newest results as far as it needs them.
 * The text of each result is first saved through `ctx.spillStore`, and its marker names the
 * copy; without a store, or after a failed write, the marker names none and the
 * Session log holds the only copy. Each replacement preserves the complete event data except for `content`,
 * cites the shadowed node so replay can recover the replacement input, and is
 * immediately preceded by a `compaction/prune` shadow-price event pricing the
 * shadowed node through the injected token meter, so pure consumers can
 * subtract it without per-node state.
 * @param session - session whose current surface is rewritten.
 * @param options - which results the pass covers.
 * @returns landed replacements and aggregate Unicode-code-point savings; a result that left the
 * surface while copies were written is not replaced.
 * @throws when the session rejects a replacement; replacements committed
 * earlier in the pass remain durable.
 */
async pruneSession(session: Session, options: PruneOptions = {}): Promise<PruneResult>
```

Types: [ContentBlock](llm-streaming.md) · [Session](session.md) · [SpillRef](spill.md)

Source: [`packages/compaction/compaction-tool-result-pruner/src/index.ts`](../../packages/compaction/compaction-tool-result-pruner/src/index.ts)

<a id="compaction-events"></a>

### `compaction/*` events

<a id="compactionprogress--emit"></a>

#### `compaction/progress` — emit

Report one step of a running compaction, including every chunk of the summary model's response. Updates of one transaction arrive in order, from `start` to `end`; none is durable.

```ts cordis-catalog
/**
 * Report one step of a running compaction, including every chunk of the summary model's response.
 * Updates of one transaction arrive in order, from `start` to `end`; none is durable.
 * @param payload.session - session being compacted.
 * @param payload.update - the step and its facts.
 * @mode emit
 */
'compaction/progress'(payload: { session: Session; update: CompactionProgressUpdate }): void
```

Types: [Session](session.md)

Source: [`packages/compaction/compaction/src/index.ts`](../../packages/compaction/compaction/src/index.ts)

<a id="compactionsummary-error--waterfall"></a>

#### `compaction/summary-error` — waterfall

Recover a failed summary request by synchronously recording a durable change to its selected input. Return true only after making progress; the provider re-derives and re-prices the selection before retrying. Call next() when the failure cannot be recovered. Decisions survive a later summary failure or cancellation.

```ts cordis-catalog
/**
 * Recover a failed summary request by synchronously recording a durable
 * change to its selected input. Return true only after making progress;
 * the provider re-derives and re-prices the selection before retrying.
 * Call next() when the failure cannot be recovered. Decisions survive a
 * later summary failure or cancellation.
 * @param payload.session - session containing the selected input.
 * @param payload.sourceEventSeqs - selected message events in request order.
 * @param payload.error - failure thrown by the summarizer.
 * @param payload.signal - optional compaction cancellation signal.
 * @param next - delegate to the next recovery listener.
 * @mode waterfall
 */
'compaction/summary-error'(payload: { session: Session; sourceEventSeqs: readonly SessionSeq[]; error: unknown; signal?: AbortSignal }, next: () => boolean): boolean
```

Types: [Session](session.md) · [SessionSeq](session.md)

Source: [`packages/compaction/compaction/src/index.ts`](../../packages/compaction/compaction/src/index.ts)

<a id="idle-context-events"></a>

### `idle-context/*` events

<a id="idle-contextcompact--waterfall"></a>

#### `idle-context/compact` — waterfall

Compact the history of an Agent that has been idle for the time the user chose. The compaction backend of the Agent's preset answers without calling `next()`.

```ts cordis-catalog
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
```

Types: [Agent](core.md) · [Scoped](scope.md)

Source: [`packages/compaction/idle-context/src/index.ts`](../../packages/compaction/idle-context/src/index.ts)
<!-- END GENERATED cordis-surface -->
