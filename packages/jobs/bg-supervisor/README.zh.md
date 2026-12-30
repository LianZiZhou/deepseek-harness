---
description: "在后台运行 dsh Session 并通过命令行管理，供 CLI 用户与维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-bg-supervisor

[English](README.md) | 中文

## 概述

`dsh-bg-supervisor` 让 dsh Session 在终端关闭后继续运行。守护进程持有这些进程，`dsh` 命令可以列出、跟踪、连接、停止和删除它们。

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

`dsh` 命令会加载本包，无需额外组合。

| 命令 | 作用 |
|---|---|
| `dsh <profile> --bg "task"` | 在后台启动一个 Session |
| `dsh agents` | 列出后台 Session |
| `dsh logs <id> [--lines N] [--follow]` | 输出日志 |
| `dsh attach <id>` | 将终端连接到运行中的 Session |
| `dsh stop <id>`、`dsh kill <id>` | 请求 Session 结束，或立即结束它 |
| `dsh respawn <id>` | 重新启动已结束的 Session |
| `dsh rm <id>` | 删除 Session 及其工作树 |

工作树含有未提交的更改或未推送的提交时，`dsh rm` 拒绝删除。传入 `--force-remove-worktree` 或 `--discard-unpushed` 可以强制删除。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

第一条命令会启动守护进程。命令通过 `<DSH home>/bg-sessions` 中的本地套接字与其通信，该目录还保存每个 Session 的状态和输出。路径超出套接字长度限制时，套接字改放在临时目录中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/cli.ts`](src/cli.ts) | 命令及其输出 |
| [`src/client.ts`](src/client.ts) | 向守护进程发送请求与终端连接 |
| [`src/daemon.ts`](src/daemon.ts) | 子进程及其生命周期 |
| [`src/store.ts`](src/store.ts) | 状态与输出文件 |
| [`src/worktree-guard.ts`](src/worktree-guard.ts) | 删除工作树前的检查 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [作业包](../jobs/README.zh.md)——单个运行中 Session 内的后台作业。

-----

<a id="model-experience"></a>
## 模型体验

### 后台会话

#### 模型看到的内容

守护进程将 `DSH_BG_SESSION_ID` 写入子进程环境，不将其附加到模型请求。会话仍使用所选配置的提示词和工具。

#### Token 影响

在后台运行本身不会增加请求的 token 数。

#### KV Cache 影响

守护进程不改变会话的请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限一台机器**——守护进程只管理本地 DSH home 中的 Session。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

本开发备注是维护者的工作背景，明确不具权威性；已交付的行为以上文各节和包代码为准。

- Session 不能连接到自身；客户端会拒绝该请求。

</details>
