---
description: "侧栏页面，列出所有 Session 中正在运行的智能体、子智能体、命令和终端。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-running

[English](README.md) | 中文

## 概述

侧栏入口“正在运行”显示整个应用中有多少内容正在运行，其页面列出所有 Session 中正在运行的智能体、子智能体、命令和终端。每一行都可以打开所在位置，也可以停止对应内容。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

随附的 Web 组合会挂载 `ui-running`。侧栏入口显示正在运行的项目数，最多显示 `99+`；没有内容运行时不显示数字。页面按智能体、子智能体、命令和终端分组，并省略空分组。

| 分组 | 列出条件 | 点击该行 | 停止 |
|---|---|---|---|
| 智能体 | Session 的智能体正在运行一个 turn | 打开该 Session | 取消该 turn |
| 子智能体 | 子智能体正在运行一个 turn | 打开子智能体的对话 | 中断子智能体 |
| 命令 | 后台命令尚未结束，或工具调用已等待它达到 `runningForegroundAfterMs` | 打开所属 Session | 终止命令 |
| 终端 | 用户或 Agent 终端的 shell 仍然存活，停在提示符时也算 | 打开 Session，并在右侧栏显示该终端 | 关闭终端，以及本窗口中显示它的标签页 |

每行写明该项目所属的 Session；已知开始时间时，还会显示已运行时长。标签用于标记正在等待用户回答的智能体、工具调用正在等待的命令，以及由 Agent 打开的终端。不属于任何 Session 的命令既不能点击打开，也没有停止按钮。

停止需要按两次，与 Session 面板一致：第一次按下后，按钮变为红色“停止”文字；指针或焦点离开，或经过四秒后恢复原状。请求被拒绝时显示“无法停止”。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

智能体和子智能体来自 Client 自身的状态：`uiSession.sessionStatus` 给出正在运行的 Session，Session 列表提供标题、父子关系和子智能体计时。命令和终端来自两个传输完整集合的 Host 流：[`job.watchRunning`](../../api/job-controller/README.zh.md) 和 [`terminal.watchRunning`](../../api/terminal-controller/README.zh.md)。两个端点都只对所有者开放，因此 `remoteAccess.whenAccess` 不会向 LiveShare 查看者提供入口、页面和流。

`followRunningItems` 合并四个来源，仅在某个项目变化时发布新列表，因为 turn 运行期间 Session 列表每秒会多次重新发布。每行各自计秒，因此页面本身不会每秒渲染。连接重连期间保留已显示的集合；流彻底失败时清空该集合。

终端服务是可选的：缺少它们时，页面仍列出其他分组。右侧栏只有在 Session 显示后才接受标签页，因此打开终端时会先记录请求，再由 Session 顶部一个不可见的条目完成。它会聚焦已显示该终端的标签页，或者打开新标签页，并在其内容挂载前完成绑定。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Job Controller](../../api/job-controller/README.zh.md) 负责正在运行的命令集合及其前台时长。
- [Terminal Controller](../../api/terminal-controller/README.zh.md) 负责终端及其关闭。
- [Session 状态](../ui-session-status/README.zh.md) 负责运行和等待状态。

<a id="model-experience"></a>
## 模型体验

### 查看并停止运行项

#### 模型看到什么

页面通过 `followRunningItems` 显示运行项，不添加工具、提示词或会话事件。停止操作由用户发起，效果与对话、会话面板和终端标签页中的停止操作相同。

#### Token 影响

显示运行项不会向请求添加 token。

#### KV Cache 影响

页面不组装请求，也不修改请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **外部子智能体** — 外部执行没有本地 Session 状态，因此页面不会列出。
- **智能体开始时间** — 对于不是子智能体的智能体，Client 不知道其 turn 何时开始，因此该行不显示已运行时长。
- **单个 Host** — 页面只列出所连接 Host 上的内容。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
