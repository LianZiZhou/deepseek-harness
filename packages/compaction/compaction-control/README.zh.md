---
description: "上下文压缩的用户偏好与实时进度，供选择摘要模型、提示词和压缩阈值的用户，以及需要跟踪压缩进度的维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-control

[English](README.md) | 中文

## 概述

`dsh-compaction-control` 保存用户对上下文压缩的选择：由哪个模型写摘要、使用什么提示词、每个供应商或模型在多大的上下文时压缩、压缩时哪些内容逐字保留，以及对话如何显示正在进行的压缩。它还向跟踪某个会话的任意客户端报告压缩的实时进度，包括摘要文字和输入、输出的 token 数。压缩本身由 [`dsh-compaction-basic`](../compaction-basic/README.zh.md) 执行，它在每次压缩时读取这些偏好，因此修改从下一次压缩开始生效，无需重启。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

随附的 `dsh` 基础组合以 `compaction-control` 挂载此条目，所有偏好都未做选择，因此在用户做出选择之前，压缩按后端的配置工作。Web 与桌面应用通过 **设置 → 上下文压缩** 以及每个供应商页面的 **自动压缩** 分区编辑它，两者都由 [`dsh-client-ui-compaction`](../../client/ui-compaction/README.zh.md) 提供。

### 配置

