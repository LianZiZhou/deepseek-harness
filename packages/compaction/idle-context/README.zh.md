---
description: "闲置对话的提示词缓存刷新与自动压缩，供会把对话开着离开的用户，以及需要跟踪某个会话接下来安排的维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-idle-context

[English](README.md) | 中文

## 概述

`dsh-idle-context` 在用户离开对话期间工作。它可以在供应商的提示词缓存过期前不久重发上一个请求，使下一条消息仍能从缓存读取对话；也可以压缩已经闲置一段时间的对话。两项功能默认都关闭，由用户为所有模型、某个供应商或某个模型开启。本包还向客户端报告某个会话接下来的安排。压缩本身由 Agent 预设的后端执行，随附预设使用 [`dsh-compaction-basic`](../compaction-basic/README.zh.md)。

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

随附的 `dsh` base 以 `idle-context` 挂载该条目，两项功能都关闭。Web 与桌面应用在**设置 → 闲置上下文**中编辑它，那里还能预览一条规则的效果；每个供应商页面的**闲置时**区域也能编辑。两处都由 [`dsh-client-ui-compaction`](../../client/ui-compaction/README.zh.md) 提供。

### 配置

```yaml
- id: idle-context
  name: '@deepseek-ai/dsh-idle-context'
  config:
    rule:
      compact: true
    providers:
      anthropic:
        rule:
          refresh: true
          refreshFor: 2h
        models:
          claude-haiku-5-5:
            refresh: false
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `rule` | `{}` | 所有模型的规则 |
| `providers.<id>.rule` | 未设置 | 某个供应商所有模型的规则 |
| `providers.<id>.models.<model>` | 未设置 | 某个模型的规则 |
| `maxRefreshedSessions` | `3` | 只刷新最近用过的这么多个会话；`0` 表示不限 |
| `showStatus` | `true` | 向客户端报告接下来的安排，客户端把它显示在输入框下方 |
| `requestTimeoutMs` | `60000` | 一次刷新最多用时 |
| `retryDelayMs` | `20000` | 失败的刷新再次发送之前的等待时间 |
| `maxAttempts` | `3` | 连续失败多少次后停止刷新，直到下一次回复 |
| `checkIntervalMs` | `60000` | 两次查看时钟之间的最长间隔 |

前五个字段是 volatile 的：修改直接到达运行中的服务，无需重新挂载。生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-idle-context)列出了全部可接受的字段。

### 编写规则

规则的每个字段依次取自模型、所属供应商、所有模型的规则，都没有时取默认值。空的时长本身也是一种选择，表示自动。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `refresh` | `false` | 在缓存过期前重发上一个请求 |
| `cacheLifetime` | 自动 | 供应商保留缓存的时长，`1m` 到 `7d`。自动使用供应商设置所请求的时长 |
| `refreshLead` | 自动 | 在过期前多久发送刷新，`5s` 到 `1d`，且不超过缓存时长的一半。自动为 2 分钟，时长不超过 10 分钟的缓存为 1 分钟 |
| `refreshFor` | 自动 | 最后一次回复之后多长时间内发送刷新，`1m` 到 `7d`，或 `unlimited`。自动会在刷新的花费赶上重新写入缓存之前停止，最长 4 小时 |
| `refreshLimit` | `0` | 每次回复之后最多刷新几次；`0` 表示不限次数 |
| `refreshMinContext` | `20k` | 对话至少多大才刷新 |
| `afterMiss` | `stop` | 某次刷新发现供应商提前清掉了缓存之后，停止（`stop`）还是继续（`continue`）刷新 |
| `compact` | `false` | 闲置一段时间后压缩对话 |
| `compactAfter` | 自动 | 闲置多久后压缩，`1m` 到 `7d`。自动会在最后一次允许的刷新之后等到缓存快过期时，至少 20 分钟；没有刷新时最多等 6 小时，缓存时长未知时为 55 分钟 |
| `compactMinContext` | `100k` | 对话至少多大才压缩 |

时长写作数字加 `s`、`m`、`h` 或 `d`。大小是不小于 10k 的 token 数（如 `100k`）、上下文窗口的百分比（`5%` 到 `100%`），或表示所有对话的 `0`。供应商 id 与模型 id 都按完全一致匹配。服务拒绝其他值：被拒绝的修改不会改变已保存的设置；手工编辑的文件含有这样的值时，此条目不会激活，并有消息指明字段。

### 跟踪一个会话

`idleContext` 远程命名空间提供两个方法；它们的帧与字段定义在 [`src/types.ts`](src/types.ts) 中。

| 方法 | 结果 |
|---|---|
| `follow(sessionId)` | 一个流，先给出当前状态，再给出每次变化。会话正在工作、自 Host 启动后未被使用，或两项功能都未开启时，帧为 `none` |
| `refreshNow(sessionId)` | 立即刷新缓存，未开启刷新时也可用；返回 `refreshed`、`cache-lost`、`failed` 或 `unavailable` |

状态中的时间是 Host 的时间；每一帧都带有 Host 的时钟，客户端可以用自己的时钟倒计时。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

服务在内存中保留每个已回复的循环步骤的请求，并以 `maxTokens: 1` 和用途 `cache-refresh` 再次发送同一个对象。从会话日志重建的副本可能有一个字节不同而错过缓存。对于该用途，适配器不得改变提示词结束之前的任何内容；`dsh-llm-pi-ai` 还会为它关闭续写。从缓存读取的部分不到提示词一半的刷新视为缓存已丢失。回复会被丢弃，会话中不写入任何内容。

`planIdle` 位于可供客户端使用的入口 [`./plan`](src/plan.ts)，根据规则、模型的信息和最后一次回复以来的进展，决定下一步何时进行。服务与设置页的预览都使用它。一个不阻止进程退出的定时器等待所有会话中最早的一步，最多等 `checkIntervalMs`。如果某一步晚了两个间隔以上才被发现，说明电脑睡眠过：已过期的缓存不再刷新，压缩则最多再等 20 分钟，因为用户可能刚回来。

压缩通过 agent 作用域的 waterfall `idle-context/compact` 请求，因此由 Agent 预设的后端按用户的压缩偏好执行。没有监听它的后端保留默认结果 `null`。会话控制器在释放闲置的 Agent 之前询问 `pending(sessionId)`，还有计划中的步骤时保留该 Agent。

会话中有新的工作时，正在进行的刷新立即中止，下一次回复会重新开始计划。子智能体的对话不在范围内。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、服务、它的定时器及其远程方法 |
| [`src/plan.ts`](src/plan.ts) | 时长、规则的默认值与层级，以及闲置会话的计划 |
| [`src/settings.ts`](src/settings.ts) | 检查保存的值，并读取某个模型的规则 |
| [`src/sessions.ts`](src/sessions.ts) | 每个会话的已知信息，以及由此得出的状态 |
| [`src/feed.ts`](src/feed.ts) | 唤醒会话的跟踪者 |
| [`src/types.ts`](src/types.ts) | 与客户端共用的类型 |
| — | 不发布运行时不变量伴随件；规则就是 Loader 的配置，计划是最后一次请求的可丢弃视图。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩服务、它的结果与事件。
- [压缩后端](../compaction-basic/README.zh.md)——压缩如何进行。
- [设置页与倒计时](../../client/ui-compaction/README.zh.md)——这些规则的客户端部分。
- [pi-ai 适配器](../../llm/llm-pi-ai/README.zh.md)——每个供应商的缓存时长。

-----

<a id="model-experience"></a>
## 模型体验

### 闲置请求

#### 模型看到什么

两项功能都关闭时没有任何变化。刷新让模型再次看到与上一个完全相同的请求，并只要求一个 token（`maxTokens: 1`），没有人读取它。闲置压缩与其他压缩一样，用摘要取代较早的历史。

#### Token 影响

一次刷新按从缓存读取整个对话加一个输出 token 计费。一次闲置压缩花费一次摘要请求，并使之后的请求更小。

#### KV Cache 影响

刷新就是为了保住缓存：在从最后一次使用开始计时的供应商处，每次读取都会让缓存重新计时。压缩会结束对被取代历史的复用；默认在这段历史仍能从缓存读取时进行。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只在 Host 运行时有效**——会话在运行中的进程里得到第一次回复之后才在范围内。重启之后或电脑睡眠期间，不会刷新也不会压缩。
- **必须知道缓存时长**——没有公布缓存时长的端点需要填写 `cacheLifetime`，否则不会刷新它的对话。
- **使用 token 预算思考的模型无法刷新**——对于思考预算固定的旧款 Claude 模型，更短的输出上限会改变请求而错过缓存，因此它们开启思考时会跳过刷新。
- **费用没有计入统计**——刷新显示在会话的状态中，不计入它的 token 用量。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

无。

</details>
