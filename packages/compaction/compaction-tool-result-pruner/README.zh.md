---
description: "面向组合压缩（compaction）部署场景的工具输出修剪：选择大小限制或排查超大工具结果为何被缩短。"
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-tool-result-pruner

[English](README.md) | 中文

## 概述

`dsh-compaction-tool-result-pruner` 防止超大工具输出填满上下文窗口。压缩触发条件满足后，它会把较旧结果中超出预算的文本替换为长度受限的头部、一个标记与长度受限的尾部。模型还没读到的结果保持完整；修剪较旧的结果已能腾出足够空间时，最新的结果也保持完整。加载了溢出存储后端时，会先保存完整文本，标记中写明文件位置，模型可以重新读取。修剪不发起模型调用，并可能让摘要不再必要。字符预算只能近似 token 用量；token meter 负责判定压力是否得到缓解。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当工具输出经常主导对话窗口时，在 `dsh-compaction-basic` 旁挂载本包。修剪会改变模型看到的内容——更短的结果——并让压缩有更少的历史需要压缩。

### 最小可用组合

按此顺序挂载 token 测量、本包与后端：

```yaml
- name: '@deepseek-ai/dsh-token-meter'
- name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
- name: '@deepseek-ai/dsh-compaction-basic'
```

有了这些配置行，只要修剪本身就能腾出足够空间，较旧的超大工具结果就会自动被修剪。再挂载一个[溢出存储后端](../../spill/README.zh.md)，模型就能重新读取被移除的文本。你可以通过检查后续请求是否显示修剪后的结果来确认成功；完整原始内容仍保留在会话日志中。

### 什么会被修剪

每个文本超过阈值的较旧工具结果都会被替换为修剪版本：配置的头部、一个标记与配置的尾部。最新的 `keepRecentResults` 个结果保持完整；还没有助手消息跟在后面的结果也保持完整，因为模型还没读到它们。较旧的结果腾出的空间少于压缩后端所需时，也会修剪模型已读过的最新结果，从旧到新，够用为止。只有溢出恢复，以及切换到放不下它们的模型时，才会连模型还没读到的结果一起修剪。标记写明移除了多少字符，以及完整文本保存在哪里。没有溢出存储后端，或保存失败（会记录一条警告）时，使用简短的「middle pruned」标记，不写文件位置。图片与结构化块等富内容保持原有顺序，并保留日志中的所有图片省略选择。替换保留工具调用、步骤、错误与元数据——只有文本内容发生变化。如果替换无法被记录，运行会失败，已应用的修剪仍会保留。

### 设置大小限制

所有设置都可选；默认在较旧的结果足以腾出空间时保持最新的 12 个结果完整，并把更旧的、文本超过 8,192 个字符的结果修剪为其前 4,096 加后 1,024 个字符，并用标记连接。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-tool-result-pruner)是涵盖所有配置字段的真源。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `thresholdChars` | `8192` | 合并文本超过此 Unicode 码点数时修剪。 |
| `headChars` | `4096` | 保留的开头 Unicode 码点数。 |
| `tailChars` | `1024` | 保留的末尾 Unicode 码点数。 |
| `keepRecentResults` | `12` | 除模型还没读到的结果之外，在较旧的结果足以腾出空间时保持完整的最新工具结果数；非负整数。 |
| `wireCut` | — | 已弃用，没有作用；`true` 会记录一条警告。 |

字符数以 Unicode 码点计，因此切片绝不会拆分 emoji 对，但多字符字素仍可能被切断。头部加简短标记加尾部之和必须不超过阈值，因此有效配置可以修剪每个超出预算的结果，不会增长或重复改写。写明文件位置的标记更长；如果它需要的空间超过阈值所余，头部会相应缩短，仍然不够时改用简短标记。未知设置会导致插件在构造时被拒绝。

### 修剪何时运行

修剪只在压缩触发条件满足后运行：达到压力阈值时，如果修剪本身就能腾出足够空间、摘要已暂停，或没有可压缩的历史，`dsh-compaction-basic` 就会调用它；切换到放不下未读结果的模型之前，以及溢出恢复之前，也会调用。低于压力时不会修剪任何内容，修剪本身也不发起模型调用。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释修剪器背后的设计决策；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该修剪器建立在三项承诺之上：

- **确定性的单次收敛。** 按 Unicode 码点以固定预算切片，因此每个发出的结果在文本码点上最多包含已配置的头部，加一个标记和恰好为配置长度的尾部，不大于 `thresholdChars`，且严格小于触发输入。
- **可安全回放的替换。** 原始事件保留在仅追加日志中；替换通过 `sourceEventSeqs` 引用它，因此回放可以恢复产生已剪枝结果的精确输入。
- **影子价格协议。** `compaction/prune` 会紧邻替换事件并位于其前，通过注入的 token meter 为被替换的精确范围定价，使纯消费方无需每节点状态即可减去它——即 `compaction/prune` 事件上记录的共享协议。

