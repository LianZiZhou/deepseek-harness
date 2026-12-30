---
description: "在 Web 分组内跨工作区委派已批准的任务，或单独开启向普通会话直接发送消息的功能。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-session-control

[English](README.md) | 中文

## 概述

Web profile 可在同组的另一个 Workspace 新建独立会话并委派任务。分组须先开启协作，每项新任务都要经用户批准。直接发送消息是另一项功能，默认关闭。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

要委派任务，请在 Workspace 分组中开启协作。除非还要在委派之外直接发消息，否则请保持 `tool-session-control` 禁用。[用户指南](../../../docs/user/session-control.zh.md)说明如何通过 profile patch 启用该行。

### 何时选择

两个项目需要协作，又不希望开放任意会话访问时，请选 `workspace-delegation`。只有当 Agent（包括 subagent）需要跨目录联系其他普通会话时，才选 `session-message`。同一 subagent 树的成员之间请用 [subagent 控制](../../subagent/tool-subagent-control/README.zh.md)提供的 `send_message`。

### 最小配置

```yaml
- id: tool-session-control
  disabled: false
```

示例开启的是直接发消息功能（默认 `mode: session-message`）。Web bundle 会另行加载 `workspace-delegation`，配置为 `mode: workspace-delegation`。两种模式均使用 `ctx.tools`、[会话控制器](../../api/session-controller/README.zh.md)和 [Workspace 注册表](../../workspace/workspace/README.zh.md)。没有符合条件的分组时，委派行不提供工具。

### 委派任务

调用 `workspace_delegate`，传入 `workspace_id`、`title`、`task` 和唯一的 `request_id`，也可指定 `agent_preset`。审批时会显示目标、实际预设和任务说明。批准后，主机会重新核对分组和目录，创建主会话，确认挂靠成功后才投递任务。无审批渠道、用户拒绝或审批期间取消，都不会创建会话。挂靠失败可能留下空会话，但不会投递。

`accepted` 只表示任务已入队。首轮结束时，状态变为 `completed` 或 `failed`。目标只回报一次状态，成功时附最终答复正文，不附推理或错误详情。同轮若有用户或第三个会话插话，则只回报状态。追问或报告进展时，调用 `workspace_message`，传入对方的 `session_id`、`message` 和新的 `request_id`。这些消息不会再次触发自动回报。移组、归档、删除或关闭协作都会阻止后续投递。

重试时请保持请求键和参数不变。主机预留目标会话后，重试只会重新校验权限并核对该会话的状态，不会再次审批、创建或投递。若目标没有回执，投递结果仍不确定，请先核实目标再发起新任务。若未收到最终回报，重试可以恢复状态，但不会补发答复正文。同键并发派发会被拒绝。

### 直接投递与失败

调用 `session_send_message({ session_id: "target-id", message: "Please review the result." })` 可获得 `{ "message_id": "accepted-message-id" }`。回执确认目标收件箱已将该消息作为 steer 输入接收，不表示接收方已经运行或回复。工具通过 `ctx.sessionController.resolveAgent()` 解析目标：复用在线 Agent，并发调用方共享同一次冷恢复，Session 控制器会像对待在 GUI 中打开的会话一样让恢复出的 Agent 保持驻留。

| 条件 | 结果 |
|---|---|
| 没有调用智能体 | `ToolContextUnavailableError`（`TOOL_CONTEXT_UNAVAILABLE`） |
| 消息只有空白字符 | `ToolArgsError`（`INVALID_ARGS`），在激活之前 |
| 目标是调用方自己的会话 | `SESSION_MESSAGE_SELF` |
| 目标在激活前或激活后已归档 | `SESSION_MESSAGE_ARCHIVED`；目标保持归档 |
| 目标归 subagent 路由所有 | `SESSION_MESSAGE_SUBAGENT_OWNED`；目标对本工具不可用 |
| 双方有委派关系，或主机无法核实双方关系 | `SESSION_MESSAGE_DELEGATION_REQUIRED`，请核实权限后使用 `workspace_message` |
| 其他 Session 控制器失败，包括未知会话或没有工作目录的会话 | 控制器的 `RemoteError` 错误码，例如 `session/not-found` 或 `session/writer-held` |

`SESSION_MESSAGE_*` 失败均为 `SessionMessageError` 实例，在目标收件箱接收消息之前抛出。接收前的取消会使调用失败并立即停止等待；已在进行的恢复会在 Session 控制器下继续，工具在取消后不会投递任何内容。接收后的取消可能返回 `ABORTED`，即使消息已经送达。取消不会撤回已接收的输入，也不能证明消息未送达。工具从不自动重试。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

