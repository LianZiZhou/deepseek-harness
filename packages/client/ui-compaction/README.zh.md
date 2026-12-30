---
description: "dsh Web 客户端的上下文压缩：对话中的实时进度、“上下文压缩”与“闲置上下文”设置页、每个供应商页面的相应部分，以及闲置对话的倒计时。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-compaction

[English](README.md) | 中文

## 概述

`dsh-client-ui-compaction` 在 Web 和桌面应用的对话中显示压缩进度。在 **设置 → 上下文压缩** 中，可以选择何时压缩、保留哪些内容、如何写摘要，并在保存前比较预计费用和摘要次数。供应商页面的 **自动压缩** 可设置该供应商和各模型的阈值。**设置 → 闲置上下文** 为闲置的对话刷新提示词缓存并压缩它们，默认关闭，带有效果预览。Host 未启用 [`dsh-compaction-control`](../../compaction/compaction-control/README.zh.md) 时，对话只显示普通压缩记录，界面不显示这些设置；未启用 [`dsh-idle-context`](../../compaction/idle-context/README.zh.md) 时，只是不显示闲置设置。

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
| **Token 用量** | 输入及缓存占比、输出及思考占比、生成速度和已用的输出额度 |
| **窗口占用** | 压缩前后的大小，以及窗口中保留、替换和写成摘要的部分 |
| **步骤** | 准备、读取历史、思考、写摘要和替换历史各用了多长时间 |
| **摘要大纲** | 摘要中陆续出现的标题和要点 |
| **折叠动画** | 用动画显示摘要如何替换较早的消息 |
| **单行** | 在一行里显示阶段、模型、token 数和用时 |

### 选择预设

**默认** 恢复部署时的全局阈值。**降低费用** 把全局阈值设为 150K，减少重复发送的近期步骤。**多留原话** 恢复默认阈值，保留更多用户消息，并暂停任务写摘要。保存前可以继续调整。预设不改变单独为供应商或模型设置的阈值。

**估算** 用一个 240 步的编程任务对比当前设置和默认设置，列出上下文峰值、摘要次数以及输入和摘要的预计费用。费用差异按 5% 取整，假设可复用的前文都命中缓存。选择模型后，估算会采用该模型的窗口、阈值和输入价格。窗口未知时，页面会注明使用了示例。

**压缩后保留的内容** 展示各选项对估算结果的影响。可以调整用户消息和近期步骤的保留量，选择是否先裁短较早的工具输出、是否在后台提前写摘要。如果压缩时摘要还没写完，任务仍需等待。

### 查看近期用量

