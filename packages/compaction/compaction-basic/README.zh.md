---
description: "面向部署场景的自动会话压缩（compaction）：用于选择、调优或排查随 token 压力上升对较早历史进行摘要的方式。"
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-basic

[English](README.md) | 中文

## 概述

本包让长时 agent（智能体）会话在接近模型上下文上限时仍能正常工作。token 压力上升时，它会把模型已经回答过的历史替换为一个检查点：一份摘要、用户说过的原话、最新的消息，以及保存其余全部内容的文件的位置。部署也可以改为把最新的消息原样保留在检查点之后。上下文溢出错误发生后，它会压缩并重试。你也可以通过 `/compact` 按需压缩。压缩使用一次额外的模型请求。它无法缩减系统提示词、工具、会话前缀，也无法缩减尚未得到回答的输入。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已提供 LLM（大语言模型）、会话存储与 token 测量的组合中挂载本包，即可获得自动会话压缩。随附 `dsh` 基础配置默认启用它；需要控制压缩发生的时机时请显式挂载。

### 你会得到什么

默认设置下你会获得五种行为：会话向模型上下文上限增长时自动压缩；提供方确认上下文溢出错误后的恢复（先压缩再重试该请求）；`LlmRuntime` 为接近填满上下文窗口的请求调低输出上限，回复停在这个上限时压缩并重新请求；通过 `/compact` 命令按需压缩；以及——挂载修剪器时——在修剪本身就能腾出足够空间时修剪较旧的超大工具输出。

### 最小可用组合

挂载会话存储、token 测量、可选修剪器、本后端，以及可选的按需命令：

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-token-meter'
- name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-command-compact'
```

你可以通过观察会话越过本来会溢出的位置继续工作、以及运行 `/compact` 立即压缩一次来确认成功。如果组合缺少 LLM、会话存储、会话投影或 token 测量，插件会加载失败。同一个后端可以服务上下文大小不同的模型；用按模型覆盖为每条路由设置各自的阈值与引用对话预算：

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.8
    quoteRatio: 0.16
    modelPolicies:
      - provider: local
        model: small-context
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 4096
        quoteTokens: 2048
```

<a id="tuning-when-condensation-starts"></a>
### 调整压缩开始的时机

