---
description: "dsh web 客户端的上下文编辑器：模型上下文的上下文视图、对话编辑及其插件页条目；编辑、插入、移动与删除先在本地暂存，再以一次请求重写 Session 日志。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-editor

[English](README.md) | 中文

## 概述

上下文编辑器展示 agent 循环发送的模型上下文，并允许你修改它。打开 Session 的「上下文编辑器」标签页可查看推导出的历史；在 Session 顶栏菜单中选择「编辑对话」，可在对话视图中编辑同样的消息。两个视图中都可以编辑消息内容，插入系统、用户、助手、工具调用或工具结果消息，移动或删除单条消息或一组选中消息，并把暂存的更改作为一次 Session 日志重写应用。同一 Session 的两个视图共享暂存的更改。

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

### 上下文视图

「上下文编辑器」标签页以 `trajectory-context-editor` 为 ID 注册到 `conversation.view`，即它在 Trajectory 插件中的 ID，因此记住的视图选择仍会打开它。它读取 `session.context`，按请求顺序列出推导出的模型历史，每条消息显示角色、产生它的事件 seq 与时间以及内容；被投影的消息会带标记，作者来源与所读取 Session 不同的消息带有来源标签。较长的消息折叠为开头几行，可通过「展开全部」查看其余部分。可折叠区域展示最新记录的请求头，以及下一步组装的系统提示与工具；系统提示将在下一步变化时显示标记。Session 事件窗口变化后视图会稍后重新读取上下文。当前 Peer 可以 fork 时，每条消息都提供「从此处分叉」；Host 会移动该截点，使子会话不继承未回答的工具调用。

工具栏只调整显示的行，不改变 Session 或暂存的更改。顺序按钮按模型顺序或完全相反的顺序显示消息。「筛选」可任意组合消息类型（系统、上下文、用户、助手、工具）与来源（主 agent、子 agent）；某一维度为空时显示全部取值。每条消息的箭头可将其折叠为一行预览；「折叠」可折叠或展开全部消息、某一类型的全部消息，或仅折叠思考块。每个人工提示或暂存的用户插入开始一个轮次，人工提示的「折叠轮次」会隐藏该轮次的其余消息。助手消息头为每个已回答的工具调用链接到其结果，工具消息则链接回其调用；点击链接会展开、取消筛选、滚动到并短暂高亮所链接的消息。应用重写会重新编号后续事件，因此会清除消息与轮次折叠。

### 编辑

