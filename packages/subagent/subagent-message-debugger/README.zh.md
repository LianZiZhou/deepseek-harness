---
description: "子代理信息调试的 Host 部分：选择拦截哪些代理间信息的设置，以及在浏览器发送、编辑或中断之前拦住每条信息的拦截点。"
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-message-debugger

[English](README.md) | 中文

## 概述

子代理信息调试会在主代理与子代理之间的信息送达之前将其拦住，让你查看、编辑，并选择发送或中断每条信息。本包是 Host 部分：它的设置决定在哪些会话中生效、拦截哪些信息，它的 `subagent/before-message` 监听器会拦住每条选中的信息，直到 [ui-subagent-debugger](../../client/ui-subagent-debugger/README.zh.md) 的浏览器窗口作出回应。它也可以把其余信息以只读方式显示在窗口中，而不延迟送达。默认设置下不拦截也不显示任何信息。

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

Web 应用 bundle 以 `subagent-message-debugger` 条目挂载本包。插件页卡片上的设置以条目 Config 保存，决定在哪里生效、拦截什么和显示什么。在范围内的会话中，信息的类型和方向都被选中时才会被拦截：

| 字段 | 默认值 | 作用 |
|---|---|---|
| `initialTasks` | `false` | 拦截新子代理的首条任务 |
| `agentMessages` | `false` | 拦截代理之间通过 `send_message` 互发的信息 |
| `settlements` | `false` | 拦截子代理结束时创建者收到的完成通知 |
| `mainToSub` | `true` | 拦截从创建者（主）发往子代理（子）的信息 |
| `subToMain` | `true` | 拦截从子代理（子）发往创建者（主）的信息 |
| `showUnheld` | `false` | 把所有未被拦截的信息以只读条目显示在窗口中 |
| `scope` | `all` | `all` 覆盖全部会话；`selected` 只覆盖由后面三个字段选定的位置 |
| `scopeGroupIds` | `[]` | `selected` 覆盖的工作区分组，包含组内全部工作区和会话 |
| `scopeWorkspaceIds` | `[]` | `selected` 覆盖的工作区 |
| `scopeOutsideWorkspaces` | `false` | `selected` 是否覆盖工作区之外的会话 |
| `newSessionsSince` | `0` | 只覆盖首个轮次在此 Unix 毫秒时间或之后开始的会话；`0` 也覆盖更早的会话 |

范围由子代理树的主会话决定。会话符合任一选定位置即被 `selected` 覆盖；什么都没选时不覆盖任何会话。`newSessionsSince` 与 `scope` 叠加生效。范围之外的信息不会延迟送达，`showUnheld` 也不会显示它们。把会话或工作区移到其他分组后，从下一条信息起生效；已被拦截的信息继续等待。

只读条目会立即原样送达；窗口不能编辑或中断它。

被拦截的信息会等待浏览器回应。「发送」送达原始信息或编辑后的文本；编辑后的文本替换全部文本块，图片等其他块原样跟在其后。「中断发送」会停止这条信息：

- 中断首条任务会让子代理启动失败并返回 `MESSAGE_INTERRUPTED`，委派的工具调用因此报错，也不会创建子 Session。
- 中断 `send_message` 会让该工具调用以 `MESSAGE_INTERRUPTED` 失败。
- 中断的响应不会送达；创建者不会收到子代理已结束的通知。

发送方不再等待时（例如它的工具调用被取消或超时），或接收方所在的树关闭时，拦截会在没有回应的情况下结束；这条信息随后按发送方自身的取消处理。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`apply` 以不自动保存的方式配置设置文档，并监听 [`ctx.subagents`](../subagent/README.zh.md) 的 `subagent/before-message` waterfall。对于选中的信息，`coversSession` 会检查树根的会话：从 `ctx.workspaceRegistry` 读取所属工作区，从可选的 `ctx.workspaceGroups` 读取所属分组，并读取首个 `turn/start` 事件的时间。以首个轮次而不是会话创建时间为准，是因为新对话可能复用已有的空白会话。分叉会话以自己的首个轮次为准；回退产生的会话延续来源会话，因此以继承的首个轮次为准。信息在范围内时，监听器派发以树根 Agent 为作用域的 `subagent-debugger/intercept` waterfall，携带 Host 生成的 ID、两端信息、信息所涉及的子代理（标题、Session ID、后端、创建者、层级，完成通知还带结束原因）、以空行连接的文本块，以及其他块的数量。`showUnheld` 显示的信息以 `readOnly: true` 走同一个 waterfall；监听器不等待它，立即调用 `next()`，转发失败只记录 debug 日志。[api-remotes](../../api/remotes/README.zh.md) 将该 waterfall 转发给已连接的浏览器，第一个回应决定结果。决定经由网络传入，因此 `parseDecision` 会校验它；无效的决定会让拦截点失败，`ctx.subagents` 随后送达原始信息并记录警告。原样放行的回应调用 `next()`；编辑或中断则直接认领这条信息。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [subagent](../subagent/README.zh.md) — `subagent/before-message` 拦截点及其覆盖的信息。
- [ui-subagent-debugger](../../client/ui-subagent-debugger/README.zh.md) — 回应被拦截信息的浏览器窗口。
- [api-remotes](../../api/remotes/README.zh.md) — 转发的 Host 事件，包括 `subagent-debugger/intercept`。

-----

<a id="model-experience"></a>
## 模型体验

### 被拦截的信息

#### 模型看到什么

发送的信息按子代理运行时的方式到达接收方模型，窗口中的文本替换原有文本块，原有附件跟在其后。被中断的请求以错误码 `MESSAGE_INTERRUPTED` 的工具错误返回给发送方；被中断的初始任务意味着子代理不会启动。被中断的响应永远不会到达创建者。

#### Token 影响

编辑后的信息消耗新文本的 token 而不是原文的；被中断的信息只给发送方增加一条工具错误。

#### KV Cache 影响

除信息本身外没有影响：编辑后的信息是接收方历史末尾的新内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **分组依赖分组插件** — [ui-workspace-grouping](../../client/ui-workspace-grouping/README.zh.md) 关闭时，选中的分组不覆盖任何会话。
- **开始时间取自浏览器** — 页面把浏览器时钟写入 `newSessionsSince`，浏览器与 Host 的时钟不一致时，界限会相应偏移。
- **拦截需要等待浏览器** — 没有已连接的浏览器时，被拦截的信息会一直等待，直到有浏览器连接或发送方不再等待，因此无人值守运行前请关闭拦截。
- **策略在拦截之后才捕获** — 被拦截的首条任务会推迟子代理的创建，因此子代理在信息发送时才捕获父代理的沙箱与审批策略，而不是在委派时。
- **最终消息只拦截一次**——以 `end_turn: true` 汇报的子代理不再发送完成通知，因此要拦截它的结果，还需拦截 `send_message` 消息。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
