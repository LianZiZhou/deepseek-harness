---
description: "在每个轮次后记录结构化状态，供组合会话列表和通知的维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-turn-summary

[English](README.md) | 中文

## 概述

`dsh-turn-summary` 在每个轮次后记录 Session 所处的状态：进行中、已完成、需要操作、出错或已中止，并附上简短说明和最近的动作。状态由日志推导得出；已完成的轮次含义不明确时可以询问模型。随附的 bundle 均不加载本包。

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

在 Agent 与 Session 服务之后加载插件：

```yaml
- id: turn-summary
  name: '@deepseek-ai/dsh-turn-summary'
```

| 字段 | 默认值 | 作用 |
|---|---|---|
| `useLlmFallback` | `false` | 已完成的轮次含义不明确时询问模型 |
| `provider`、`model` | Session 路由 | 该模型调用使用的路由 |
| `maxTokens` | `180` | 该模型调用的输出上限 |

从 Session 投影 `turnSummary` 读取最新状态。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

每个 Session 为轮次计数。新轮次开始后才完成的摘要会被丢弃，因此旧状态不会覆盖新状态。插件将状态保存为 `plugin:turn-summary/entry` 记录。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、状态规则、可选的模型调用、记录与投影 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工具调用摘要](../tool-use-summary/README.zh.md)——轮次内各批工具调用的标签。
- [提示词建议](../prompt-suggestion/README.zh.md)——预测的下一条提示词。

-----

<a id="model-experience"></a>
## 模型体验

### 状态请求

#### 模型看到的内容

默认没有。启用 `useLlmFallback` 后，一次独立请求描述一个含义不明确的轮次并要求返回 JSON。状态不会进入对话。

#### Token 影响

默认没有。启用 `useLlmFallback` 后，每个含义不明确的轮次一次小型请求，输出最多 `maxTokens` 个 token。

#### KV Cache 影响

没有。该请求不共享对话前缀。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **没有随附界面**——客户端需要自行渲染状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

本开发备注是维护者的工作背景，明确不具权威性；已交付的行为以上文各节和包代码为准。

- 五种状态之外的答案会被忽略。

</details>