工具从运行时的调用智能体获取发送者，因此模型无法选择发送者身份。它先检查 Workspace 注册表的归档列表，在与调用方取消信号竞争的同时等待 Session 控制器完成激活，随后再次检查取消状态和归档列表。它使用 `@deepseek-ai/dsh-subagent` 声明的 `agent-message` 来源构造消息，记录调用方的 `senderSessionId`，在正文前加上 `Session <caller session id> sent a message: ` 前缀，然后对目标调用 `steer()`。该前缀不同于 `send_message` 的 `Agent <name> sent a message: `：后者的名称只能在同一棵 subagent 树内解析。收件箱失败原样传播。[工具流水线](../../core/tools/README.zh.md)沿用普通取消行为。Host 展示器显示目标 id 和消息正文；[Web 工具卡片](../../client/ui-tool/README.zh.md)从已记录的结果中推导接收状态和消息 ID。

主机先将预留的会话 ID 记入发起方收件箱，等待存储写入完成后才创建会话。目标接收任务前，通知只说明投递尚未确认。`workspaceDelegations` 投影只发布已确认任务的分组、Workspace 和会话 ID，以及标题和状态。目录和重试校验使用不透明摘要值。`workspace_message` 入队时一并记录重试键和消息 ID。回放不会发送消息。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 模式选择与直接投递 |
| [`src/delegation.ts`](src/delegation.ts) | 审批、授权、派发和回报 |
| [`src/projection.ts`](src/projection.ts) | 回执、轮次结算和会话摘要 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [向另一个 Session 发送消息](../../../docs/user/session-control.zh.md) — 在 Web profile 中启用本工具。
- [API Session Controller](../../api/session-controller/README.zh.md) — 会话激活、恢复与所有权。
- [subagent 控制](../../subagent/tool-subagent-control/README.zh.md) — subagent 树内的 `send_message`。
- [工具](../../core/tools/README.zh.md) — 调用、取消和结果记录。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 Schema 与结果

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-session-control)定义确切 schema。描述向模型发出指令："Use this tool only when the user explicitly asks you to send a message to another session." Schema 既不提供发送者身份，也不提供权限覆盖参数。成功调用返回一个 JSON 文本块 `{"message_id":"..."}`，确认消息已入队，不表示执行完成或对方已回复。目标取消或释放可能使消息未被处理。被拒绝的调用返回 `Error: <message>`；subagent 目标的消息为 `session "<id>" is not available to session_send_message`。

#### Token 影响

Schema 只在工具可见时占用提示词 Token。每次调用会追加参数和回执。两个分组工具只对符合条件的主会话可见。

#### KV Cache 影响

启用或禁用该行会改变工具 Schema 列表，并可能从第一个发生变化的 Schema token 起使缓存复用失效。调用和回执追加到常规历史中，不会改写之前的消息。

### 投递的消息

#### 模型看到什么

直接消息以 `Session <caller session id> sent a message: ` 开头，后接消息原文。委派任务、回执、进展消息和最终回报均标明发送会话。`workspace_delegate` 返回 `session_id` 和 `status`，`workspace_message` 返回 `message_id`。

#### Token 影响

接收方历史增加该前缀和消息正文。

#### KV Cache 影响

在接收方只追加；消息在其下一个输入边界加入，不会改写之前的消息。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 Web 组合** — 只有 dsh-web-app bundle 声明该行；`headless`、`sdk`、`sdk-minimal` 和 `acp` profile 不挂载 Session 控制器，也不提供 `session_send_message`。
- **subagent 目标不可用** — subagent 可以向普通 Session 发消息，但该 Session 无法通过本工具回复它。独立的 `send_message` 工具只能访问调用方自身 subagent 树内的成员。
- **直接消息循环** — `session_send_message` 不限制自动往来次数。只回报一次的规则仅适用于委派。
- **仅文本，不等待回复** — 消息只包含文本；工具不附加文件，也不等待接收方的轮次或回答。
- **恢复出的 Agent 保持驻留** — 为投递消息而冷恢复的目标会在 Session 控制器下保持加载，与在 GUI 中打开的会话相同。
- **存储与重试** — 委派需要会话存储支持写入检查点。派发中断时，可能只预留了 ID 而没有创建会话，也可能留下未收到任务的空会话。消息去重依赖接收方的原始收件箱日志。`session_send_message` 没有重试键。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
