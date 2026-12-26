---
description: "子代理信息调试的浏览器窗口：一个独立的弹出窗口，按到达顺序列出代理间被拦截的信息，每条都可查看、用搜索替换编辑，并选择发送或中断，并提供插件页上的设置卡片。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-subagent-debugger

[English](README.md) | 中文

## 概述

子代理信息调试窗口展示由 [Host 部分](../../subagent/subagent-message-debugger/README.zh.md) 拦截的主代理与子代理之间的每条信息。它是独立于 dsh 主页面的弹出窗口。左侧按到达顺序列出信息；右侧展示选中的信息，你可以在那里编辑文本，并选择「发送」或「中断发送」。有信息被拦截且浏览器允许时，窗口会自动打开。插件页上的卡片决定在哪些会话中生效、拦截哪些信息。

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

### 设置

插件页上的「子代理信息调试」卡片在控件变化时立即写入 Host 条目的设置。「启用范围」选择在哪些会话中生效：「全部会话」，或「指定范围」。后者列出工作区分组及其工作区、其他工作区，以及「工作区之外的会话」。选中分组会覆盖组内全部工作区和会话。选中的分组或工作区不存在后，会以「已不可用」保留在列表中，直到你取消勾选。「仅新会话」进一步限制为开启之后开始的会话；关闭再开启会把起点改为当前时间。「拦截」逐一选择信息类型：「首条任务」（新子代理的第一条任务）、「Agent 消息」（代理之间的 `send_message`）和「完成通知」（子代理结束时创建者收到的通知）。「方向」选择「主 → 子」和「子 → 主」。在范围内的会话中，信息的类型和方向都开启时才会被拦截。三种类型默认关闭，因此在你开启其中之一之前不会拦截任何信息。「显示」下的「只读显示未拦截的信息」会把范围内会话的其余信息以只读条目列在窗口中；这类信息会立即送达，列出它既不会打开窗口，也不会改变选中项。「打开调试窗口」会打开窗口。

### 窗口

左侧每一行用图标和彩色标签显示信息类型：「首条任务」（播放图标）是子代理的第一条信息，「Agent 消息」（发送图标）是之后的 `send_message`，「完成通知」（对勾图标）是子代理结束时创建者收到的通知。行内还显示子代理的标题（创建时给出的简短任务标签；Host 不知道标签时显示名称）、发送方与接收方名称（`lead` 是主代理）、方向和状态。选中一行后右侧展示该信息：

- 顶部显示子代理标题和两端名称，并标注信息类型、方向、类型和状态。
- 「子代理信息」列出子代理的标题、名称、会话 ID（首条任务显示「尚未启动」）、创建者、相对主代理的层级、后端及是否在本地运行、完成通知上的结束原因，以及发送方与接收方的会话 ID。子代理未运行时（例如一条会重新启动已停止子代理的信息）不显示创建者、层级和后端。
- 编辑器中是信息文本。信息被拦截期间可以编辑；点击搜索按钮，或在编辑器中按 Ctrl+F（macOS 上为 Command+F），会打开搜索替换栏，可选区分大小写、正则表达式和整词匹配，并支持「全部替换」。还原按钮会恢复原始文本。图片等非文本块只显示数量，并原样发送。
- 「发送」送达原始或编辑后的文本。「中断发送」会停止这条信息：中断首条任务会让子代理启动失败，中断的请求会以错误形式返回给发送方，中断的响应不会到达创建者。

回应之后，该行保留结果（「已发送」「已编辑并发送」「已中断」，或在拦截未获回应就结束时显示「发送方已不再等待」），文本变为只读；只读条目显示「只读」；选择移到下一条被拦截的信息。「清除已处理」会移除已回应和只读的行；窗口最多保留其中最近的 200 条。关闭弹出窗口后被拦截的信息继续等待；主页面的启动按钮显示待处理数量并可重新打开窗口。在已开始的会话中，启动按钮是输入框上方的一行，提问或审批占用输入框位置时也会显示；在其他页面中，它是右下角的按钮。浏览器拦截自动弹窗时，启动按钮会提示点击打开。刷新或关闭主页面会关闭弹出窗口。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`apply` 创建一个 `createDebuggerStore()` 句柄，并用 `store.hold` 回应转发来的 `subagent-debugger/intercept` waterfall：它追加一条待处理条目、请求打开窗口，并返回由 `store.answer` 以决定结算的 promise。`readOnly: true` 的请求成为 `observed` 条目，并立即以放行决定结束。请求的 signal 中止时，条目变为 `cancelled`，拦截以 Host 会忽略的放行决定结束。弹窗控制器跟随 store 的 `open` 标志：它调用 `window.open('', 'dsh-popup:subagent-debugger')`，把主页面的样式表和根元素属性复制到空白弹窗并保持同步，`shell.overlay` 条目通过 React portal 把窗口渲染进弹窗，因此状态仍留在主页面。被拦截的 `window.open` 不返回窗口，控制器会记录下来供启动按钮使用。启动按钮有两种形式，共用一个标签：`ComposerLauncher` 是 `conversation.input.dock` 条目，通过 portal 把一行渲染进主对话的输入区；`shell.overlay` 条目的浮动按钮在前者报告已停靠时不显示。没有消息的新会话和嵌入右侧边栏的对话不停靠启动按钮。桌面端把针对 `about:blank` 的 `dsh-popup:` 请求作为应用窗口打开（[Desktop README](../../../apps/desktop/README.zh.md#application-overview)）。编辑器是带搜索面板的 CodeMirror。插件页卡片在 `subagent-message-debugger` 配置表单可用时注册到 `plugins.item`，并通过 `ctx.configForms` 写入字段；启用范围列表来自 `ctx.workspaces.list` 和 `ctx.uiWorkspace.grouping`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [subagent-message-debugger](../../subagent/subagent-message-debugger/README.zh.md) — Host 部分、它的设置，以及发送与中断的效果。
- [ui-plugin-manager](../ui-plugin-manager/README.zh.md) — 插件页与 `plugins.item` slot。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [Host 部分](../../subagent/subagent-message-debugger/README.zh.md#model-experience)：它把本窗口发送的文本送达接收方模型，或阻止被中断的信息。

#### KV Cache 影响

本包自身不发送模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **浏览器可能拦截自动弹窗** — 没有点击就打开的弹窗通常会被拦截，因此第一条被拦截的信息可能需要点击启动按钮；弹窗打开后，之后的信息都会出现在其中。
- **只能编辑文本** — 图片等非文本块原样发送。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
