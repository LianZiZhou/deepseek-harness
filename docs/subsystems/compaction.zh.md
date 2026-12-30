# 压缩（compaction）

[English](compaction.md) | 中文

压缩 seam 是一个[能力 seam](../glossary.zh.md#capability-seam)，与 bash 一样分为 Service Definition（[dsh-compaction](../../packages/compaction/compaction)，`ctx.compaction`）、Service Provider（例如 [dsh-compaction-basic](../../packages/compaction/compaction-basic) 后端）和面向用户的 Consumer（[dsh-command-compact](../../packages/compaction/command-compact)）。压缩是**一项可选能力**，不属于 agent loop（智能体循环）主干，因此其词汇定义在此而非 [core.md](core.zh.md) 中。基于 tokenizer 或模板的后端是实现同一接口的兄弟包。与 bash 不同，该接口必然依赖 `dsh-session` 和 `dsh-llm`：其动词作用于 agent 所有的 `Session`，而其持久摘要事件使用 `ContentBlock` 词汇（见[压缩能力 seam 参考](../../packages/compaction/compaction/README.zh.md)）。

源码：[`packages/compaction/compaction/src/types.ts`](../../packages/compaction/compaction/src/types.ts)

## `compaction/*` 会话事件

压缩通过声明合并为 [`SessionEventMap`](session.zh.md) 扩展三种事件类型。三者都**仅写入日志**——它们记录锁、摘要、选中范围、被遮蔽事件 seq、token 数以及模型调用，绝不进入 surface。这里有意不扩展 `SurfaceEventType`（只有产生消息的事件才到达模型），因此摘要本身承载在另一条带有 `surfaceOp: { op: 'replace', startSeq, endSeq }` 的 `user/message` 上。下一次模型尝试通过普通 `system/message` 替换操作合并当前系统指令。[历史Agent Note](../../.agents/notes/archived/feature/2026-06-18-compaction-capability-seam.md) 负责复用 `user/message` 的决策依据。

| 事件 | 载荷 | 作用 |
|---|---|---|
| `compaction/start` | `{ turn }` | 获取日志记录的锁；数字标识尚未结束的自动轮次，`null` 标识独立手动尝试 |
| `compaction/summary` | `{ summary, rawOutput?, llmStreamCall?, shadowedRange, shadowedSeqs, omittedSeqs?, toolResultLimits?, shadowedTokenCount, instruction?, contextTokens?, provider, model, reasoningEffort?, maxTokens?, usage?, records? }` | 安全摘要投影、可选的完整提供方输出与 usage、生成结果时恰好通过此上下文的 `ctx.llm.stream()` 发起一次调用所带的 `llmStreamCall: true` 标记（此时必须提供完整的 `rawOutput`）、被遮蔽的 surface 边界对（`start`/`end` seq——位置跨度，而非数值区间）、按 surface 顺序排列的被遮蔽 seq、摘要请求在其模型上放不下时从中去掉的那部分 seq（`omittedSeqs`）与长工具结果被截短时所用的字符预算（`toolResultLimits`）、估算 token 数、与随附指令不同时的完整摘要指令（`instruction`）、替换前后下一次模型请求的估算大小（`contextTokens`）、检查点写明的被替换消息的保存副本（`records`，从最旧的部分开始），以及摘要调用的 envelope（`provider`、`model`，用户为摘要选择了推理强度或有生成上限时还包括它们）——写入日志后，该一次性请求可由日志 + 代码重建（见可重建性 Agent Note）；未带标记的 `rawOutput` 并不能判定调用路径 |
| `compaction/end` | `{ turn, error? }` | 使用相同的数字或 `null` 归属值释放锁（`error` 记录失败尝试） |

锁括住**整个**操作：先追加 `compaction/start`，然后执行摘要生成、写入 `compaction/summary` 记录与 `user/message` 替换，最后才追加 `compaction/end`。最后释放锁意味着操作中途崩溃会表现为可检测的遗留锁（有 `compaction/start` 而无匹配的 `compaction/end`），而非一个虚假声称压缩已完成的 `compaction/end`。

这些标记表示锁的时间点，而不是排他的容器。摘要等待期间，不相关的空闲注入可以出现在独立的手动 start 与 end 之间。手动路径只重新验证所选位置 span，因此替换检查点之后仍保留该注入上下文。活动的未匹配 start 会阻塞所有入口点；较新 `session/end-seed` 之前的未匹配 start 是先前生命周期留下的陈旧证据，会被忽略。

这些变体在 `declare module '@deepseek-ai/dsh-session/types'` 块内合并，因此——与其他子系统页面上的顶层类型不同——它们不以漂移检查的 ` ```ts type-equiv ` 块粘贴（`verify-type-equiv` 提取器只按名称匹配顶层声明）。上方的载荷表即为目录条目；权威字段请循源码链接查看。

<a id="image-offload"></a>
## 图片省略

`compaction-image-offload` 拥有 `image/offload` 声明及其纯消息投影。每个目标指定当前输入节点和按深度优先计数的确切图片位置。事件保留节点和消息身份，不携带 `surfaceOp`。[包 README](../../packages/compaction/compaction-image-offload/README.zh.md)负责恢复策略、注册和独立回放说明。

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

成功压缩向调用方返回：记账事件 seq、安全摘要投影、被遮蔽的范围与 seq，以及估算 token 数。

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

## 服务

自动调用方会说明策略为何运行；实现可以比普通压力更激进地处理已确认的溢出。

```ts type-equiv
/** Why automatic policy is asking a backend to consider compaction. */
type CompactionTrigger = 'pressure' | 'context-overflow'
```

`CompactionEngine` 暴露 `compactIfNeeded(agent, trigger, signal)` 以执行自动 `pressure` 或 `context-overflow` 策略，暴露 `compactNow(agent, signal, sourceCommandId?, request?)` 以便即使未达到压力也对空闲会话进行一次有效缩减（`request` 说明这次摘要应保留或舍弃什么），还针对显式指定、两端均包含的平衡选区暴露 `compactRegion(...)`，不含开头的系统消息。`compactNow()` 作为轮次之间的 agent maintenance 运行；没有有效范围时返回 `null` 且不写入；在摘要前记录独立的 `turn: null` 标记对，并在后续排队提示词能够从新表层派生前 flush 已闭合尝试。每个后端都使用 `compactCheckpointSource(compactionId, sourceCommandId?)` 创建替换用 `user/message` 的源。Client 程序通过仅类型入口 `@deepseek-ai/dsh-compaction/types` 子路径引用 `CompactionCheckpointSource` 与压缩事件词汇；无 Cordis 的 `@deepseek-ai/dsh-compaction/checkpoint` 子路径为 wire 和 host 消费方导出构造函数、`CompactionCheckpointSource` 和 `isCompactCheckpointSource()`，包根则为 host 消费方重新导出它们。必填的事务身份会关联替换检查点，而该判定函数使检查点识别不依赖任一特定后端。实现必须把传入的 signal 转发给摘要流程。该 seam 不拥有计价 API：单例 [`ctx.tokenMeter`](token-meter.zh.md) 直接拥有估算与回放，而 `dsh-compaction-basic` 拥有保留策略、事件排序、按路由执行的摘要调用及其配置。 可选的 `configuredSizes()` 返回 `ModelCompactionSizes`。`defaultTokens` 表示应用用户偏好前的部署压力阈值，没有时为 `undefined`；`largestTokens` 表示可选上限，禁用时为零。

预期的手动失败使用 `ManualCompactionErrorCode`：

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

`changed` 和 `summary` 闭合失败尝试并将其持久化到日志，不写入摘要替换；恢复过程中记录的图片省略仍然有效。`commit` 可能发生在部分变更之后；`persistence` 表示内存中的标记对已闭合，但 flush 失败。取消独立于这些失败，并在完成必要清理后抛出原始 abort 原因。

压力压缩在 `agent/pre-step` 执行，依据已提交的请求 header；切换模型后，则依据该步骤选中的目标。除非配置了显式摘要目标，已有助手消息的会话中每次摘要都使用产生最新一条助手消息的路由，因此第一次请求就溢出的目标不会为自己的溢出生成摘要；该路由因请求输入和取消以外的原因失败时，compaction-basic 在当前选中的模型上重试一次；切换失败会保留该 header 与已完成的缩减。压力满足条件后，compaction-basic 会向可选的 [`ctx.toolResultPruner`](../../packages/compaction/compaction-tool-result-pruner/README.zh.md) 询问一次剪枝能腾出多少空间，仅靠剪枝就足够时执行剪枝，否则对未剪枝的历史生成摘要；规范化溢出则总是先剪枝。两种情况都会通过 `ctx.tokenMeter` 重新测量，剪枝可以在不生成摘要的情况下推进 surface。失败请求的恢复在失败的步骤关闭后通过 `agent/request-finish` 运行；仅当 surface replacement generation 前进时才返回重试动作，即便后续摘要工作在剪枝后抛异常亦如此；取消仍然优先。`LlmRuntime` 把请求的输出上限临时调低到其输入留下的空间之内（[LLM 服务](../../packages/llm/llm/README.zh.md#failures-and-recovery)）。`auto` 开启时，回复以 `max-tokens` 结束且结束原因以 `maxTokens` 带有被调低后的上限时，compaction-basic 的 `agent/request-finish` 监听器用掉一次溢出重试，并返回在 `beforeResend` 里压缩的重试动作，压缩发生在 loop 把被丢弃的尝试写入日志之后，因此即使 generation 没有前进，请求也会重发（[行为说明](../../packages/compaction/compaction-basic/README.zh.md#use-this-package)）。区域边界保持工具调用/结果配对，但不保持整个轮次，因此一个过大轮次中较早关闭的步骤可以被压缩。`dsh-compaction-basic` 拥有阈值、保留形式及其预算、溢出上限与失败处理。

该 Service Definition 导出 `toolPairingBalancedBefore(session, seq)` 与 `toolPairingBalancedAfter(session, seq)`，用于检查 seq 之前与之后的工具调用/结果配对。两者都会验证当前 surface 成员关系，并拒绝缺失的 seq 与遗留结果；[包约定](../../packages/compaction/compaction/README.zh.md#tool-pairing-boundaries)定义其缓存行为。

<a id="user-preferences"></a>
## 用户偏好

`ctx.compactionControl` 保存用户对压缩的决定。它是可选的：后端每次规划压缩时用 `ctx.get('compactionControl')` 读取它，用户没有决定的部分由后端自身的配置决定。[`dsh-compaction-control`](../../packages/compaction/compaction-control/README.zh.md) 提供该服务，[compaction-basic](../../packages/compaction/compaction-basic/README.zh.md#use-this-package) 说明随附后端如何应用每项选择。在所选阈值处的压缩一再失败或释放得太少时，该后端会暂停这个阈值，改在更大的阈值处开始压缩：它的已配置阈值，或模型可用的最大值。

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
## 用户自己请求的数据

`ctx.compactionInsights` 衡量用户的 Session 如何使用各模型的窗口。一个 Session 投影折叠请求的 token 数，以及压缩的大小和用时；服务在后台据此计算评分，以及其他压缩大小的费用。压缩过程不读取这个结果：它显示在设置页，只有用户采用一个大小时，大小才会改变。计算方法、限制和保存的内容由 [`dsh-compaction-insights`](../../packages/compaction/compaction-insights/README.zh.md) 负责。

<a id="idle-conversations"></a>
## 闲置的对话

`ctx.idleContext` 处理用户已经离开的 Session：它在供应商的提示词缓存过期前重发上一个请求，并在所选的闲置时间之后请求一次压缩。两者默认关闭，可以为所有模型、某个供应商或某个模型设置。压缩通过 agent 作用域的 waterfall `idle-context/compact` 请求，其默认结果为 `null`；compaction-basic 以 `/compact` 所执行的压缩作答，并报告触发原因 `idle`。规则、时间安排和供客户端跟踪的状态由 [`dsh-idle-context`](../../packages/compaction/idle-context/README.zh.md) 负责。

<a id="live-progress"></a>
## 实时进度

事务运行期间，其后端会触发 Cordis 事件 `compaction/progress`，携带会话与一项更新。同一事务的更新按以下顺序到达：追加 `compaction/start` 之后的 `start`，每次摘要请求之前的 `request`，其响应的各个 `chunk`，写入检查点之前的 `commit`，以及 `compaction/end` 之后恰好一次的 `end`。第二个 `request` 会使第一个请求的文本作废。失败的事务可以从任何位置直接进入 `end`。所有更新都不持久化，较晚开始的消费方改为读取会话事件。监听器抛出错误不得改变压缩的结果。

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

## 工具结果剪枝产出

可选的工具结果剪枝服务会报告每次持久内容替换、完整文本的保存位置，以及 Unicode code point 的总减少量。其公开结果类型位于 [`compaction-tool-result-pruner/src/types.ts`](../../packages/compaction/compaction-tool-result-pruner/src/types.ts)。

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

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [CommandId](commands.zh.md) · [SessionSeq](session.zh.md)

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

Types: [SessionId](core.zh.md)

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

Types: [ContentBlock](llm-streaming.zh.md) · [Session](session.zh.md) · [SpillRef](spill.zh.md)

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

Types: [Session](session.zh.md)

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

Types: [Session](session.zh.md) · [SessionSeq](session.zh.md)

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

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/compaction/idle-context/src/index.ts`](../../packages/compaction/idle-context/src/index.ts)
<!-- END GENERATED cordis-surface -->