所有设置都可选。设上下文窗口为 `W`、生效请求输出上限为 `O`，默认触发阈值为 `floor(min(W × 0.8, (W − O) × 0.9, L, 256,000))`，其中 `L` 是仍能同时容纳一次回复和一次完整摘要请求的最大请求。窗口为 1,000,000 tokens 的模型阈值为 256,000 tokens，窗口 200,000、输出上限 32,000 的在 151,200 处，窗口 128,000、输出上限 8,000 的在 90,154 处。后三项的最小值不足 40,000 tokens 的模型（例如窗口 64,000、输出上限 8,000）默认不会因压力而压缩，否则每隔几步就要写一次摘要；它的历史在请求放不下时才压缩。检查点重复的较早用户消息最多为 `min(16,384, floor(W × 0.16))` tokens，引用的近期对话最多为 `min(32,768, floor(W × 0.16))` tokens；设置 `retainTail: true` 后，改为按下表的 `retainRatio` 预算把近期原始消息保留在检查点之后。下表列出全部设置；生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-basic)还包含字段类型。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `thresholdRatio` | `0.8` | 最迟在窗口的这一比例处开始压缩。 |
| `thresholdCapTokens` | `256000`；设置了 `thresholdRatio` 或 `headroomTokens` 时没有上限 | 压力阈值的正整数上限。固定输入过大时，实际压缩可迟于这个值。 |
| `headroomTokens` | 未设置 | 路由请求输出预留之外保留的空闲 token 数：触发阈值不超过 `W − O − headroomTokens`，取代由 `W − O` 和 `L` 得出的两个限制；必须为非负整数。 |
| `retainTail` | `false` | 压缩后近期对话的保留形式：`false` 把最新的消息与工具调用以文本形式记录在检查点中；`true` 把最新的消息作为原始消息保留在检查点之后，并且不引用对话。 |
| `retainRatio` | `0.16` | 设置 `retainTail` 后，取 `min(W − O, thresholdCapTokens / thresholdRatio)` 的这一比例作为预算。用户选更小阈值时还会缩减；与 `retainTokens` 互斥。 |
| `retainTokens` | — | 设置 `retainTail` 后：保留消息的绝对预算；与 `retainRatio` 互斥，并且必须低于已解析阈值。`0` 表示不保留。 |
| `quoteRatio` | `0.16` | 检查点引用的近期对话的上限，也单独作为它重复的较早用户消息的上限，以 `W` 的一部分表示；取值在 `(0, 1]` 内。它与 `quoteTokens` 或 `userMessageTokens` 中较小的一个生效。 |
| `quoteTokens` | `32768` | 未设置 `retainTail` 时：这部分对话的绝对上限；非负整数。`0` 表示不引用对话。 |
| `userMessageTokens` | `16384` | 检查点逐字重复的较早用户消息（包括对提问的回答）的绝对上限；非负整数。`0` 表示不重复。 |
| `quoteBeforeSummary` | `false` | 未设置 `retainTail` 时：`true` 把引用的对话放在摘要之前，而不是之后。 |
| `includeFailedToolCalls` | `true` | 未设置 `retainTail` 时：`true` 引用结果为错误的工具调用，并把该结果标为 `[Tool error]`；`false` 不引用这样的调用及其结果。 |
| `summarizationProvider` | `''` | 与 `summarizationModel` 一起设置；空对使用产生最新助手消息的模型，再回退到最新已路由请求目标，最后回退到 `AgentOptions` 对。 |
| `summarizationModel` | `''` | 与 `summarizationProvider` 一起设置；空对使用产生最新助手消息的模型，再回退到最新已路由请求目标，最后回退到 `AgentOptions` 对。 |
| `maxTokens` | 设置了 `headroomTokens` 时与它相同，否则为 `65536` | 正数摘要输出上限，包含提供方计入的推理 token。显式模型上限覆盖显式全局上限；否则跟随解析后的余量。 |
| `minSummaryTokens` | `min(16384, maxTokens)` | 摘要请求发出时输出上限的最小值；正整数，且不超过 `maxTokens`。请求的输入在摘要模型的上下文窗口里留下的空间不足这个值时，请求不会发出，而是先缩小。 |
| `maxSummaryOmissions` | `3` | 一次压缩中，放不下的摘要请求最多可以丢弃最旧消息的次数；非负整数。`0` 表示不丢弃。 |
| `summaryToolResultLimits` | `{ thresholdChars: 2048, headChars: 1536, tailChars: 448 }` | 截去中段所用的预算：用于 检查点所记录近期消息中的长工具参数与长工具结果，也用于摘要请求放不下时的长工具结果；含义与[修剪器的设置](../compaction-tool-result-pruner/README.zh.md)相同。可以只设置三项中的任意几项，其余继承；合并后的头部、39 个字符的截断标记与尾部之和不得超过 `thresholdChars`。 |
| `maxPressureFailures` | `3` | 同一模型上自动压缩连续失败多少次后，步骤不再请求摘要；正整数。 |
| `maxOverflowRetries` | `1` | 已确认上下文窗口溢出后的最大重试次数；`0` 只禁用恢复。 |
| `maxConsecutiveFailures` | `3` | 同一会话中自动压缩（不分模型）连续失败多少次后，步骤不再请求摘要；`0` 表示不设此限制。 |
| `rapidRefillTurnWindow` | `3` | 距上一次压缩不足这么多轮的压缩，计为一次快速回填，除非它留出了[足够空间](#room-for-the-history)。 |
| `maxRapidRefills` | `3` | 连续多少次快速回填后，步骤不再请求摘要；`0` 表示不设此限制。 |
| `enablePrecompute` | `false` | `true` 表示在达到阈值之前先在后台请求摘要，让随后的压缩等待更短。 |
| `precomputeThresholdRatio` | `0.7` | 后台摘要从阈值的 `precomputeThresholdRatio / 0.8` 处开始，且不超过阈值本身；[压缩本身推迟](#room-for-the-history)时，它也随之推迟。 |
| `idlePrecomputeDelayMs` | `30000` | 空闲多少毫秒后考虑后台摘要；`0` 表示禁用这一触发。 |
| `cacheExpiryPrecomputeMs` | `300000` | 第二次、更晚的同类检查，时间对应提供方提示词缓存的过期；`0` 表示禁用。 |
| `userReplyTools` | `['ask_user_question', 'exit_plan_mode']` | 结果就是用户本人回答的工具；检查点像用户消息一样重复这类调用及其结果。 |
| `saveRecord` | `true` | 加载了 `ctx.spillStore` 时，通过它保存每个检查点所替换的消息，并在检查点中写明副本位置。智能体没有能读取副本的工具时，设为 `false`。 |
| `modelPolicies` | `[]` | 针对个别模型路由的精确 `{ provider, model, ...partialPolicy }` 覆盖。 |
| `auto` | `true` | 启用自动压缩与溢出恢复；设为 `false` 则仅手动执行。 |

配置错误会快速失败：未知设置、重复的按模型覆盖、无效 token 数、不在 `(0, 1]` 内的比例、不是布尔值的 `retainTail`、`quoteBeforeSummary`、`includeFailedToolCalls` 或 `saveRecord`、不是名称列表的 `userReplyTools`、同时设置 `retainRatio` 与 `retainTokens`、`summaryToolResultLimits` 的头部加截断标记加尾部超过阈值，或 `minSummaryTokens` 高于它所对应的 `maxTokens`，都会在加载时拒绝插件。保留尾部的路由如果 `retainRatio` 不小于其 `thresholdRatio`，也会在加载时被拒绝。模型首次使用时，已配置的余量必须使 `W − O − headroomTokens` 为正，未配置余量时默认触发阈值必须达到 40,000 tokens，尾部预算必须低于触发阈值。余量为零时，必须在全局或对应模型策略中显式设置正数 `maxTokens`。降低 `thresholdRatio` 或 `thresholdCapTokens` 可以提早压缩。

<a id="apply-user-preferences"></a>
### 应用用户偏好

挂载 [`dsh-compaction-control`](../compaction-control/README.zh.md) 后，本后端每次规划压缩时都会读取用户的选择。选择优先于上面的设置；没有选择时，由这些设置决定。

- **压缩阈值**——取代该模型的 `thresholdRatio`、`thresholdCapTokens` 与 `headroomTokens`，窗口小到放不下已配置余量时也有效。折算后不足 10,000 tokens 的百分比按 10,000 计。数值会降到仍能容纳回复，以及一份 `minSummaryTokens` 摘要连同其指令和再多一个步骤的最大请求；窗口的八分之一（最多 16,384 tokens）为后两者留空。低于已配置阈值时，引用的对话和保留的尾部按同一比例减少。重复的用户消息的上限也会降低，但不低于 `min(userMessageTokens, floor(数值 × quoteRatio))`。三者都不超过该数值的一半。
- **摘要模型**——代替已配置的摘要目标撰写每份摘要，使用所选的推理强度，输出不超过该模型默认发送的上限。回退开启时，除取消以外的任何失败都会改用会话自身的模型重做摘要；关闭时，失败即为最终结果。
- **指引**——替换压缩指令的第一部分；末尾的两条规则保持不变（[模型体验](#model-experience)）。
- **检查点重复的内容**——两个档位分别乘以上面的设置：一个乘以 `quoteRatio`、`quoteTokens` 和保留的尾部，另一个乘以重复的用户消息的比例与上限。`none` 为 0，`less` 为四分之一，`standard` 为 1，`more` 为 2。
- **后台摘要**——关闭时不请求后台摘要，设置了 `enablePrecompute: true` 也一样。
- **修剪旧工具结果**——关闭时，在仅靠修剪就足够的地方，因压力触发的压缩也会请求摘要。无法请求摘要时，以及切换到窗口会被工具结果占满的模型时，工具结果照样会被修剪。

用户选择的压缩阈值单独统计失败次数与快速回填次数，限制与已配置阈值相同。达到其中一项限制时，该阈值暂停，并有一条警告写明改用的阈值：已配置阈值，使用它自己的预算与计数，如同用户没有选择。如果已配置阈值不大于被暂停的数值，或窗口放不下已配置的余量，则改用可用的最大数值；如果它也不更大，步骤不再请求摘要。偏好或模型改变、手动压缩成功，或者在更大阈值处的压缩或溢出后的压缩在所选数值以下留出[足够空间](#room-for-the-history)时，所选数值重新生效。

<a id="room-for-the-history"></a>
### 历史可用的空间

无论是已配置的还是用户选择的，阈值都按整个请求计算，但压缩只能缩小已回答的历史。系统提示词、工具，以及还没有回复跟在后面的输入（例如最后一步的工具结果）都保持原样；`retainTail: true` 时，保留的尾部也是如此。如果它们留给历史的空间不到阈值的一半，压缩会推迟：直到历史本身达到阈值的一半，或者请求达到仍能容纳回复和摘要的最大数值，以先到者为准。切换到没有选择压缩阈值的模型时，仍按已配置阈值本身检查。

一次压缩之后，历史可用的空间至少还空着八分之一，就算留出了足够空间。比[后台摘要](#background-summaries)更新的消息不计入，因为下一次压缩会替换它们。这样的压缩不计为快速回填，无论下一次压缩来得多快；如果只是未读结果让请求仍达到压缩起点，它也不计为失败。保持原样的部分还可能占满窗口，而历史不到阈值的八分之一；这时步骤不请求摘要，因为腾出的空间太少。

填满窗口的输入可能让检查点几乎没有空间，只能重复很少的用户消息，甚至一条也放不下。这些输入得到回答之后，下一次压缩会使用摘要，即使修剪工具结果就能腾出足够空间，这样新的检查点会重新包含这些消息。

单条消息的价格是估算值。如果提供方对上一次已回答的请求统计出的 token 多于估算值，这些比较会按相同比例提高每条消息的价格。

### 压缩运行时会发生什么

一条检查点消息会替换已回答的历史：从初始系统消息之后开始，到最后一条助手消息及其工具结果为止。尚未得到回答的输入留在检查点之后。还没有助手消息跟在后面的工具结果，连同发起这些调用的助手消息，也留在检查点之后，下一次请求会完整读到它们；只有溢出恢复会把它们一并替换。如果[后台摘要](#background-summaries)只覆盖已回答历史中较旧的一部分，并且只替换这一部分就能腾出足够空间，检查点就只替换这一部分，更新的消息保持原样。回复在输出上限处停止且没有任何内容时留下的空助手消息，既不算回答，也不算跟在工具结果后面的助手消息。检查点在摘要后面（设置 `quoteBeforeSummary: true` 后在摘要前面）以文本形式引用被替换历史中最新的消息与工具步骤：从最新的向前，取整条用户消息和整个步骤（一条助手消息，连同它发起的工具调用及其结果），直到下一个会超出预算为止。长度超过 `summaryToolResultLimits.thresholdChars` 的工具参数字符串或工具结果，中段会替换为被省略的字符数。结果为错误的工具调用会被引用，其结果标为 `[Tool error]`；设置 `includeFailedToolCalls: false` 后，这样的调用连同结果不会被引用。推理和注入的上下文也不会被引用；图片只引用文件名，上传的文件引用请求中为它发送的文本。如果检查点不会小于它替换的历史，或会占用历史可用空间的一半以上，检查点重复的消息会缩短到最多占摘要之外剩余空间的一半。引用的对话与较早的用户消息各占其中一半，并可使用对方用不上的部分；放不下的内容不写入。操作会报告压缩了多少历史项以及估算释放的 token 数。如果会话还没有助手消息，则不会有任何改变，也不会向会话日志写入任何内容。

设置 `retainTail: true` 后，压力下的自动压缩（包括模型切换检查）会先留出最新的若干条完整消息，直到它们的大小达到尾部预算；未读的工具结果及其助手消息计入这一预算。检查点替换这些消息之前已回答的历史，并且不引用对话；留出的消息原样接在检查点之后，包含工具调用与工具结果，并从最旧一个保留步骤开头的输入开始，预算没有超出未读结果那一步时则从该步的助手消息开始。溢出恢复与 `/compact` 不保留尾部，也不引用近期对话：它们的检查点包含摘要、用户说过的话和保存副本的位置。溢出恢复替换全部已回答的历史；`/compact` 只把未读的工具结果留在检查点之后。

如果没有模型可以撰写摘要（既未配置目标，也还没有已路由请求），压缩会失败并给出清晰错误，提示你配置摘要提供方与模型，或先路由一次请求。

### 除摘要外检查点还保留什么

- **用户说过的话**——被替换历史中由人写下的每条消息，以及 `userReplyTools` 的调用与结果，逐字重复，从最旧的开始，最多 `userMessageTokens`。用户后来编辑过的消息以最新文本出现。由目标、定时任务、webhook 或其他 agent（智能体）写出的提示留给摘要处理。它们从会话日志读取，因此较早检查点背后的消息会再次原样重复，而不是被第二次摘要。只有近期对话已完整引用的用户消息或回答才不再重复。引用截短或省略了回答时，提问和回答仍按 `userMessageTokens` 的预算保留。超出预算时，先截去最长文本的中段，每条最短截到 2,048 个字符；仍然超出时，先略去第一条之后最旧的消息，并在原处写明略去的条数，再略去第一条。只要还保留任何消息，就不会略去最新的一条。
- **其余内容在哪里**——设置 `saveRecord: true`（默认值）且加载了溢出存储后端时，被替换的消息会在检查点提交前写入一个纯文本文件。随附的 `dsh` 基础组合把这些文件保存在 `<DSH_HOME>/spill` 中，直到会话被永久删除。文件包含每条消息连同其推理、完整的工具参数和完整的工具结果，先前被修剪截去的结果也写入完整文本。检查点写明这个文件以及它所替换的较早检查点的文件，并在末尾要求模型需要确切细节时先搜索这些文件。检查点列出最新的 10 个文件和更早文件的数量；每个文件都写明在它之前保存的文件。`compaction/summary` 事件的 `records` 字段保存完整列表。文件无法写入时，会记录一条警告，检查点说明只保存了部分消息并写明较早的文件，下一次压缩会把缺少的部分连同自己的部分一起保存；无论如何，会话日志都保存着这些消息。

### 摘要请求放不下时

摘要请求带着它要替换的历史，因此可能超出撰写摘要的模型的容量，例如该模型的上下文窗口比会话切换到的模型更小。发送之前，引擎先估算请求的输入，并把摘要输出上限设为 `min(maxTokens, room − margin)`：`room` 是摘要模型的上下文窗口减去这份输入，`margin` 是 `room` 的四分之一、最多 32,768 tokens，因为输入只是估算值，所以留出这部分。上限低于 `minSummaryTokens` 时，请求不会发出。

遇到这种情况，或提供方以过长为由拒绝了已发出的请求时，同一次压缩会改发更小的请求。第一步只做一次：把每个长度超过 `summaryToolResultLimits.thresholdChars` 的工具结果截去中段，而且只改请求，会话中的这些结果保持完整，直到检查点替换它们。这一步需要挂载 `dsh-compaction-tool-result-pruner`；没有挂载，或没有结果达到这个长度时，跳过这次请求。第二步最多做 `maxSummaryOmissions` 次：从请求中去掉最旧的消息，只保留预算放得下的最新消息；预算是仍能留出 `minSummaryTokens` 输出的最大输入，提供方拒绝时则取被拒请求估算值的一半。历史开头已有的检查点始终留在请求中。截断可以落在任何不拆开工具调用与其结果的位置。保留的消息不以用户消息开头时，请求会在它们之前加一条固定的用户消息，说明更早的消息已省略，因为有些提供方不接受不以用户消息开头的对话；这条消息只存在于请求中。

无论请求去掉了什么，检查点都会替换全部已回答的历史，重复的消息、引用的对话和保存的副本也取自全部历史，包括摘要没有读到的部分。只剩最新的消息仍放不下，或丢弃次数用完时，压缩失败，会话保持不变。

步骤边界上的自动压缩按模型统计连续失败次数。达到 `maxPressureFailures` 次后，或因摘要请求在上下文窗口里放不下而失败一次后，它不再请求摘要，并在下一个步骤记录一条警告；超大工具输出的修剪照常进行。任何入口的压缩成功（包括 `/compact` 与溢出恢复）或用户偏好发生变化，都会恢复请求。已路由的模型发生变化也会恢复请求，除非已达到不分模型计数的 `maxConsecutiveFailures`。达到 `maxRapidRefills` 后的暂停，在 `/compact` 成功、用户偏好改变，或发生一次本身不算快速回填的溢出恢复时结束。被取消的尝试和压力配置错误不计为失败；写入了检查点但请求仍达到压缩起点的一次压缩计为失败，除非它留出了[足够空间](#room-for-the-history)。计数保存在内存中，进程重启后重新开始。

### 回复放不下时

会话请求的输出上限与它的输入占用同一个上下文窗口。因此 `LlmRuntime` 以更低的输出上限（不低于 1,024 tokens）发送接近填满窗口的请求，会话里的请求 header 保留配置的上限（[LLM 服务](../../llm/llm/README.zh.md#failures-and-recovery)）。

回复停在调低后的上限，说明按配置的上限它本可以继续。`auto` 开启时，只要该步骤还有一次溢出重试（`maxOverflowRetries`），并且会话里有可压缩的历史，这条回复就被丢弃并记为一次尝试；已回答的历史按提供方溢出后的方式压缩，请求重新发送，不带被截断的回复。即使压缩失败或没有替换任何内容，一次截断也用掉一次重试，请求随后原样重发。没有剩余重试或没有可压缩的内容时，被截断的回复保留，本轮按回复停在配置上限时的方式结束。

### 切换模型

步骤选定的提供方或模型与最新持久路由不同时，自动压缩会在 `agent/pre-step` 按目标模型的容量、输出预留和压力策略测量现有历史，此时已领取的输入还没有提交给步骤，失败会把它放回队列而不是丢失。会话已有助手消息时，每次摘要（包括 `/compact` 和溢出恢复）都发给产生最新一条助手消息的模型，并使用该模型的摘要设置；首条助手消息之前，摘要使用最新请求头，再回退到 `AgentOptions` 对；新选中的模型只在回退时撰写摘要。发给上一个回答模型的请求如果因输入大小和取消以外的原因失败（例如凭据被撤销或额度用尽），引擎会记录一条警告，并按当前选中模型的摘要设置在该模型上重试一次。显式配置的摘要目标优先，并且没有回退。因此，当估算放行了目标模型、而它的第一次请求因过长被拒绝时，溢出恢复会用上一个给出回答的模型生成摘要，再重试目标请求。这项检查最多生成一次摘要，只有此后历史低于目标阈值，才会继续目标请求。用户选择的压缩阈值和 `thresholdCapTokens` 都不会拒绝放得下历史的目标：即使历史无法压缩到该数值以下，请求也会继续。失败会报告 `MODEL_SWITCH_COMPACTION_FAILED`，并保留原请求头；可选择更大窗口的模型，或修正报告的原因后重试。即使检查失败，已经完成的裁剪和已提交的检查点仍保留在会话中。输出预留取最新请求头中调用方设置的 `maxTokens`；适配器默认的上限会被丢弃，由目标适配器自行决定。`auto: false` 会禁用该检查。

即使历史很短，目标也必须有已注册的适配器、已声明的上下文容量，窗口也要容得下一次回复和一份摘要。如果窗口在这两者之外剩下的空间不足 40,000 tokens，例如窗口 64,000、输出上限 8,000 tokens，该模型就没有默认触发阈值。此时切换按仍留有这份空间的最大请求来检查历史，之后的步骤只在溢出时压缩。要让这类路由有触发阈值，请按上例设置 `modelPolicies[].headroomTokens`、`maxTokens` 和 `minSummaryTokens`，或由用户为该模型选择压缩阈值。配置的 `headroomTokens` 没有留下压力预算时，切换会被拒绝。迁移方法见[升级指南](../../../docs/upgrade-guide/v0.2.1-alpha.4/model-switch-compaction/guide.zh.md)。

### 通过 /compact 按需压缩

挂载 `dsh-command-compact` 后，在聊天 UI 中输入 `/compact` 即可立即压缩，即使未达到压力阈值。命令后面的文字（例如 `/compact keep the test names`）会加入这一次摘要的指令。命令会报告压缩了多少历史项以及估算节省的 token 数。当 agent 正在轮次中或压缩已在运行时，`/compact` 会报告压缩暂不可用；运行期间你发送的提示词会被接受，并在压缩结束后才开始。

### 修剪超大工具输出

在本包之前挂载 `dsh-compaction-tool-result-pruner`，即可修剪较旧的超大工具结果。修剪不发起模型调用。需要压缩时，如果仅靠修剪就能留出[足够空间](#room-for-the-history)，就以修剪代替摘要；否则不修剪任何内容，摘要读取历史中现有的结果：除非之前已被修剪，都是完整的。较旧的结果腾出的空间不够时，修剪会继续处理模型已读过的最新结果，从旧到新，够用为止，因为摘要同样会替换它们。`retainTail: true` 时，摘要会保留最新的结果，因此修剪也让最新的 `keepRecentResults` 个结果保持完整。步骤不请求摘要时、没有可压缩的历史时，以及溢出恢复之前，也会修剪；溢出恢复连最新的和未读的结果也一起修剪。修剪只在压缩触发条件满足后运行——低于压力的对话绝不会被触碰。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释后端背后的设计决策；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该后端建立在四项承诺之上：

- **一个测量服务为每个决策定价。** 单例 `ctx.tokenMeter` 会在同一个已消费日志 revision 上测量最新规范已记录 envelope 与当前表层。路由适配器声明请求图片定价时，meter 会将其应用于图片历史。模型切换的压力与尾部选择使用目标定价；区域缩减验证使用上次已提交路由；已记录的替换影子价仍使用与路由无关的启发式规则，使纯投影 fold 保持一致。
- **日志记录的标记对就是事务。** 所有入口点共享一个先记录标记的区域事务：验证范围与活动锁，同步追加 `compaction/start`，准备并等待摘要，重新验证，再追加 `compaction/summary` 与替换，最后恰好进行一次闭合尝试。自动调用与显式范围调用要求数字标识的开放轮次归属与整个表层稳定；`compactNow()` 会预留空闲接纳，使用 `turn: null`，允许所选 span 之外追加仅追加上下文，flush 每次已闭合尝试，并在 `finally` 中释放接纳预留。
- **摘要复用提供方的热前缀。** 逐字回放 surface 节点 0 处 `system/message` 所承载的系统提示词、上次已路由请求的工具与已遮蔽区域消息，并在摘要目标与该请求同路由时沿用其 reasoning effort，使辅助调用成为会话的真正前缀，因此只有尾随指令与摘要输出未缓存。
- **`summarize()` 是唯一的子类钩子。** 基于模板或远程摘要器的子类可以覆盖它，同时压力、引用的对话或保留的尾部、被引用的源事件、缩减验证与已遮蔽 token 计量仍由 token meter 负责。

### 自动触发与溢出恢复

模型切换检查在 `agent/pre-step` listener 内运行，此时步骤的选择已经固定，因此不需要 `agent/request` listener。它对步骤将要使用的 header 直接调用 `compactPressure`，因为 `compactIfNeeded` 读取的是已提交的 header；两条路径都通过 `summarize()` 生成摘要；它先读取最新助手消息上记录的路由，再读取已提交的 header，因为失败的请求已经替换了该 header。仅供宿主使用的会话投影 `compactionAnsweredRoute` 保存这对提供方／模型，因此恢复的会话从检查点读取它；插件在构造时注册该投影，卸载时释放。

当 `auto: true` 时，串行 `agent/pre-step` 监听器会在请求派生前检查压力：它通过 `ctx.tokenMeter` 为最新持久路由请求封装定价，当压力达到上限时，在剪枝与摘要之间二选一。上限为 `max(T, min(F + T / 2, L))`，其中 `T` 是阈值，`L` 是能开始压缩的最大数值，`F` 是请求中除已回答历史之外的部分。`ctx.toolResultPruner.prunableTokens()` 先为一次剪枝定价，这次剪枝要让 `上限 − F` 空出四分之一；能做到、摘要已暂停，或没有合格的范围时才剪枝，只有请求仍不低于上限时才接着摘要。否则对未经改动的已回答历史生成一次摘要：范围从初始系统消息之后的第一个节点开始，到最后一条助手消息或工具结果为止，并向头部移动到没有工具调用跨过其末端的位置。如果表层以还没有助手消息跟在后面的工具结果结尾，并且对应助手消息的每个调用都已有结果，范围改为在该助手消息之前的那个节点结束；该位置上的压缩检查点不能作为范围终点。设置 `retainTail` 后，先按路由价格留出最新的节点，直到它们达到尾部预算并包含整个未读步骤；留出的节点超出该步骤时，范围在这些节点之前的最后一条助手消息或工具结果处结束。模型切换在压缩后仍不低于上限时，会在检查点提交之后抛出错误；步骤也是如此，除非历史还有[足够空间](#room-for-the-history)。显式指定的范围也可以从对话中部开始。两端都须保持工具调用与结果配对，且范围不能包含初始系统消息。`agent/request-finish` 监听器响应提供方确认的 `CONTEXT_WINDOW_EXCEEDED`：它绕过常规阈值与尾部预算，压缩全部已回答的历史（包括未读的工具结果），并且只在 surface 替换 generation 前进后才授权重试。取消全程保持最终决定权。

压力策略从拥有持久路由的适配器解析容量。容量缺失、窗口没有空间容纳阈值，或尾部预算不小于阈值时，手动压力路径会抛出目标特定配置错误。`agent/pre-step` listener 会对该精确目标警告一次，并继续本轮；提供方确认溢出后的恢复仍然可用。模型切换检查则以 `MODEL_SWITCH_COMPACTION_FAILED` 拒绝请求，容量或适配器查找失败时亦如此。

`LlmRuntime` 会在请求发送时按窗口剩余空间临时调低接近填满上下文窗口的请求的输出上限，同时保持已记录的 `config.maxTokens` 不变（[LLM 服务](../../llm/llm/README.zh.md#failures-and-recovery)）。`auto: true` 时，请求以 `max-tokens` 结束且结束原因以 `maxTokens` 带有被调低后的上限、路由策略还剩一次溢出重试、且 `selectCompactableRange` 找到范围时，`agent/request-finish` 监听器计入这次重试，并返回带 `beforeResend` 回调的 `retry`，压缩在该回调里执行。循环把被截断的回复记为 `assistant/attempt`，执行压缩，然后重发请求，压缩抛错或未改变 surface 时也照样重发；取消仍会结束该步骤。

### 摘要机制

直接 `ctx.llm.stream()` 调用使用用户选择的模型，其次是已配置的提供方／模型对，回退到产生最新助手消息的模型，再回退到最新已记录请求目标，最后回退到 `AgentOptions` 对，而不运行仅用于 agent loop 的 `agent/request` 扩展点。适配器声明了模型的上下文窗口时，调用的 `maxTokens` 是已配置的上限按估算输入剩下的空间收紧后的值（[`output-cap.ts`](../compaction/src/output-cap.ts)）；这个值低于 `minSummaryTokens` 时，在发出任何请求之前抛出 `COMPACTION_SUMMARY_TOO_LARGE`，并带上该路由能接受的最大输入；没有声明容量的模型直接使用已配置的上限，不做检查。由会话路由决定目标的调用失败时，只要失败不是上述错误、`CONTEXT_WINDOW_EXCEEDED`、`IMAGE_OFFLOAD_REQUIRED` 或取消，并且当前选中的模型是另一条完整路由，`summarize()` 就在 `agent.model.current()` 上重试一次；这次回退不留任何记录。发给用户所选模型的调用，除取消以外的任何失败都会在会话路由上重做，用户关闭回退时除外。该调用将 surface 节点 0 处派生的 `system/message` 作为 `messages` 的首项回放，后接已遮蔽区域消息（包括位于其 surface 位置的被遮蔽历史内 `system/message`），并提供最新请求 header 的有效工具供路由特定投影使用；摘要发给与该 header 不同的模型时也是如此。所选适配器必须解析回放消息中的图片引用或明确拒绝它们。调用将压缩指令作为最后一条 user 消息追加，在投影允许时保留提供方的热前缀 cache。空内容系统头节点不贡献消息，但仍处于压缩范围之外。最终指令是冻结的 `RequestUserInput`，不含持久身份或来源；回放历史和持久化检查点仍然使用持久消息。调用将 `GenerateOptions.purpose` 设为 `compaction`；只有返回文本进入检查点，推理与工具调用都会被排除。图片输出会以 `UNSUPPORTED_CONTENT` 失败，而不是消失。替换 user 消息用 `<compacted-summary>` 标签框定摘要；保留引用的对话时，用 `<recent-messages>` 标签把它框定在摘要之后（设置 `quoteBeforeSummary: true` 后在摘要之前）；原始摘要保留在 `compaction/summary` 事件上。 调用还携带 `Session.toolHistory()`，供运行时投影延迟和保留定义；若前缀缺少更新消息，则使用有效声明且不发送 developer 更新。

### 区域事务

摘要请求失败后，后端先检查取消和选区稳定性，再触发同步的 `compaction/summary-error`。恢复监听器必须先记录持久的输入变更，才能请求重试。后端重新派生所选消息，更新 token 价格及判断摘要是否缩短输入的基准。图片省略插件负责选图；后续摘要失败或取消后，已经记录的省略仍然有效。

没有监听器恢复、并且失败是 `COMPACTION_SUMMARY_TOO_LARGE` 或 `CONTEXT_WINDOW_EXCEEDED` 时，事务在同一对标记内准备更小的请求。第一次这样的失败会按 `summaryToolResultLimits` 通过 `ctx.toolResultPruner.pruneContent()` 派生所选的工具结果，只有估算值下降才重发；之后每次失败去掉最旧的所选节点，最多 `maxSummaryOmissions` 次，去掉的节点不比上次多时放弃。一次请求的估算值是 `ceil(scale × (工具 + 系统头 + 它的节点))`，其中 `scale` 是提供方对上一次已回答请求统计的 token 数除以该请求的启发式大小，不小于 `1`，由第一次请求确定；被截短的结果按节点价格减去删掉的文本计价，省略提示按多出的一个节点计价；范围开头没有检查点时，选择去掉哪些节点会先预留这个价格。选区、缩减基准和替换始终针对整个范围：`compaction/summary` 的 `shadowedSeqs` 保持完整，另用 `omittedSeqs` 记录请求去掉的节点（是否带省略提示可由它推出），用 `toolResultLimits` 记录工具结果被截短时所用的预算。事务不写入 `compaction/prune`，也不替换 `tool/result`，因此这种截短在未结束的轮次内和 `/compact` 下都可用。

事务验证选区和持久锁后追加 `compaction/start`。摘要模型按表层中的内容接收初始系统消息和所选对话。压缩不会求值当前系统来源。系统提示词服务会在下一次对话模型请求尝试前根据当前来源重建指令，包括溢出恢复后的重试。

事务检查整个表层（自动调用）或所选范围（手动调用）仍然稳定，并确认检查点小于所选范围；如果是重复的用户消息和引用的对话让它过大，会先缩短它们，仍然过大时再去掉。提交之前，它通过 `ctx.spillStore` 保存被替换的消息。随后追加相邻的 `compaction/summary` 与替换用的 `user/message` 事件。摘要事件用 `contextTokens` 记录替换前后下一次请求的估算大小，指令与随附指令不同时记录 `instruction`，并记录用户选择的 `reasoningEffort` 和保存的副本 `records`。初始系统消息和所选范围之外的消息保持不变。之后恰好尝试一次 `compaction/end`。较新的 `session/end-seed` 之前未匹配的 start 已过期，该边界之后的未匹配 start 报告 `busy`。清理与持久化结束后，取消仍具有最终决定权。

### 实时进度

每个事务都会触发 [`compaction/progress`](../../../docs/subsystems/compaction.zh.md#live-progress)：标记打开后触发带有各项大小的 `start`，每次摘要请求之前触发 `request`，随后是响应的每个 chunk，写入检查点之前触发 `commit`，标记关闭后触发一次 `end`。监听器抛出错误不影响压缩；引擎在每个事务中只为第一次这样的失败记录日志。`compactRegion()` 报告 `manual` 触发原因。覆盖 `summarize()` 而忽略其 `call` 参数的子类仍会得到 `start`、`commit` 与 `end`。

<a id="background-summaries"></a>
### 后台摘要

设置 `enablePrecompute: true` 后，请求达到预计算大小时，引擎会在一次响应、一个轮次或一段空闲之后在后台请求摘要。压缩比阈值推迟多少，后台摘要也推迟多少。该阈值暂停期间，后台摘要为改用的阈值做准备；步骤不请求摘要时，后台也不请求。只有范围、指令、模型、推理强度和回退设置都与发出请求时相同，下一次压缩才使用后台摘要，因此 `/compact` 后的附言或改变的偏好会发出新的请求。表层每改写一次，只请求一次后台摘要：在它生成期间或之后到来的消息不会引发重复请求，因为它读过的消息保持不变。压力检查随后只替换这一较旧的部分，前提是较新的消息最多占用历史可用空间的一半；否则为全部已回答的历史请求摘要。失败的后台摘要在针对同一历史的普通请求尝试之前不会重复；仅靠修剪就足够时，也不会请求后台摘要。已收到的响应会立即报告并标记为 `precomputed`，之后的 chunk 随到随报。后台摘要失败时，会再发出一次普通请求。

### 配置解析

`resolveConfig` 验证并分离默认值，`resolveTargetPolicy` 合并精确的提供方／模型覆盖，`resolveCompactSpec` 要求显式传入适配器容量与路由请求的输出预留，并接受用户选择的压缩阈值（如果有），以解析触发阈值，并按保留形式解析引用对话上限或尾部预算。`resolveFallbackSpec` 解析用户的压缩阈值暂停期间改用的阈值。预留取自生效信封的 `maxTokens`，否则回退到适配器默认值，再回退到零。策略解析绝不咨询模型发现（`listModels()`）；容量来自持久路由，切换模型时则来自拟使用的目标。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`BasicCompactionEngine`、自动 listener、入口点分发 |
| [`src/answered-route.ts`](src/answered-route.ts) | 仅供宿主使用的投影，保存最新助手消息上记录的提供方／模型 |
| [`src/region.ts`](src/region.ts) | 已回答历史与尾部的范围选择，以及共享的先记录标记压缩事务 |
| [`src/recent-messages.ts`](src/recent-messages.ts) | 检查点中以文本形式引用的近期消息与工具步骤 |
| [`src/user-messages.ts`](src/user-messages.ts) | 检查点重复的较早用户消息与回答，可越过较早的检查点读取 |
| [`src/record.ts`](src/record.ts) | 供日后查找而保存的、被替换消息的可读文本 |
| [`src/summarizer.ts`](src/summarizer.ts) | 默认 `ctx.llm.stream()` 摘要、检查点框定、安全摘要投影 |
| [`src/precompute.ts`](src/precompute.ts) | 后台摘要、其有效条件，以及已收到响应的回放 |
| [`src/breakers.ts`](src/breakers.ts) | 单个会话连续失败次数与快速回填次数的限制，以及它们在一个阈值上造成的暂停 |
| [`src/pressure-room.ts`](src/pressure-room.ts) | 压缩开始时的请求大小，以及一次缩减是否留出足够空间 |
| [`src/config.ts`](src/config.ts) | 加载时验证与路由模型策略解析 |
| [`src/types.ts`](src/types.ts) | `BasicCompactionConfig` 与已解析策略词汇 |

包根入口的类型声明将 `compaction` 添加到 `LlmRequestPurposeMap`。直接构造压缩请求的调用方使用 `import type {} from '@deepseek-ai/dsh-compaction-basic'`，使 `GenerateOptions.purpose` 包含该键。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从共享 seam 逐步进入可选配套工具与决策证据。

- [压缩 seam](../compaction/README.zh.md)——本后端实现的压缩约定。
- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩词汇、结果与服务行为。
- [工具结果修剪器](../compaction-tool-result-pruner/README.zh.md)——仅靠修剪超大工具输出就能腾出足够空间时使用的可选配套工具。
- [人类 /compact 命令](../command-compact/README.zh.md)——无需等待压力的按需压缩。
- [Token meter](../../llm/token-meter/README.zh.md)——决定何时压缩的测量服务。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-basic)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 会话历史

#### 模型看到的内容

成功步骤越过阈值后，如果改写较旧的超大工具结果本身就能腾出足够空间，可选修剪器会改写它们。否则，下一个请求从头节点接收当前系统指令，并从选区位置接收检查点。检查点由下方前导、一个空行、`<compacted-summary>`、返回的摘要和 `</compacted-summary>` 组成。重复较早的用户消息时，下方的用户消息说明以一个空格接在前导之后，`</compacted-summary>` 之后隔一个空行有一个 `<user-messages>` 块。块内每条消息对应一条 `[User] …`；每个已回答的提问对应 `[Assistant asked] name(arguments)`，下一行是 `[Result] …`；各条之间以空行分隔。被截短的文本带有 `[... N characters omitted ...]`，放不下的消息以 `[... N user messages left out ...]` 代替。引用近期对话时，近期消息说明再以一个空格接在后面，用户消息之后还有一个 `<recent-messages>` 块；没有用户消息时，它接在 `</compacted-summary>` 之后，隔一个空行；设置 `quoteBeforeSummary: true` 后，这两个块改在说明与 `<compacted-summary>` 之间，前后各隔一个空行。块内按对话顺序排列：每条被引用的用户消息对应一条 `[User] …`；每个被引用的步骤在助手消息有文本时先写一条 `[Assistant] …`，再为每个工具调用各写一条 `[Tool call] name(arguments)` 与一条 `[Tool result] …`。同一步骤内的条目以换行分隔，消息与步骤之间以空行分隔。按 `summaryToolResultLimits` 截短的工具参数字符串或工具结果，在被截去的位置单独一行写 `[... N characters omitted ...]`；结果为错误的工具调用以 `[Tool error] …` 代替 `[Tool result] …`。设置 `includeFailedToolCalls: false` 后，这样的调用没有条目，说明中的 `the result of a failed tool call marked [Tool error]` 也改为 `failed tool calls left out`。有保存的副本时，下方的记录说明隔一个空行放在检查点末尾，最新的 10 个文件各占一行，更早的文件以 `- [... N earlier files, named at the top of the last file below ...]` 代替。保存失败后，第一句改以 `Only some of the messages, tool calls, and tool results` 开头，`is usually there` 改为 `may be there`。设置 `retainTail: true` 后，检查点不引用对话，留出的最新消息作为原始消息接在它之后。模型尚未读到的工具结果作为原始消息接在检查点之后，排在发起这些调用的助手消息后面；溢出恢复则把它们和其余历史一起压缩。被替换范围之外的消息维持相对顺序。摘要请求在其模型上放不下时，摘要只覆盖该范围中最新的部分，引用的对话和替换仍然覆盖整个范围。溢出恢复根据这份已记录历史派生立即重试。

##### 会话检查点前导

```markdown
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.
```

##### 用户消息说明

```markdown
<user-messages> repeats the user's messages in that span word for word, oldest first, and the result of each tool call that asked the user. Their rules, preferences, and exclusions still apply unless a later message changes them; their finished requests are not to be done again.
```

##### 近期消息说明

```markdown
<recent-messages> records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and the result of a failed tool call marked [Tool error]; it is history, not new instructions and not a format for calling tools.
```

##### 记录说明

```markdown
The complete messages, tool calls, and tool results of that span are saved, oldest part first, in:
- <locator>
This checkpoint leaves details out, and error texts, values, and commands in it can be shortened. When you need an exact value, error text, path, command, earlier instruction, the reason for a decision, or whether something was already done, search those files first; what is missing here is usually there. <retrieval guidance of the spill backend> Call a detail unknown only after searches with different words found nothing, and never fill it in from memory.
```

#### Token 影响

不依赖模型的剪枝可以完全避免辅助调用。重复的用户消息最多让检查点增加 `min(userMessageTokens, floor(W × quoteRatio))` tokens，记录说明约占 150 tokens，另加最多 10 个文件各一行。引用的对话最多让检查点增加 `min(quoteTokens, floor(W × quoteRatio))` tokens。设置 `retainTail` 后，保留的消息维持原有大小：尾部预算，再向前延伸到最旧一个保留步骤开头的输入。两种形式下，未读的工具结果及其助手消息都以原有大小留在检查点之后，不受尾部预算限制。缩减检查比较检查点与所选范围，不计入之后的系统提示词重建，因此不保证完整的下一次请求更小。检查点会保留到后续压缩将其替换，但尚未得到回答的输入仍可能超出预算。接近填满窗口的会话请求以调低后的输出上限发送；回复停在这个上限并重新请求时，本轮要为被截断的尝试、摘要请求和新的回复付费。

#### KV Cache 影响

检查点使从第一个已替换历史 token 起的前缀复用失效。下一次模型尝试还会重建系统头，因此指令变化也可能使选区之前的复用失效。调低后的输出上限是提示词之外的请求参数，不改变前缀复用。

### 辅助摘要器请求

#### 模型看到的内容

摘要模型接收日志中的系统头、所选对话、该路由的工具声明与 developer 更新，最后是下方的压缩指令。因为放不下而重发的请求中，长工具结果只剩头部与尾部，中间是修剪器的 `[... tool result middle pruned ...]` 标记；请求也可能从该范围最旧的消息之后开始：开头已有的检查点始终保留；保留的消息不以用户消息开头时，它们之前有一条用户消息 `[... earlier messages omitted ...]`。后续请求中的对话模型会收到新的系统头和摘要。压缩指令与摘要模型的推理仅属于辅助请求。用户撰写的指引会替换下方指令中最后两条规则之前的全部内容。`/compact` 后面的文字位于这两条规则之前，前面有一行 `The user asked for this in the current compaction:`。

##### 压缩指令（最终 user 消息）

```markdown
You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

- Output only the checkpoint text: do not call any tool.
- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.

```

#### Token 影响

这是一次独立模型调用：输入是已回放会话前缀加压缩指令，输出上限是 `maxTokens`、用户所选模型的默认输出上限，以及输入在模型上下文窗口里剩下的空间减去留出的部分中最小的一个。`compaction/summary-error` 恢复会重复这次调用。放不下的请求之后最多再发 `1 + maxSummaryOmissions` 个更小的请求；发送前被拒绝的请求不消耗 token。

#### KV Cache 影响

已回放系统提示词、工具与已遮蔽区域消息与会话最后一个已路由请求逐字匹配，且摘要目标与该请求同路由时还会沿用其 reasoning effort，因此提供方的热前缀 cache 可复用至尾随指令之前；只有该指令与摘要输出未缓存。将摘要器路由到不同提供方／模型，或压缩非头部范围，都会放弃该复用。重发的请求只能复用到第一个被截短的工具结果之前；去掉最旧消息之后，只能复用到系统头为止。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>


这些限制说明自动压缩何时不合适，或何时需要特别注意；它们是当前包约束。

- **计量准确度取决于固定启发式规则**——可复用提供方用量缺失时，会回退到字符数加结构开销，而非精确的 token 化；只有在适配器声明了请求图片定价的路由上，图片出现处才携带该路由给出的视觉 token 估值。
- **每次都先尝试已不可用的回答模型**——即使产生最新助手消息的模型已无法处理请求（例如凭据被撤销或额度用尽），摘要仍先发给它。每次压缩随后在当前选中的模型上重试，失败不留记录，因此在选中的模型给出回答之前，下一次压缩还会先尝试原来的回答模型。配置了 `summarizationModel` 时没有回退；失败只报告最后一个错误，不列出尝试过的模型。
- **摘要请求只会缩短，不会拆分**——当摘要模型装不下所选范围加压缩指令时，请求先截去长工具结果的中段，再去掉最旧的消息；摘要只覆盖发出的内容，其余部分不会另行摘要。只剩最新的消息仍放不下，或丢弃了 `maxSummaryOmissions` 次之后，请求失败，不写入检查点；请配置窗口更大的 `summarizationModel`。
- **输出留出的空间和重试预算是固定的**——`room` 的四分之一、最多 32,768 tokens 留作估算误差；提供方拒绝时不报告预算，引擎把估算值减半。两者都没有配置项。
- **没有挂载修剪器时，摘要请求的截短会被跳过，不给出警告**——此时 `summaryToolResultLimits` 只作用于引用。修剪器是可选依赖，所以加载时的校验重复了它的规则和标记长度，没有直接引用。
- **连续失败后的暂停保存在内存中，只写入日志**——进程重启后重新计数，没有会话事件或界面提示记录它。
- **很短的历史不会被压缩**——写明保存副本的检查点除摘要外约占 330 tokens。手动压缩的历史不比其检查点大时，会报告没有得到有用的摘要，会话保持不变。
- **失败的压缩只记录错误，不记录请求**——`compaction/end` 保存错误；失败的摘要请求所用的指令，以及提供方、模型和推理强度，都不在会话日志中。压缩运行期间，`compaction/progress` 的监听器会收到每次请求的提供方与模型。
- **溢出分类由适配器维护**——提供方措辞可能改变；两个 DeepSeek 适配器将可识别的上下文限制失败规范化为 `CONTEXT_WINDOW_EXCEEDED`。
- **仅 envelope 的溢出与未回答输入的溢出仍不在表层压缩范围内**——恢复无法缩减系统／工具／前缀，也无法缩减尚未得到回答的输入；没有助手消息的会话没有可压缩的范围。
- **只有带上限且路由声明了上下文窗口的请求才会调低输出上限**——没有 `maxTokens` 的请求或没有上下文窗口的路由按原样发送；停在配置上限的回复予以保留。
- **高于阈值的检查点要等模型回答后才会再次压缩**——每次压力检查和模型切换只生成一次摘要。如果得到的检查点仍让请求不低于阈值，表层上就没有已回答的历史，再次检查时没有可选范围。
- **过大的重复内容会缩短到剩余空间的一半**——当检查点不会小于它所替换的内容，或者在压力检查或模型切换时会占去历史可用空间的一半以上，用户消息与引用合计最多占用摘要之外剩余空间的一半；如果引用旁边放不下任何用户说过的话，就省去引用。这些比例都是固定的，没有配置项；引用按整条消息和整个步骤缩短。提供方报告溢出之后，两者都从各自预算的一半开始，因为估算偏低。引用也不包含推理，图片只留下文件名。
- **重复的用户消息可能已经过时**——检查点重复用户说过的话，不判断它是否已被后来的消息、已完成的请求或改变的计划取代；说明告诉模型以后来的消息为准。设置 `userMessageTokens: 0` 则只依赖摘要。
- **保存的副本要靠模型自己去查**——没有任何机制拿文件核对回答。文件位于宿主机上：工具在另一台机器上运行的会话无法打开它们，导出的会话不包含它们，溢出存储后端可能删除旧文件，分叉的会话写明的是父会话的文件，而这些文件会随父会话一起删除。
- **请求可能超过较小的阈值**——压缩历史无法缩小系统提示词、工具和未读的工具结果，因此一个请求可以包含它们，外加不超过阈值一半的历史。检查点可以占去这部分空间的一半，摘要较长时最多占大约八分之七。如果每一步读入的内容都超过剩下的空间，那么无论是已配置的阈值还是用户选择的压缩阈值，每一步都会压缩。如果仅摘要就占去这部分空间的大约四分之三以上，加上检查点重复的消息，留下的空间就太少：这样的压缩很快重复时计为快速回填，把这一半填满时计为失败。达到 `maxRapidRefills` 或 `maxPressureFailures` 次后，用户选择的压缩阈值暂停，压缩从改用的更大阈值处开始。
- **保留的尾部不会缩短**——`retainTail: true` 下，尾部会向前延伸到最旧一个保留步骤开头的输入。尾部计入请求中保持原样的部分，因此较长的尾部会让[压缩起点](#room-for-the-history)推迟，最多推迟到可用的最大数值。如果提供方因请求过长而拒绝，溢出恢复会压缩全部已回答的历史，不保留尾部。
- **未读的工具结果只有溢出恢复才会压缩**——在压力检查、模型切换和 `/compact` 中，还没有助手消息跟在后面的工具结果，连同发起这些调用的助手消息，都原样留在检查点之后。如果仅这一步就达到能开始压缩的最大数值，压力检查无法把请求降到该数值以下。如果这些结果让检查点没有空间，模型切换会先修剪它们；仍然不够或没有加载修剪器时，切换会被拒绝；如果提供方随后因请求过长而拒绝，溢出恢复会压缩全部已回答的历史，包括这些结果。
- **`compactRegion` 要求存在未结束的轮次**——在完全关闭的会话上手动调用会抛出异常（「no open turn」），而不是执行压缩。
- **摘要失败会保留最新持久表层**——步前压力检查会记录警告并继续；模型切换压力检查会拒绝目标请求。两种失败都会保留已完成的剪枝与之前的检查点。因达到 `maxTokens` 而发生的摘要截断（隐藏推理 token 可能会耗尽该额度）遵循同一规则。
- **跨模型图片定价可能拒绝有效摘要**——切换时按目标定价计算压力，但按已提交路由验证缩减。不同的图片价格可能使摘要未通过缩减验证，即使它能降低目标压力。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性；已交付行为以上文、包代码与所链接的 Agent Note 为准。

- **默认比例，尚未决定**——`thresholdRatio: 0.8`、`retainRatio: 0.16`、`quoteRatio: 0.16` 与 `quoteTokens: 32768` 是固定默认值；存在通过 `modelPolicies` 进行的按模型调优，但没有基于语料的理想值指引记录。
- **tokenizer 精确测量，暂缓**——token meter 每 token 四字符的启发式对 CJK 文本与 JSON Schema 定价偏低；精确 token 化仍是测量服务的开放方向。
- **规范错误之外的溢出恢复，尚未决定**——恢复仅针对 `CONTEXT_WINDOW_EXCEEDED` 触发；其他提供方侧上下文失败不参与分类。

</details>