```yaml
- id: compaction-control
  name: '@deepseek-ai/dsh-compaction-control'
  config:
    summaryProvider: deepseek-official
    summaryModel: deepseek-v4-flash
    compactAt: 80%
    providers:
      openai:
        compactAt: 200k
        models:
          gpt-6-luna: 128k
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `summaryProvider`、`summaryModel` | `''` | 写摘要的模型的供应商 id 与模型 id，须完全一致。两者都设置，或都留空以使用对话自己的模型 |
| `summaryEffort` | `''` | 该模型的推理强度；留空使用它的默认值 |
| `summaryFallback` | `true` | 摘要在该模型上失败时，用对话自己的模型重做 |
| `prompt` | `''` | 替换随附的摘要要求（说明摘要应保留什么）；留空使用随附文本 |
| `compactAt` | `''` | 没有更具体设置的所有模型的压缩阈值。对没有声明上下文窗口的模型，任何阈值都不起作用，写成 token 数也一样 |
| `providers.<id>.compactAt` | 未设置 | 一个供应商的所有模型的压缩阈值 |
| `providers.<id>.models.<model>` | 未设置 | 一个模型的压缩阈值 |
| `keepRecent` | `standard` | 检查点在摘要之后重复多少最新的消息与工具调用：`none`、`less`（四分之一）或 `standard` |
| `keepUserMessages` | `standard` | 检查点重复多少用户先前的原话：`less`（四分之一）、`standard` 或 `more`（两倍） |
| `background` | `true` | 在快到压缩阈值时于后台撰写摘要，前提是后端配置允许；`false` 总是等待摘要写完 |
| `trimToolResults` | `true` | 先缩短旧的工具结果，释放得太少时才写摘要；`false` 直接写摘要 |
| `display` | `stream` | 压缩进行时对话显示的内容：`stream`、`meter`、`bar`、`steps`、`outline`、`fold` 或 `line` |
| `maxPromptLength` | `20000` | `prompt` 的最大字符数 |
| `progressFlushMs` | `80` | 流式文字等待与后续文字合并发送的最长时间，单位为毫秒 |

除最后两个字段外，其余字段都是 volatile 的：修改直接到达运行中的服务，无需重新挂载。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-control)列出了全部可接受的字段。

### 选择压缩阈值

压缩阈值是不小于 10k 的 token 数，写作 `272k`、`1.5m` 或 `200000`；或者是模型上下文窗口的百分比，范围为 `5%` 到 `100%`。`k` 与 `m` 按十进制计算。空值表示不做选择。模型自己的阈值最优先，其次是所属供应商的阈值，再次是全局阈值；都没有时由后端自己的阈值决定。折算后不足 10k tokens 的百分比按 10k 计。超过模型可用范围的阈值会降低到仍能容纳一次回复和一次完整摘要请求的最大值。系统提示词、工具和未读的工具结果占去较小阈值的大部分时，请求可能超过该阈值（[详情](../compaction-basic/README.zh.md#room-for-the-history)）。在某个阈值处的压缩一再失败或释放得太少时，后端会暂停该阈值，改在更大的阈值处压缩（[详情](../compaction-basic/README.zh.md#apply-user-preferences)）。

供应商 id 是请求携带的路由 id，例如 `deepseek-official`；同一供应商的多个账号共用它。供应商 id 与模型 id 都按完全一致匹配。模型 id 可以包含 `/`、`.` 或 `:`，仍然是一个键。

### 在保留的内容与费用、等待之间取舍

这四项设置会影响费用以及压缩后模型可用的内容。默认设置适合作为起点，不保证费用最低。

| 字段 | 其他选项改变什么 |
|---|---|
| `keepRecent` | 减少后，每次压缩会留出更多空间，因此压缩更少、每一步更便宜，但模型只能通过摘要了解自己最近的步骤 |
| `keepUserMessages` | 增加后，用户的指令与更正会以原话保留更久，并占用历史的空间；减少则相反 |
| `background` | 关闭后，不会为没用上的摘要花费请求，摘要也能读到最新的消息，但撰写期间对话会停下等待 |
| `trimToolResults` | 关闭后，每条工具结果在被摘要取代之前都保持完整，摘要次数大约翻倍 |

### 修复被拒绝的值

服务拒绝它无法应用的值：只设置了摘要模型而没有供应商（或相反）、超过 `maxPromptLength` 的提示词，以及不是压缩阈值的文本。被拒绝的修改不会改变已保存的设置，写入方会收到 `settings/rejected` 以及指明字段的消息。如果手工编辑的 `cordis.patch.yml` 在启动时含有这样的值，此条目不会激活，启动过程会打印指明字段的警告，在文件改正之前压缩按后端自己的配置运行。

### 跟踪压缩进度

`compactionControl` 远程命名空间提供两个方法；它们的帧与字段定义在 [`src/types.ts`](src/types.ts) 中。

| 方法 | 结果 |
|---|---|
| `follow(sessionId)` | 在两次压缩之间保持打开的流。第一帧是 `idle`，或正在进行的压缩的 `snapshot`。此后每次新的压缩以 `snapshot` 开始，每个 `delta` 携带完整状态和需要追加的文字 |
| `describeProvider(provider)` | 供应商每个模型的上下文窗口、预留输出、应用用户偏好前的部署阈值和可用的最大压缩阈值 |

状态包含触发原因、当前阶段和各阶段的开始时间、摘要请求及其序号，以及 token 数。文字到达期间，输出 token 数是估算值；响应完成且供应商报告用量后，`usage.exact` 变为 `true`。带有 `restarted` 的 `delta` 使此前的文字作废，因为另一次请求取代了写出这些文字的请求。读取较慢的客户端会在一帧中收到错过的全部内容。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

`ctx.compactionControl` 实现了 [`dsh-compaction`](../compaction/README.zh.md) 的 `CompactionControl` 接口。后端在规划一次压缩时用 `ctx.get('compactionControl')` 读取它，没有它也能运行。服务位于根 realm，Agent 预设中隔离的 `compaction` realm 可以读取它。

Loader 的 `internal/config` waterfall 在修改保存之前运行。服务在 schema 解析之后于此检查自己的候选配置，使用的函数与构造函数相同。

后端在其预设的 realm 中发出 `compaction/progress`；服务以全局方式监听，把每个会话的更新折叠为一次运行。跟踪者持有对运行的引用而不是排队的帧，因此无论跟踪者有多少、读取多快，内存都以正在进行的压缩的文字为上限。阶段变化、新的请求和运行结束会立即发送；文字和用量在每次运行唯一的定时器上最多等待 `progressFlushMs`，没有跟踪者时不运行定时器。每个跟踪者收到最后一帧后，已结束的运行即被释放。会话销毁时丢弃它的运行并发送 `idle`；插件销毁时结束所有流。已用时间取自单调时钟。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、服务及其远程方法 |
| [`src/settings.ts`](src/settings.ts) | 检查保存的值，并读取它们表示的偏好 |
| [`src/run.ts`](src/run.ts) | 把一次压缩的更新折叠为状态与文字 |
| [`src/feed.ts`](src/feed.ts) | 按会话管理运行、合并帧并管理流的生命周期 |
| [`src/models.ts`](src/models.ts) | 供应商各模型的压缩大小 |
| [`src/types.ts`](src/types.ts) | 与客户端共用的类型 |
| — | 不发布运行时不变量伴随件；偏好就是 Loader 的配置，进度是后端所拥有事件的可丢弃视图。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩服务、它的结果与事件。
- [压缩后端](../compaction-basic/README.zh.md)——压缩何时开始，以及摘要如何请求。
- [设置页与进度卡片](../../client/ui-compaction/README.zh.md)——这些偏好和进度流的客户端部分。
- [设置表单](../../settings/settings/README.zh.md)——修改如何到达此条目的配置。

-----

<a id="model-experience"></a>
## 模型体验

### 摘要偏好

#### 模型看到什么

在随附默认值下没有任何变化。`prompt` 会在每次摘要请求的最后一条用户消息中取代随附的摘要要求；后端会在其后追加自己关于输出的固定规则。写摘要的是所选模型，对话的模型随后以该摘要作为检查点阅读。进度和显示方式从不到达模型。

#### Token 影响

更长的 `prompt` 在每次摘要请求中计费一次。较小的压缩阈值更早压缩，使对话请求更小、摘要更频繁；较大的阈值则相反。

#### KV Cache 影响

由对话自己的模型写摘要时，请求以对话为前缀，可以复用该缓存；换用其他供应商或模型则不能。每次压缩都会改写系统提示词之后的历史，因此较小的压缩阈值也会更早结束对这段历史的复用。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **进度只有实时数据**——在压缩结束之后才开始跟踪的客户端收到 `idle`；完成的检查点在会话日志中。
- **供应商大小按随附策略计算**——`describeProvider` 根据随附的比例和余量推算阈值，因此后端配置不同的 profile 看到的大小与实际生效的不同。正在进行的压缩的 `thresholdTokens` 来自后端。
- **保存时不检查摘要模型是否存在**——不再存在的模型会在下一次压缩时失败，届时由 `summaryFallback` 决定如何处理。
- **共享的辅助模型不用于压缩**——[`dsh-auxiliary-model`](../../llm/auxiliary-model/README.zh.md) 的选择用于标题、翻译、Timeline 报告与自动审查。除非在这里设置了摘要模型，摘要跟随对话模型，因为只有该模型能从提示词缓存读取历史。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

无。

</details>