具有 `session/rewrite` 访问权限时，上下文视图工具栏中的「编辑模式」，或对话视图 Session 顶栏菜单中的「编辑对话」，会为该 Session 开启编辑。[插件页](#settings)可以隐藏顶栏条目。更改先在本地暂存，确认后才应用：

- 「编辑」为每个内容块打开一个文本框：文本、思考与工具调用参数。图片等其他内容块保持不变。同一消息的内容块可以重排。
- 「在此后插入」（加号按钮）打开表单，可插入「系统消息」、「用户消息」、带可选思考的「助手消息」、「工具调用及结果」（插入一条包含一次调用的助手消息及其结果），或回应所选调用的「工具结果」；没有结果的调用排在前面。插入的系统消息只含文本，不新增系统提示分段。插入的助手消息开始一个新的模型步骤。暂存的插入显示在其锚点消息之后，并可移除。
- 「上移」与「下移」把消息移过最近的可移动消息。助手消息或工具结果只能留在其步骤的助手与工具消息之间；用户、上下文或系统消息可以跨轮次移动。承载系统提示的第一条系统消息不能移动或删除。上下文视图会就地预览移动；对话行显示「已移动」标签。
- 「删除」移除一条消息。当该消息带有已记录结果的工具调用时，按钮提供「同时删除 N 条工具结果」或「仅删除消息，保留工具结果」。在对话视图中，删除工具行会从助手消息中移除该调用，其结果同样可选择是否删除；助手消息不再有其他内容时整条删除。设置「删除工具调用时」可以不经询问直接删除结果。
- 「选择消息」复选框用于建立选择。随后上下文视图工具栏与对话编辑栏显示所选数量以及「上移」「下移」「删除所选消息」和「取消选择」，其他每条可移动消息提供「将所选移到此前」与「将所选移到此后」；所选消息保持原有顺序。
- 「撤销更改」丢弃一行的暂存更改；「放弃更改」丢弃全部更改。

存在暂存更改、选择或打开的编辑器时，视图停止重新读取上下文，因为它们以已加载快照的 seq 为地址。「应用」要求明确确认，中断正在运行的轮次，并发送一次 `session.rewrite` 请求，其 `expectedCursor` 与 `throughSeq` 取已加载的游标。上下文视图中的「从此处重新开始」还会丢弃该消息之后的全部事件，并从此处恢复 agent 循环。Host 原地覆写 Session 日志并保留备份；过期游标或无效结果会被拒绝，暂存的更改保留并显示错误。[重写决策](../../../.agents/notes/implemented/architecture/2026-10-17-in-place-session-rewrite.zh.md)记录存储行为，[session 重写](../../core/session/README.zh.md)记录编辑规则。

在对话视图中，固定在输入框上方的编辑栏显示暂存更改数、选择操作、「放弃」「应用」与「退出编辑」。每个呈现模型历史消息的对话行（用户、插话、注入上下文、助手与工具行）都会增加操作栏；通知、指令与轮次装饰保持只读。

<a id="settings"></a>
### 设置

插件页「官方」分组中的「上下文编辑器」卡片在 `ui-context-editor` 命名空间中保存两项偏好，修改后立即写入：

- 「在对话中编辑」（`chatEditing`，默认开启）在 Session 顶栏菜单中提供「编辑对话」。
- 「删除工具调用时」（`toolResults`）：「询问」（`ask`，默认）提供两种选择；「一并删除」（`always`）随调用一并删除结果。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

Host 半部声明 `ui-context-editor` Config，两项偏好都是 `Volatile` 字段，并以不自动保存的方式配置设置文档，使浏览器半部通过 `ctx.configForms` 读取它们。浏览器半部在 `apply` 中创建一个 `createContextEditorStore()` 句柄，并传给三个 Session 级注册：`conversation.view` 条目（`ContextView`）、`conversation.chat.overlay` 条目（`ChatOverlay`，即编辑栏）以及 `conversation.chat.node.frame` 层（`ChatFrame`），因此渲染器为每个 Session 挂载一个由三者共同读取的 store。store 保存编辑模式、已加载快照、暂存草稿、选择、打开的块编辑器与插入表单、应用确认以及进行中标记。

`model.ts` 是纯函数模块：它把 `session.context` 消息解析为内容块，按发出与回应的消息索引工具调用，并按替换、插入、移动、删除的顺序把草稿转为 `session.rewrite` 编辑，使插在已删除消息之后的插入仍能找到锚点。移动按暂存顺序保存，并按 Host 应用 `move` 编辑的方式重放，使一组选择能作为链移动。视图通过 `useContextLoader` 读取上下文：store 未冻结时，在注入的 Session 事件窗口 `revision` 变化 500ms 后重新读取；通过 `applyDraft` 应用。`chatEditTarget` 把对话行解析为其呈现的消息：用户、插话与上下文行解析为其 `seq`，助手步骤解析为最终消息，工具行解析为调用所属消息与结果消息。Session 顶栏条目会递增该 Session 的请求计数；已挂载的编辑栏在计数变化时开启编辑模式。上下文视图工具栏与角色标签样式复制自 Trajectory 视图，使两个视图外观一致。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [session](../../core/session/README.zh.md) — 重写编辑（包括插入）以及重写会重新编号的事件。
- [session-controller](../../api/session-controller/README.zh.md) — `session.context` 与 `session.rewrite` Remote 方法。
- [ui-chat](../ui-chat/README.zh.md#row-frames-and-overlays) — 对话编辑注册的行框架与浮层插槽。
- [ui-trajectory](../ui-trajectory/README.zh.md) — 上下文视图旁的 Trajectory 视图。
- [ui-plugin-manager](../ui-plugin-manager/README.zh.md) — 插件页与 `plugins.item` 插槽。

-----

<a id="model-experience"></a>
## 模型体验

不直接影响：此包不注册模型界面。应用的重写会改变后续模型请求发送的已记录历史，这正是编辑的目的。

#### KV 缓存影响

应用的重写从第一条被编辑的消息起改变请求前缀，因此下一次请求从该处起无法命中提供方的前缀缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **对话行无法把暂存的移动或插入显示为行** — 对话行来自已记录的事件，因此在重写应用前，暂存的移动显示为标签，暂存的插入显示为锚点行下方的预览。
- **对话视图中工具行不可选择** — 工具行呈现的是助手消息的一部分及其结果，因此选择只覆盖整条消息；上下文视图可以选择工具消息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
