---
description: "让 agent 在回答里编写可操作的小界面，或通过工具交给 subagent 编写。"
kind: "package-reference"
---

# @deepseek-ai/dsh-answer-ui

[English](README.md) | 中文

## 概述

`ctx.answerUi` 让回答包含一个可操作的小界面：控件、数值、表格、图表和示意图会随用户的修改重新计算。主模型在 `ui` 代码块中编写界面，或者用一段描述调用 `render_ui`，由 subagent 编写。默认由主模型为每个界面选择方式；设置可以强制使用其中一种。两种情况都由 [Client 插件](../client-ui-answer-ui/README.zh.md)运行并绘制程序。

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

[交互式回答 Bundle](../answer-ui-bundle/README.zh.md) 启用此行。`generator` 选择由谁编写界面：

- `auto`（默认）：由主模型选择。说明告诉它：小界面自己写；大界面、一次需要多个界面，或用户要求使用 subagent 时，交给 `render_ui`。
- `agent`：所有界面都由主模型写在回答里。不注册 `render_ui`。
- `subagent`：主模型对每个界面调用 `render_ui`。说明只写明何时调用，不含格式。

`local` 在早期版本中选择本地模型。它现在等同于 `auto`，插件会记录一条警告。

`render_ui` 调用会等待它的 subagent，自身没有时间限制；停止当前轮次会停止 subagent。该 subagent 出现在 subagent 列表中，计入 subagent 的深度和并发限制，并使用设置中的默认 subagent 模型；没有设置时使用父 agent 的模型。`subagentReasoningEffort` 用该模型提供的 id 设置思考强度；省略时使用模型提供的最低强度，对 DeepSeek 模型是 `off`，因为格式已经写全，而用户正在等待。Subagent 无法启动或没有完成时，调用失败并给出原因；`auto` 时还会告诉主模型自己编写界面。

`harnessAccess`（`false`）允许界面读取用户会话的标题、文件夹名和状态以及插件列表、打开会话和建议安装插件。Bundle 页面在开启前要求用户接受风险；直接在 profile 中设置此字段则没有这一步。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`system-prompt/assemble` 监听器记录 Session 的 persona 是否完整。这类预设会丢弃其他所有段落，因此它们的 Session 以必需的运行时上下文收到同一段文字。Subagent Session 两者都不会收到，因为读取其回答的是另一个模型。

`writeInterface()` 在父 agent 的预设中启动一个 `spawn` 提供方的子 agent，并移除它继承的所有工具：任务来自模型，所以子 agent 只能回复。程序是回复中的第一个代码块。调用运行时，`follow()` 从子 agent 的 `agent/assistant-stream` 帧中以流的方式提供程序。工具结果把程序存入展示元数据，所以重新加载的 Session 无需子 agent 即可绘制。卸载插件或更改设置会停止运行中调用的 subagent。

只有能调用 `render_ui` 的 Session 才会在说明中看到它，隐藏该工具的预设和没有 `ctx.subagents` 的 profile 除外。来自 subagent Session 的调用会失败，因为用户不会读到那个回答。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[Subagent](../../../docs/subsystems/subagent.zh.md) · [交互式回答](../../../docs/subsystems/interactive-answers.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

### 编写界面的说明

#### 模型看到什么

`generator` 为 `auto` 或 `agent` 时，顺序 9900（紧接在 `HARNESS_SOURCE` 之前）的一段文字说明何时适合使用界面、格式、可用组件和一个示例。文本是 [`src/prompt.ts`](src/prompt.ts) 中的 `ANSWER_UI_SECTION`。`auto` 时，后面接着 `GENERATOR_CHOICE`，说明何时改为调用 `render_ui`。`subagent` 时改用 `RENDER_UI_SECTION`，只说明何时调用该工具。Subagent Session 中没有这些文字。

#### Token 影响

每个请求在 `agent` 时约 5,200 个字符，`auto` 时约 5,900 个，`subagent` 时约 1,000 个，固定不变。

#### KV Cache 影响

前缀稳定；更改 `generator` 或 `harnessAccess` 会改变一次前缀。

### 使用会话和插件

#### 模型看到什么

`harnessAccess: true` 时，[`src/prompt.ts`](src/prompt.ts) 中的 `HARNESS_ACCESS` 接在上述说明之后，列出 `useSessions()`、`usePlugins()`、`openSession()` 和 `PluginCard`。主模型始终收不到列表内容。编写界面的 subagent 收到同一段文字，`render_ui` 的描述增加一句话。

#### Token 影响

每个请求约 1,050 个字符，固定不变。

#### KV Cache 影响

前缀稳定；更改此设置会改变一次前缀。

### `render_ui` 工具

#### 模型看到什么

`generator` 为 `auto` 或 `subagent` 时，工具 `render_ui` 接收 `title`、`brief` 和可选的 `data`。结果是一行文字，写明标题以及用户能看到的控件和数值的标签。结果不包含程序文本。

#### Token 影响

工具定义固定。一次调用只消耗描述和一行结果，而不是整个程序。

#### KV Cache 影响

只追加；结果是记录在日志中的工具结果。

### 编写界面的 subagent 的任务

#### 模型看到什么

该 subagent 没有工具。它的第一条消息是 [`src/prompt.ts`](src/prompt.ts) 中的 `WRITER_INSTRUCTIONS`，包含格式、组件和一个示例，随后是调用的标题、描述和数据。

#### Token 影响

每个 subagent 固定约 3,900 个字符，随后是请求。这些内容不进入主对话。

#### KV Cache 影响

说明位于请求之前，所以各次调用共享前缀。它们与主对话没有共同前缀，因为工具列表不同。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 模型写的程序可能有错。2026-12-23，DeepSeek-V4-Pro 和 DeepSeek-V4.1-Flash 在 `auto` 下各回答了一遍 25 个适合用界面的问题。V4-Pro 写出 25 个界面，V4.1-Flash 写出 18 个；另外七个问题它先调用了其他工具。所有界面都能运行，其中 V4-Pro 的四个在输入极端值或选择某个选项后显示 `NaN`、`Infinity` 或错误。对十个不需要界面的问题，两个模型都没有写界面。
- 2026-12-24，在加入示意图和一个回答中的多个块之后，GPT-6.3 Astra 在 `agent` 和低思考强度下回答了 12 个问题。它为十个适合用界面的问题写了界面，其中两个回答分别有两个和三个块；另外两个问题没有写界面。所有界面都能运行。没有用这份文本重新测量 DeepSeek 模型。
- 在 2026-12-23 的测量中，不思考的 subagent 写出 51 个界面，每个用时 4 到 22 秒，中位数为 8 秒。所有界面都能运行，其中四个在极端值下显示 `NaN` 或 `Infinity`。使用 `high` 思考强度时，V4.1-Flash 编写六个类似的界面各需 33 到 114 秒。
- 对于较大的工具，V4.1-Flash 有时会先加载关于页面的技能，并提议创建页面，而不是给出界面。
- 只有用户发送后，模型才能看到控件的值。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/answer-ui.spec.ts` 覆盖提示文本、Session 过滤，以及由脚本化模型驱动真实 subagent 的工具。`tests/answer-ui.e2e.ts` 用每种 `generator` 启动随附的 headless 组合。

</details>
