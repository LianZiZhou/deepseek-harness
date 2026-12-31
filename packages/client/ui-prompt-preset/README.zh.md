---
description: "面向编辑规则栈或切换任务提示词预设的用户与维护者的提示词预设浏览器界面。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-prompt-preset

[English](README.md) | 中文

## 概述

本包是提示词预设的浏览器一半。资源库页面按叠加顺序列出预设，每一行可开关、可拖到新位置，点开后进入该预设的页面，其中有有序规则、它默认用于哪里、匹配哪些模型，以及新会话得到的结果。新任务界面与任务标题栏中的切换器为单个任务开关预设。修改先暂存，保存时才写入。每次预览都由 Host 按主视图显示的任务给出。没有 Host 的预设存储时，页面会说明这一点，切换器不出现。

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

把 `dsh.client` 行加入 Web 名册即可，没有需要配置的项。node 一半是空的 `apply`，只为让插件出现在 Loader 中；浏览器一半注册两个界面：

| 界面 | 插槽 | 位置 |
|---|---|---|
| 资源库页面 | `library.page` | `id: 'prompt-presets'`、`order: 20`——在技能与 MCP 服务器之后 |
| 新任务切换器 | `conversation.hero.controls` | `id: 'prompt-preset'`、`order: 10`——在 agent-preset chip 之后 |
| 任务切换器 | `conversation.session.header.actions` | `id: 'prompt-preset'`、`order: -9`——紧随 agent-preset 标签之后 |

一个任务可同时应用多个预设：所有已启用且选择器匹配任务模型的预设，按列出的顺序依次应用。拖动行首的手柄，或聚焦手柄后按上、下方向键即可移动它。顺序与行内开关会立即经 `promptPresets.reorder` 与 `promptPresets.update` 写入；预设页面上的其余内容等到**保存**。行尾的 **⋯** 菜单可复制预设，也可删除自己创建的预设。副本不会成为任何地方的默认值。「命中时单独运行」存储 `exclusive`。

