---
description: "为 pi-ai 的 OpenAI Responses 路由提供实验性原生音频输入，面向向支持音频的模型发送音频文件的用户和维护请求载荷扩展点的开发者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-llm-audio-input

[English](README.md) | 中文

## 概述

`dsh-llm-audio-input` 把音频文件附件发送给 [pi-ai](../../llm/llm-pi-ai/README.zh.md) 路由上使用 OpenAI Responses API 且支持音频的模型。每个文件附件原本都以句柄文本到达模型，句柄文本写明其只读路径。对于已配置的路由和已配置的文件扩展名，本插件还会在该句柄文本之后紧接着放入一个包含文件字节的 `input_audio` 部分。音频来自 Session 日志引用的持久附件，因此 Session 日志记录了每项模型可见输入。本插件为实验性：安装包附带它但默认关闭，插件页中显示为「音频输入」。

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

在插件页中打开 **音频输入**。使用默认配置时，每条使用 `openai-responses`、`azure-openai-responses` 或 `openai-codex-responses` 的 pi-ai 路由都会收到音频，其他路由只收到句柄文本。要只对部分路由发送音频，在 `routes` 中列出它们：

```yaml
- id: llm-audio-input
  name: '@deepseek-ai/dsh-llm-audio-input'
  config:
    routes: [openai]
```

在输入框中拖入、选择或粘贴文件来附加音频；桌面端把 MIME 类型以 `audio/` 开头的文件作为附件上传，而不是引用其路径。指向音频文件的 `@路径` 引用只是文本，模型不会因此收到音频。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `routes` | `[]` | 其请求会收到 `input_audio` 部分的 pi-ai provider 路由 id。留空时选择所有 pi-ai API 为 Responses API 的路由。 |
| `formats` | `{ wav: audio/wav, mp3: audio/mpeg }` | 小写、不带点的文件扩展名到 data URL MIME 类型的映射。只有匹配的用户文件附件会作为音频发送。 |
| `maxAudioBytes` | `20971520` | 作为音频发送的附件的最大字节数。 |

生成的[配置目录](../../../docs/config-catalog.zh.md)列出所有可接受的字段。

### 失败

以下失败会以可见错误结束模型请求，且不向提供方发送任何内容：

- 大于 `maxAudioBytes` 的音频附件以 `UNSUPPORTED_CONTENT` 失败。
- 没有可读存储副本的音频附件以 `UNSUPPORTED_CONTENT` 失败。存储副本大小与 Session 日志不一致时同样失败。
- `routes` 中列出的路由的 pi-ai API 不是 Responses API 时，携带音频的请求以 `REQUEST_EXTENSION` 失败。该路由上不含音频的请求不受影响。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 请求流程

`dsh-llm` 服务在适配器收到请求前把每个文件块投影为句柄文本，因此没有适配器会看到文件块。本插件通过两个监听器工作：

1. `llm/stream` 监听器读取投影前的请求。对每个不同的音频附件，它在流结束前持有该附件的精确句柄文本及其存储副本，但不读取文件。
2. [`llm-pi-ai/request-payload`](../../llm/llm-pi-ai/README.zh.md#request-payload) 监听器在 pi-ai 构建请求体、确定路由的线协议 API 之后运行。对于 Responses API，它在文本等于某个已持有句柄文本的每个 user `input_text` 部分之后插入一个 `input_audio` 部分，每次尝试中每个存储副本只读取一次。

句柄文本写明文件名、字节数、摘要前缀和读取路径，因此文本相同即为同一个存储文件。并发的流因此可以安全共享已持有的条目；每个条目按引用计数，在最后一个流结束时释放。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema、音频附件选择、已持有的句柄文本以及两个监听器 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [pi-ai 适配器](../../llm/llm-pi-ai/README.zh.md)——路由、线协议 API 与请求载荷 waterfall。
- [LLM 服务](../../llm/llm/README.zh.md)——适配器分派前的文件与图片投影。
- [附件服务](../../attachment/attachment/README.zh.md)——持久文件引用及其存储副本。

-----

<a id="model-experience"></a>
## 模型体验

### 音频附件

#### 模型看到什么

在已配置的路由上，带音频文件的用户消息携带常规的文件句柄文本，其后是包含文件字节的 `input_audio` 部分。其他路由和其他文件类型只看到句柄文本。

#### Token 影响

提供方按其自身的音频 token 规则对音频输入计费。由于附件留在请求历史中，同一对话之后的每次请求都会重新发送该音频。

#### KV Cache 影响

音频部分是已记录文件块的确定性函数，并在之后每次请求中位于相同位置，因此不会破坏前缀复用。加入或移除本插件或某条路由，会从第一个音频附件起改变请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 Responses API**——Chat Completions、Anthropic 与 Google 线协议 API 在此没有音频映射。
- **工具结果中没有音频**——只有用户文件附件会作为音频发送；Responses API 也接受工具输出中的音频。
- **按扩展名识别**——本插件不检查文件内容；命名错误的文件会以所配置的 MIME 类型发送。
- **不支持按文件 id 上传**——音频始终以 data URL 内联发送，因此长历史会在每次请求中重新发送字节。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