### 剪枝机制

`prunableTokens(session)` 在不改变会话的情况下为一次剪枝定价，后端据此在剪枝与摘要之间选择。给出 `freeTokens` 时，两个调用都会继续处理最新的 `keepRecentResults` 个结果，直到估算达到该数值，但不触及未读的结果。`pruneSession(session)` 先选出结果，通过 `ctx.spillStore` 并行保存它们的文本，再同步改写；其间已离开表层的结果会被跳过。剪枝按 Unicode 码点测量 `text` 块（非文本块计为零），生成长度受限的替换——内容已在预算内时则不替换——并把每个超出预算的工具结果换为一条新追加的 `tool/result`，该事件替换原始事件并通过 `sourceEventSeqs` 引用它，前面紧跟一条 `compaction/prune` 影子价格事件。会话拒绝替换时，运行会失败；本次扫描中先前已提交的替换仍会保留。非文本块保持原始相对位置，切片绝不会拆分 UTF-16 代理项对。`pruneContent(blocks, limits)` 按本次调用给出的预算对单个结果做同样的变换，预算的校验与插件配置相同，并且不写入任何事件；摘要请求放不下时，`dsh-compaction-basic` 用它截短请求中的工具结果，会话中的结果保持完整。精确签名见 [`src/index.ts`](src/index.ts)。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`ToolResultPruner` 服务、`prunableTokens` / `pruneSession` / `pruneContent` / `measureContent` |
| [`src/config.ts`](src/config.ts) | `PRUNE_MARKER`、`savedPruneMarker`、默认值、码点计数、预算验证 |
| [`src/types.ts`](src/types.ts) | `ToolResultPruneConfig`、`ResolvedConfig`、`PruneOptions`、`PruneLimits`、`PrunedEntry`、`PruneResult` |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从消费后端逐步进入共享 seam 与定价服务。

- [压缩基础后端](../compaction-basic/README.zh.md)——决定仅靠修剪是否足够的后端。
- [压缩 seam](../compaction/README.zh.md)——本包接入的压缩约定。
- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩词汇、结果与服务行为。
- [溢出存储](../../spill/README.zh.md)——为模型保存完整文本的可选服务。
- [Token meter](../../llm/token-meter/README.zh.md)——判定修剪是否缓解压力的测量服务。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-tool-result-pruner)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 已剪枝的工具结果

#### 模型看到的内容

剪枝之后，后续请求看到的将是保留的头部、一个标记和保留的尾部，而非被移除的文本。有保存副本时，标记是 `\n\n[... N characters removed here to free context; the text before the removal is saved at: <locator>. <溢出存储后端的读取提示> ...]\n\n`，否则是 `\n\n[... tool result middle pruned ...]\n\n`。富内容块保持原有顺序。除非模型去读保存的文件，否则不会看到原文的第二份副本。

#### Token 影响

每个已改写工具结果最多包含 `thresholdChars` 个文本码点。剪枝本身不会发起模型调用；剪枝本身就能腾出足够空间时，compaction-basic 以剪枝代替摘要；否则摘要器读取的是完整的结果。摘要请求在其模型上放不下时，会按 compaction-basic 更小的 `summaryToolResultLimits` 再次截短结果后重发，只改这一次请求。

#### KV Cache 影响

替换较早的结果会使从第一个改变的 token 起的复用失效。当其路由、envelope 与之前的历史保持一致时，已剪枝前缀可以复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明修剪何时不合适，或何时需要特别注意；它们是当前包约束。

- **字符预算不是 token 预算**——不同提供方的 token 密度各异，因此 `ctx.tokenMeter` 仍负责判定修剪是否缓解了请求压力。
- **剪枝只基于语法**——它保留开头与结尾，不解释中间哪些行在语义上重要。
- **保存的副本是单独的文件**——保留多久由溢出存储后端决定；它的清理可能删除标记仍指向的文件。无论如何，会话日志都保留原文。
- **字素簇可能被拆分**——按码点切片可保护代理项对，但不会执行考虑区域设置的字素簇分割。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性；已交付行为以上文、包代码与所链接的 Agent Note 为准。

- **语义化中间选择，尚未决定**——剪枝盲目保留头部与尾部；判断中间哪些行重要需要模型或结构化启发式，两者都未随附。
- **基于 token 的预算，暂缓**——预算以 Unicode 码点计；改为基于 token 的预算需要 token meter 未暴露的估算器约定。

</details>