「默认用于」把预设加到全部工作区、分组、工作区、供应商或模型的新会话中，并选择它接在较低层的预设之后还是替换它们。「最终结果」按未保存的修改显示所得会话，其下的「提示词内容」打开提示词预览。两者来自 [ui-session-defaults](../ui-session-defaults/README.zh.md#use-this-package)。部署设为默认的预设带有一个标签，去掉它在「保存」后生效。「保存」先存储预设，再存储它的默认位置；只有后者失败时，页面会说明，再点「保存」会重试。删除预设前会先把它从所有层中去掉。没有该插件时，**⋯** 菜单设置部署的默认预设，页面只显示提示词预览。

在「按模型名匹配」下选择预设自动应用于哪些模型；这一行默认折叠，并显示已有几项。「添加模型」打开弹窗，其中的 models.dev 树（厂商 > 系列 > 版本 > 模型）通过 `ctx.remote.modelCatalog` 读取，带搜索框、目录来源与上次检查时间，以及让 Host 立即下载 models.dev 的按钮。勾选厂商、系列或版本会存储该节点的选择器，因此之后目录在该处新增的模型也被覆盖，其下每个节点显示为已覆盖。勾选模型存储其确切的模型 ID。弹窗的「手动填写」标签可任意组合厂商、系列、版本要求（如 `>=5 <6`）与模型模式。一组智能体类型复选框作用于全部选择器。名称模式保留供应商路由模式及其供应商复选框；复选框经 `ctx.modelDirectories` 列出与聊天模型菜单相同的目录，并随它更新。Host 发出 `model-catalog/updated` 时目录树会重新读取。

每条规则收起为一行，写明它做什么；点开即可编辑字段，拖动手柄或用方向键可改变规则的应用顺序。新建预设打开同样的页面，多一个 ID 字段，点「创建」之前不会存储任何内容。有未保存的修改时，底部出现保存条，并说明还缺什么。保存后页面保持打开；「取消」和离开页面在丢弃修改前都会先询问。如果预设在此期间被别处修改，保存会被拒绝，不覆盖任何内容；此时「取消」会显示新版本。

所有界面都通过 `ctx.remote.promptPresets` 读取同一份名册，并在 `prompt-presets` 命名空间的 `settings/document-updated`、Host 自己的 `prompt-preset/changed`，以及 `connection/reset` 时一起刷新。

提示词预览通过 `promptPresets.previewStack`，以「叠加本任务的预设」（草稿处于当前任务运行的已启用预设中自己的位置）或「仅此预设」的方式应用草稿。多个预设同时应用时，由某个预设的规则创建的小节会标明该预设，来自其他预设的警告也会写明它的名称，而丢弃前面预设所添加内容的 `replace` 规则会在该规则旁标出。

打开「小节」中的一行，可在弹窗里阅读该小节的全文。「提示词」可显示纯文本，也可按完整 ID 分组，并保留模型看到的顺序。分组可分别或全部折叠、展开。「显示改动」将草稿与同一任务未应用预设的正文比较；悬停或聚焦已展开的变量值可查看原占位符，例如 `{{model}}`。

按 ID 筛选规则的作用小节。找不到目标时可手动添加完整 ID，例如另一个任务才有的小节。「修改小节」和「插入」选择一个目标；「移除」和「查找替换」可多选，筛选不会清除已选项。

### 切换器是控件，不是标签

agent-preset 的界面分成事前的 chip 与只读的标题栏标签，因为任务的组合一旦开始就被固定。提示词预设不是：系统提示词每一步都会重新渲染，因此标题栏提供实时菜单，文案也明说改动自下一轮起生效、已发送的消息不受影响。chip 显示任务运行的第一个预设及其后还有几个。菜单中正在运行的预设带勾；选择它会为本任务关闭它，选择其他预设会为本任务开启，菜单保持打开以便继续选择。手动开关过的预设会标明；「交给模型决定」通过 `resetToggles` 清除这些选择，「不使用预设」则一个也不运行。该控件沿用相邻元素的几何：在新任务界面上与 agent-preset chip 一致，在标题栏中则采用 agent-preset 标签较小的尺寸。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | `apply`：词典、两处插槽注册、刷新接线、预览目标 |
| [`src/client/page-store.ts`](src/client/page-store.ts) | 资源库页面的控制器：名册、一份草稿及其默认位置、对话框、防抖预览 |
| [`src/client/seat-store.ts`](src/client/seat-store.ts) | 切换器的控制器：菜单名册，以及开关、重置与选择的写入 |
| [`src/client/models-dev-store.ts`](src/client/models-dev-store.ts) | models.dev 目录树、其状态与手动刷新 |
| [`src/client/match-model.ts`](src/client/match-model.ts) | 纯选择器模型：每个树节点的选择器、已选或已覆盖、chip、搜索 |
| [`src/client/ModelsSection.tsx`](src/client/ModelsSection.tsx) / [`ModelPicker.tsx`](src/client/ModelPicker.tsx) | 选择器 chip、智能体类型与名称模式；含目录树与手写选择器表单的弹窗 |
| [`src/client/preset-model.ts`](src/client/preset-model.ts) | 纯草稿模型，以及决定是否提供「保存」的检查 |
| [`src/client/PresetsPage.tsx`](src/client/PresetsPage.tsx) | 页面在导航与正文中的各部分，以及对话框 |
| [`src/client/PresetList.tsx`](src/client/PresetList.tsx) / [`PresetEditor.tsx`](src/client/PresetEditor.tsx) | 可拖动排序的列表，以及单个预设的页面 |
| [`src/client/RuleRow.tsx`](src/client/RuleRow.tsx) / [`RuleFields.tsx`](src/client/RuleFields.tsx) | 规则的单行摘要与控件、字段及可筛选的小节选择器 |
| [`src/client/PromptPreview.tsx`](src/client/PromptPreview.tsx) | 警告、小节列表与最终提示词 |
| [`src/client/locales.ts`](src/client/locales.ts) | 本界面文案的唯一归属地 |
| — | 不发布运行时 invariant（不变式）伴生包：本包只拥有呈现与暂存，它渲染的每个事实都来自 Host。 |

### 为什么预览是一次 Host 调用

浏览器端的规则引擎会成为 `applyRules` 的第二份实现，两者终将漂移。因此草稿是以文档而非已存储 id 的形式发送的，于是未保存的编辑正是人所看到的内容，而 Host 用与真实步骤相同的变换作答。编辑有防抖，单调递增的代次会丢弃迟到的回复，计时器在拆卸时清除。

### 为什么规则文本按字面渲染

小节与提示词文本进入 `<pre>`，绝不进入 `MarkdownText`。提示词中带有 `{{…}}` 组、围栏与标题，Markdown 渲染器会去解释它们；而本面板的意义就是展示模型确切收到了什么。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [prompt-presets 包](../../preset/prompt-presets/README.zh.md)——本页所呈现的 Host store、规则语义与失败策略。
- [提示词预设子系统](../../../docs/subsystems/prompt-presets.zh.md)——两半所传递的 wire 载荷。
- [ui-agent-preset 包](../ui-agent-preset/README.zh.md)——本界面所并列的模式界面，以及那一种为何锁定而本种不锁定。
- [Web Client 架构](../../../docs/subsystems/web-client.zh.md)——本处每个界面都遵循的插槽、props 与 store 约束。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过任务所运行的提示词预设；它所选择的预设拥有每一项面向模型的效果。

#### KV Cache 影响

没有直接影响。在此处做出的切换会通过 Host 写入，而 Host 自己的约定记载：选择变更会重写已提交的 `system/message` 并开启一个新的请求序列。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **预览需要一个打开的任务**——它针对某个任务自己的作用域组装，因此主视图没有任务时页面会直说，而不是去猜。
- **勾选模型只匹配一种模型 ID 写法**——存储的模式是目录 ID，例如 `claude-sonnet-5-5`；把它写成 `anthropic/claude-sonnet-5.5` 的网关不会被匹配。勾选版本或系列则读取目录查找结果，两种写法都能覆盖。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
