---
description: "让代理在回答里编写可操作的小界面，或通过工具交给本地模型编写。"
kind: "package-reference"
---

# @deepseek-ai/dsh-answer-ui

[English](README.md) | 中文

## 概述

`ctx.answerUi` 让回答包含一个可操作的小界面：控件、数值、表格和图表会随用户的修改重新计算。`generator: agent` 时，一段提示告诉主模型如何在 `ui` 代码块中编写界面。`generator: local` 时，主模型用一段描述调用 `render_ui`，由本机上的模型编写程序。两种情况都由 [Client 插件](../client-ui-answer-ui/README.zh.md)运行并绘制程序。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

[交互式回答 Bundle](../answer-ui-bundle/README.zh.md) 启用此行，并把 `storageDir` 设在 DSH home 下。`generator`（`agent`）选择由谁编写界面。

其余设置用于 `generator: local`。`localModel` 是 Hugging Face 的 `repository:quantization` 或 GGUF 绝对路径；留空时选择适合本机内存的 Inkling-2-Mini 量化版本。`localServer`（`llama-server`）是 llama.cpp 的服务程序。`localEndpoint` 是已在运行的 OpenAI 兼容服务的基础 URL，例如 Ollama；设置后此包不再启动服务。`idleMinutes`（10）是没有请求多久后停止服务。`contextTokens`（16384）、`maxOutputTokens`（4096）、`startTimeoutMs`（180000）和 `generateTimeoutMs`（900000）限制服务和单次调用。

`harnessAccess`（`false`）允许界面读取用户会话的标题、文件夹名和状态以及插件列表、打开会话和建议安装插件。Bundle 页面在开启前要求用户接受风险；直接在 profile 中设置此字段则没有这一步。

`render_ui` 调用从不下载权重。首次使用某个模型前，先在 Bundle 页面点击**下载并准备**，或调用 `prepareLocal()`；在此之前工具会失败并指出这一步。`localStatus()` 报告所选模型、大小、检测到的内存，以及模型能放进 GPU、部分放进 GPU、在 CPU 上运行还是过大。`stopLocal()` 结束服务。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`system-prompt/assemble` 监听器记录 Session 的 persona 是否完整。这类预设会丢弃其他所有段落，因此它们的 Session 以必需的运行时上下文收到同一段文字。子代理 Session 两者都不会收到，因为读取其回答的是另一个模型。

`LocalModel` 通过 `ctx.subprocess` 在空闲的回环端口上启动 `llama-server`，使用随机 API key，并通过环境变量传递。`storageDir` 中的 `prepared.json` 记录成功启动过的模型；之后的启动带 `--offline`。工具结果把程序存入展示元数据，所以重新加载的 Session 无需服务即可绘制。`follow()` 以流的方式提供运行中调用的文本。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[llama.cpp 服务](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) · [Inkling-2-Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini)

-----

<a id="model-experience"></a>
## 模型体验

### 编写界面的说明

#### 模型看到什么

`generator: agent` 时，顺序 9900（紧接在 `HARNESS_SOURCE` 之前）的一段文字说明何时适合使用界面、格式、可用组件和一个示例。文本是 [`src/prompt.ts`](src/prompt.ts) 中的 `ANSWER_UI_SECTION`。子代理 Session 中没有这段文字。

#### Token 影响

每个请求约 4,000 个字符，固定不变。

#### KV Cache 影响

前缀稳定；更改 `generator` 或 `harnessAccess` 会改变一次前缀。

### 使用会话和插件

#### 模型看到什么

`harnessAccess: true` 时，[`src/prompt.ts`](src/prompt.ts) 中的 `HARNESS_ACCESS` 接在上述说明之后，列出 `useSessions()`、`usePlugins()`、`openSession()` 和 `PluginCard`。主模型始终收不到列表内容。本地模型收到同一段文字，`render_ui` 的描述增加一句话。

#### Token 影响

每个请求约 1,050 个字符，固定不变。

#### KV Cache 影响

前缀稳定；更改此设置会改变一次前缀。

### `render_ui` 工具

#### 模型看到什么

`generator: local` 时，工具 `render_ui` 接收 `title`、`brief` 和可选的 `data`。结果是一行文字，写明标题以及用户能看到的控件和数值的标签。结果不包含程序文本。

#### Token 影响

工具定义固定。一次调用只消耗描述和一行结果，而不是整个程序。

#### KV Cache 影响

只追加；结果是记录在日志中的工具结果。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 模型写的程序可能有错。2026-12-22，DeepSeek-V4-Pro 和 DeepSeek-V4.1-Flash 各回答了一遍 25 个适合用界面的问题。V4-Pro 写出 25 个界面，其中一个在利率为 0% 时显示 `NaN`。V4.1-Flash 写出 18 个，运行均无错误；另外七个问题它先调用了其他工具。对十个不需要界面的问题，两个模型都没有写界面。
- 在 CPU 上运行的模型编写一个界面需要几分钟。四个服务器核心每秒约生成三个 token。
- GPU 内存检测覆盖通过 `nvidia-smi` 读取的 NVIDIA 显卡和 Apple 芯片。其他 GPU 显示为未找到，但 llama.cpp 仍可能使用它们。
- 只有用户发送后，模型才能看到控件的值。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/answer-ui.spec.ts` 覆盖提示文本、Session 过滤和配合脚本化服务的工具。`tests/local-model.spec.ts` 启动一个替身服务进程。`tests/answer-ui.e2e.ts` 启动随附的 headless 组合。

</details>
