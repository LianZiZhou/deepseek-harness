---
description: "为每批已结束的工具调用记录一行摘要，供组合对话记录界面的维护者使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-use-summary

[English](README.md) | 中文

## 概述

`dsh-tool-use-summary` 为每批完成的工具调用写入一个简短标签，并保存在 Session 日志中。标签来自工具名称和结果，也可以选择由一次小型模型调用生成。下一个模型步骤不会等待它。随附的 bundle 均不加载本包。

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

在工具与 Session 服务之后加载插件：

```yaml
- id: tool-use-summary
  name: '@deepseek-ai/dsh-tool-use-summary'
```

| 字段 | 默认值 | 作用 |
|---|---|---|
| `useLlm` | `false` | 改由模型生成标签，而不是推导得出 |
| `provider`、`model` | Session 路由 | 该模型调用使用的路由 |
| `maxTokens` | `60` | 该模型调用的输出上限 |
| `maxSummaryChars` | `96` | 标签的最大长度 |

从 Session 投影 `toolUseSummaries` 读取标签。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

插件监听 `tools/post-batch` 并立即委托，标签就绪后追加一条 `plugin:tool-use-summary/batch` 记录。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、标签推导、可选的模型调用、记录与投影 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工具包](../../core/tools/README.zh.md)——触发摘要的批次事件。
- [轮次摘要](../turn-summary/README.zh.md)——轮次结束后记录的状态。

-----

<a id="model-experience"></a>
## 模型体验

### 摘要请求

#### 模型看到的内容

默认没有。启用 `useLlm` 后，一次独立请求包含该批次的调用与结果。标签不会进入对话。

#### Token 影响

默认没有。启用 `useLlm` 后，每批次一次小型请求，输出最多 `maxTokens` 个 token。

#### KV Cache 影响

没有。该请求不共享对话前缀。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- **没有随附界面**——客户端需要自行渲染标签。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

本开发备注是维护者的工作背景，明确不具权威性；已交付的行为以上文各节和包代码为准。

- 模型调用失败时改用推导的标签。

</details>
