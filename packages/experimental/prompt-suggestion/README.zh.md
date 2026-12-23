---
description: "在轮次完成后预测用户的下一条提示词，供组合建议界面的维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-prompt-suggestion

[English](README.md) | 中文

## 概述

`dsh-prompt-suggestion` 在轮次完成后立即让模型给出一条用户接下来可能发送的简短提示词。它复用提供方已缓存的对话前缀，过滤答案，并通过 `ctx.promptSuggestion` 发布。随附的 bundle 均不加载本包。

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

在 Agent 与 LLM 服务之后加载插件：

```yaml
- id: prompt-suggestion
  name: '@deepseek-ai/dsh-prompt-suggestion'
```

| 字段 | 默认值 | 作用 |
|---|---|---|
| `enabled` | `true` | 每个轮次完成后预测一条提示词 |
| `warmCacheWindowMs` | `300000` | 提供方缓存仍视为可用的最长空闲时间 |
| `maxUnusedStreak` | `3` | 连续多少条建议未被采用后暂停 |
| `backoffTurns` | `3` | 暂停期间跳过的已完成轮次数 |
| `maxTokens` | `48` | 预测的输出上限 |

监听 `prompt-suggestion/updated` 可获知每条新建议或清除动作。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

插件重复最后一次请求，并在末尾追加一条指令。模型开始调用工具时终止该请求；答案未通过过滤规则时丢弃。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、请求、缓存时间窗，以及建议被忽略后的暂停 |
| [`src/filter.ts`](src/filter.ts) | 拒绝不可用建议的规则 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [LLM 包](../../llm/llm/README.zh.md)——辅助调用声明的请求用途。
- [轮次摘要](../turn-summary/README.zh.md)——轮次结束后记录的状态。

-----

<a id="model-experience"></a>
## 模型体验

### 预测请求

#### 模型看到的内容

已记录的对话，以及一条要求预测下一条用户提示词的指令。答案不会进入对话。

#### Token 影响

每个已完成轮次多一次请求，输入大多命中缓存，输出最多 `maxTokens` 个 token。

#### KV Cache 影响

该请求在现有前缀之后延伸，因此对话的下一次请求仍能命中缓存。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **没有随附界面**——客户端需要自行渲染建议。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

本开发备注是维护者的工作背景，明确不具权威性；已交付的行为以上文各节和包代码为准。

- 过滤规则与作答的模型无关。

</details>
