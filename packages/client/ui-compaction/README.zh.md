---
description: "dsh Web 客户端的上下文压缩：对话中的实时进度、“上下文压缩”设置页，以及每个供应商页面的自动压缩部分。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-compaction

[English](README.md) | 中文

## 概述

`dsh-client-ui-compaction` 是 Web 与桌面应用中的压缩界面。压缩进行时，对话里对应的那一行会以七种显示方式之一展示实时进度。**设置 → 上下文压缩** 决定对话何时压缩、压缩后留下什么、摘要如何生成与显示，并用图示展示每个选择的预计影响。每个供应商页面都有 **自动压缩** 部分，设置该供应商及其各个模型在多大时压缩。这些偏好和进度流属于 [`dsh-compaction-control`](../../compaction/compaction-control/README.zh.md)；没有这个 Host 插件时，对话保留普通的压缩行，相关设置不会出现。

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

### 查看进行中的压缩

无论是自动压缩还是 `/compact`，进度卡片都会取代进行中的压缩行。卡片里的菜单可以更换显示方式，立即对所有对话生效。带 `~` 的数字是估算值，供应商报告实际用量后会被替换。压缩结束后，这一行恢复为普通的结果行。

| 显示方式 | 内容 |
|---|---|
| **实时文字** | 先是模型的思考过程，然后是正在写的摘要 |
| **用量仪表** | 输入及其缓存占比、输出及其思考占比、速度，以及输出上限已用的部分 |
| **窗口占用** | 压缩前后的大小，以及窗口中保留、替换和写成摘要的部分 |
| **步骤** | 准备、读取历史、思考、撰写摘要和替换历史，各自附带用时 |
| **摘要大纲** | 摘要中陆续出现的标题和要点 |
| **折叠动画** | 旧消息折叠成检查点 |
| **单行** | 在一行里显示阶段、模型、token 数和用时 |

### 选择偏重什么

**均衡** 是默认组合，花费和保留的细节之间最划算。**更省** 让大窗口模型到 150K 就压缩，并少重复最近的步骤。**记得更牢** 多重复用户写过的话，并在写完摘要后才继续对话。选择组合会暂存下方的各项设置，之后仍可逐项调整；与任何组合都不一致时，页面会说明这是用户自己的组合。

**预计效果** 画出 240 步编程任务中上下文大小的变化，对比当前选择与默认设置，并给出费用、压缩次数和最大的上下文。菜单可以更换估算用的模型：结果取决于它的窗口、阈值，以及公开的缓存输入价格。这些是估算，不是实测；费用只算输入和摘要，差异按 5% 取整。模型窗口未知时，页面会说明使用的是示例。

**压缩后留下什么** 用卡片列出四项设置，每个选项都配有图示和预计结果：用户的原话、最近的步骤、是否先裁短旧的工具输出，以及是否在后台写摘要。**小技巧** 列出节省上下文的使用习惯，各自附带来源。

### 查看自己的用量