**近期用量** 将每段对话中的请求按供应商和模型分组，默认统计最后一次请求在近 30 天内的组。评分依据可用的缓存命中、初始大小、增长量和当前阈值下的费用数据。曲线可用于对比各档预计费用。选择建议只会暂存对应模型的阈值。此区域需要 Host 启用 [`dsh-compaction-insights`](../../compaction/compaction-insights/README.zh.md#read-the-score)。

### 选择何时压缩

**压缩阈值** 可填写 token 数或窗口比例，例如 `345k` 或 `80%`。模型优先使用自己的阈值，其次是供应商阈值，最后是全局设置。**默认** 沿用部署时的策略。**单独设置的阈值** 列出所有例外，可逐项移除，也可以添加供应商。没有独立页面的供应商（例如 DeepSeek 账号）也可在此设置。

**单独设置模型阈值** 显示所选模型的窗口、阈值上限和当前阈值的来源。窗口至少为 1,000,000 token 时，可选 256K、400K 和 800K，并可比较各档的预计输入和摘要费用、写摘要次数。超过上限的选项会注明实际阈值。实际阈值相同的选项只显示一个，已选项除外。修改在保存后生效。选择 **跟随供应商或全局设置** 可移除模型阈值。

参考值分别来自工具或接口的默认设置、价格分档、检索测试和 DSH 估算，采用前请核对来源中的版本、地区和套餐。窗口示例不是压缩阈值，不提供应用按钮。选用参考值只会暂存该模型的阈值。在 **默认阈值高于参考值的模型** 中选择型号只会显示对应数据。

供应商页面的 **自动压缩** 列出每个模型的窗口、实际阈值和单独设置的值，并说明阈值受限或没有自动阈值的原因。供应商已下架的模型会保留在列表中，直到移除它的单独设置。大窗口选项只出现在符合条件的模型菜单中，不出现在供应商通用菜单中。

### 选择由谁写摘要、怎么写

默认由对话模型写摘要，可以复用提示词缓存。另选模型时，可能需要按全价重新读取整段历史。你可以设置该模型的推理等级，并选择它失败时是否改用对话模型。

**摘要提示词** 默认使用内置指令。可在 **模板** 中选择编程、简短、保留原话或研究与写作。点 **撤销** 可恢复被模板替换的提示词。编辑框显示字数，超过 20,000 个字符时无法保存。使用默认以外的提示词时，编辑框下方会显示固定规则，并附加在提示词之后。只想对一次压缩提要求时，在对话里输入 `/compact` 加说明。

设置页上的修改在点 **保存** 后才生效，离开页面会丢弃，因此有未保存的修改时，通往供应商页面的链接不可用，保存或放弃后恢复。保存时会保留其他窗口在此期间的修改。如果双方改了同一项设置，第一次 **保存** 不会写入并会说明原因，再次保存才会覆盖。供应商页面上的阈值和对话中的显示方式菜单会立即生效。

### 设置离开期间做什么

**闲置上下文** 有两项功能，默认都关闭：在提示词缓存快过期时刷新它，以及在闲置一段时间后压缩对话。**应用到** 下方的按钮可以打开所有模型的规则，或某个供应商、某个模型的规则；那里的每一行在修改之前显示沿用的值，**恢复沿用** 会移除这条规则。每个时间和大小都可以选预设值或自己填写。修改立即生效。供应商页面可以为该供应商开启或关闭这两项功能。

**效果预览** 按打开的规则播放一次离开的过程：缓存能保留多久、何时刷新、何时压缩对话，以及回来后第一条消息的花费与什么都不做时的对比。滑块选择离开多久，菜单选择某个模型的缓存和对话的大小。预览不发送请求，也不改变设置。两项功能都关闭时，预览按开启来展示。

闲置的对话有功能开启时，输入框下方的倒计时显示缓存还能保留多久、何时压缩对话。某项功能没有动作时，悬停提示会说明原因；点一下会立即刷新缓存。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

Host 通过空的 `apply` 注册 Loader 条目。浏览器中的 `src/client/progress` 注册 `compaction.progress.view` 组件工厂，`src/client/settings` 用它预览对话中的同一组进度组件。`src/client/contract/progress.ts` 声明工厂输入和显示顺序。

`src/client/progress` 在 `conversation.chat.node.frame` 槽中注册一层。除进行中的压缩外，这一层原样传递每一行；它按压缩 id 把行与进度流对应，`/compact` 则按命令 id 对应。`createRunSource` 在 Session 出现第一个进行中的行时打开 `compactionControl.follow`，在最后一个消失时关闭，因此空闲的对话不占用流。在匹配的帧到达之前以及流失败之后，该行保留原生文本。供应商没有输出时 Host 不发送帧，所以卡片自行推进已用时间。每种显示方式在整个过程中保持同一高度。

`src/client/settings` 通过 `ctx.configForms` 绑定 `compaction-control` 命名空间，只有在 Host 提供它时才挂载两处界面和导航图标。设置页以顺序 24 注册到 `settings.section`，在 `CompactionPageController` 中基于共享的 `SettingsFormModel` 暂存修改；`providers` 暂存为一组阈值修改，保存时每项写一个路径，因此其他地方在此期间存入的阈值会保留。留空会清除已存的字段；如果部署设置的值会因此重新生效，则存入 `''`。供应商部分注册到 [`settings.models.provider-section`](../ui-settings-models/README.zh.md)，每次修改只写一个路径，精确的模型 id 作为一个路径元素；清除阈值时，只由它填充的对象也会一并移除。写入逐个执行，被拒绝的写入会在对应的行上报告。

`effectiveSize` 使用 `dsh-compaction/compact-at` 的 `compactAtTokens`，按与 Host 相同的优先顺序计算，窗口与上限来自 `compactionControl.describeProvider`。页面用与 Host 相同的 `parseCompactAt` 检查填写的大小。

`src/client/settings/balance` 使用 [`dsh-compaction-insights`](../../compaction/compaction-insights/README.zh.md) 的 `estimate` 和 `model-advice` 入口。`src/client/settings/usage` 在打开页面或相关设置变化后读取 `compactionInsights`。`ModelFactsReader` 通过 `compactionControl.describeProvider` 读取所选模型、单独设过阈值的模型以及有参考值的供应商的窗口和阈值。

`src/client/settings/idle` 包含闲置页面、它在供应商页面的部分和倒计时。`IdleSettingsController` 把每次修改立即写成一次路径编辑，写入逐个执行。预览用 [`dsh-idle-context`](../../compaction/idle-context/README.zh.md) 中可在客户端使用的 `plan` 入口的 `idleTimeline` 计算时间线，与 Host 规划所用的函数相同。倒计时注册到 `conversation.composer.dock`，只在其输入框挂载期间跟踪 `idleContext.follow`。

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
- **模型参考范围**——只有与版本表匹配的型号才有公开参考。未列出的型号仍可根据个人用量获得建议。没有已知费率时，按普通输入价格的十分之一估算缓存输入。
- **闲置预览是估算**——它假定缓存输入为输入价格的十分之一，摘要为 3,000 token，输出为输入价格的五倍。
- **拒绝原因笼统**——保存被拒绝时只说明没有保存，不显示 Host 给出的原因，因为共享的设置表单只报告是否接受。
- **提示词上限固定**——页面按 `dsh-compaction-control` 内置的 `maxPromptLength` 检查提示词，Host 不会把部署自己的值发给客户端。部署设置的上限更小时，Host 会拒绝页面已接受的提示词；页面也不会接受超过 20,000 个字符的提示词。
- **没有提示词库**——页面只保存一份提示词，模板固定不变。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