**你的用量** 评价用户最近 30 天的对话用各模型的窗口用得如何。满分 100 的得分有四项：缓存命中、第一次请求的大小、每次请求的增长，以及压缩大小。下方一句话说明最低的一项可以怎么改。曲线显示同样的请求在各个压缩大小下的费用，并标出现在的大小和最划算的大小；按钮只为这个模型暂存最划算的大小。Host 在后台以及这些设置更改后计算数据；**重新计算** 立即再算一次。计算方法见 [`dsh-compaction-insights`](../../compaction/compaction-insights/README.zh.md#read-the-score)。Host 没有运行该包时，不显示这一部分。

### 选择何时压缩

**压缩阈值** 可以选预设大小、窗口比例，或填写 `345k`、`80%` 这样的自定义值；**默认** 沿用内置策略，按每个模型的窗口决定。模型先用自己的阈值，再用供应商的，最后用这里的。**单独设置的阈值** 列出为单个供应商或模型设置的所有阈值，可以逐个移除，也可以添加供应商。没有自己页面的供应商（例如 DeepSeek 账号）在这里设置。

**推荐的大小** 列出用户的模型中有更合适阈值的那些，并说明原因、附上来源：超过某个大小后全部输入都会涨价，或有公开测量显示模型在更长的上下文里能找回多少内容。按钮只为这些模型暂存该阈值。页面会显示来源的核对月份。

在供应商页面，**自动压缩** 设置该供应商的阈值，并列出它的模型：窗口大小、实际压缩的大小，以及模型自己的阈值。超出模型上限的阈值会降到可用的最大值，并在该行说明。模型因窗口太小或大小未知而不会自动压缩时，该行也会说明。供应商已不再提供的模型只要还有阈值就会继续列出，以便移除。

### 选择由谁写摘要、怎么写

**摘要模型** 默认使用对话模型，也可以另选。对话模型能复用提示词缓存；其他模型要按全价重读整段历史。另选模型后，还可以设置它的推理等级和 **失败时改用对话模型**。

**摘要提示词** 初始为内置提示词。**模板** 可以把它换成编程交接、极简、保留原话，或研究与写作；如果模板替换了你自己写的提示词，**撤销** 可以找回。提示词最多 20,000 个字符；编辑框会显示字数，超出时无法保存。编辑框下方的规则始终附加，无法修改。只想对一次压缩提要求时，在对话里输入 `/compact` 加说明。

设置页上的修改在点 **保存** 后才生效，离开页面会丢弃，因此有未保存的修改时，通往供应商页面的链接不可用，保存或放弃后恢复。保存时会保留其他窗口在此期间的修改。如果双方改了同一项设置，第一次 **保存** 不会写入并会说明原因，再次保存才会覆盖。供应商页面上的阈值和对话中的显示方式菜单会立即生效。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

Host 一半是空的 `apply`，存在只是为了让本包持有一个 Loader 条目。浏览器一半由两个模块组成，共用显示组件：`src/client/settings` 只通过 `src/client/contract/progress.ts` 引用 `src/client/progress`。

`src/client/progress` 在 `conversation.chat.node.frame` 槽中注册一层。除进行中的压缩外，这一层原样传递每一行；它按压缩 id 把行与进度流对应，`/compact` 则按命令 id 对应。`createRunSource` 在 Session 出现第一个进行中的行时打开 `compactionControl.follow`，在最后一个消失时关闭，因此空闲的对话不占用流。在匹配的帧到达之前以及流失败之后，该行保留原生文本。供应商没有输出时 Host 不发送帧，所以卡片自行推进已用时间。每种显示方式在整个过程中保持同一高度。

`src/client/settings` 通过 `ctx.configForms` 绑定 `compaction-control` 命名空间，只有在 Host 提供它时才挂载两处界面和导航图标。设置页以顺序 24 注册到 `settings.section`，在 `CompactionPageController` 中基于共享的 `SettingsFormModel` 暂存修改；`providers` 暂存为一组阈值修改，保存时每项写一个路径，因此其他地方在此期间存入的阈值会保留。留空会清除已存的字段；如果部署设置的值会因此重新生效，则存入 `''`。供应商部分注册到 [`settings.models.provider-section`](../ui-settings-models/README.zh.md)，每次修改只写一个路径，精确的模型 id 作为一个路径元素；清除阈值时，只由它填充的对象也会一并移除。写入逐个执行，被拒绝的写入会在对应的行上报告。

`effectiveSize` 使用 `dsh-compaction/compact-at` 的 `compactAtTokens`，按与 Host 相同的优先顺序计算，窗口与上限来自 `compactionControl.describeProvider`。页面用与 Host 相同的 `parseCompactAt` 检查填写的大小。

`src/client/settings/balance` 包含组合和估算的图示。估算本身和推荐来自 [`dsh-compaction-insights`](../../compaction/compaction-insights/README.zh.md) 中可在客户端使用的 `estimate` 和 `model-advice` 入口，因此预览与用户自己的数据采用同一套计算。`src/client/settings/usage` 在打开页面时，以及数据所依据的设置更改后，通过 `compactionInsights` Remote 命名空间读取这些数据。`ModelFactsReader` 通过 `compactionControl.describeProvider` 为每个供应商读取一次窗口和阈值，并且只读取估算所用的模型，以及提供了有推荐的模型的供应商。

设置页的预览在 `simulatedRun` 上绘制真实的显示组件；它是已用时间的函数，不发起模型请求。一个计时器驱动屏幕上的预览，没有预览可见时停止；减少动态效果时只显示一个静止画面。预览对辅助技术隐藏，选择本身是原生单选组。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [compaction-control](../../compaction/compaction-control/README.zh.md)——保存的偏好、校验和进度流。
- [compaction-basic](../../compaction/compaction-basic/README.zh.md)——压缩如何运行并应用这些偏好。
- [ui-settings-models](../ui-settings-models/README.zh.md)——供应商页面及其部分槽。
- [ui-chat](../ui-chat/README.zh.md)——压缩行与行外层槽。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 [`dsh-compaction-control`](../../compaction/compaction-control/README.zh.md)，本包编辑它的提示词、模型和阈值。用户保存某个模板后，`src/client/settings/prompt-templates.ts` 中的提示词模板会发送给摘要模型。

#### KV Cache 影响

没有直接影响。由对话模型写摘要时会复用已缓存的前缀；换成其他摘要模型则不能。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **估算只用一种典型任务**——任务每一步的工具输出量固定，除摘要外不计输出 token，因此真实对话的费用可能不同。
- **推荐只覆盖列出的模型**——`dsh-compaction-insights` 按模型 id 的开头识别模型。价格和测量结果会变化；没有列出的模型不会得到推荐，估算时把缓存输入按输入价格的十分之一计算。
- **拒绝原因笼统**——保存被拒绝时只说明没有保存，不显示 Host 给出的原因，因为共享的设置表单只报告是否接受。
- **提示词上限固定**——页面按 `dsh-compaction-control` 内置的 `maxPromptLength` 检查提示词，Host 不会把部署自己的值发给客户端。部署设置的上限更小时，Host 会拒绝页面已接受的提示词；页面也不会接受超过 20,000 个字符的提示词。
- **没有提示词库**——页面只保存一份提示词，模板固定不变。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
