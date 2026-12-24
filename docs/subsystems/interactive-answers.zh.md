# 交互式回答

[English](interactive-answers.md) | 中文

实验性的交互式回答让主模型在回答中放入一个可操作的小界面：控件、数值、表格、图表和示意图会随用户的修改重新计算。[服务](../../packages/experimental/answer-ui/README.zh.md)拥有面向模型的文本和编写界面的 subagent。[Client 插件](../../packages/experimental/client-ui-answer-ui/README.zh.md)运行并绘制程序。[可选 Bundle](../../packages/experimental/answer-ui-bundle/README.zh.md) 组合两者。

## 由谁编写程序

界面通过两种方式之一到达用户：

| 编写者 | 模型输入 | 程序存放位置 |
|---|---|---|
| 主模型 | 一个系统提示段落；对于 persona 完整的预设，则是必需的运行时上下文 | 助手消息中的 `ui` 代码块 |
| Subagent | `render_ui` 工具 | 工具结果的展示元数据 |

`generator` 设置默认为 `auto`：主模型收到两种输入，以及一段说明何时使用哪一种的文字。`agent` 时只有主模型编写，且不注册 `render_ui`。`subagent` 时，一段简短的说明告诉主模型何时调用 `render_ui`，主模型不会收到格式。

两种方式都把程序保存在父 Session 的日志中，所以重新加载的 Session 无需模型即可绘制界面。

## 程序

程序是一串 JavaScript 语句和 JSX 元素，外面没有页面、模块或组件。状态来自 `useState`；每个 `useState` 位于使用它的控件上方，所以未完成程序中已写完的部分就能使用。文本每次增长时，Client 都会编译已写完的语句，并保留先前控件的状态。

同一段文字中的 `ui` 围栏是同一个程序，所以说明文字可以放在界面的两个部分之间：后面的围栏使用前面围栏的名字和状态，其中一个的控件会改变全部。如果某个围栏用不同的内容声明了先前的名字，它的值只在自己内部有效。

除控件外，带 `onSelect` 的图表，以及 `Drawing` 中带 `onDrag` 或 `onClick` 的图形也会改变状态。

程序在 Web Worker 内的 QuickJS 中运行，无法访问网络、存储、页面或计时器。程序的输出是一棵由组件名和 JSON 属性组成的树；事件处理函数留在解释器中，通过 id 引用。页面检查每个属性，并用自己的组件绘制这棵树，这些组件不接受 URL、HTML 或样式。按钮处理函数中的 `send(text, data)` 把文字加入输入框，由用户决定是否发送。

程序有内存、运行时间和树大小的上限。页面会替换停止响应的 Worker，受影响的程序从源码重新开始。

## 使用 DeepSeek Harness

`harnessAccess` 默认关闭，Bundle 页面在开启前说明风险。开启后，`useSessions()` 返回用户会话的标题、文件夹名、状态和时间，`usePlugins()` 返回插件列表。页面只把程序调用到的列表发给它，并在权限关闭时清空。主模型收不到列表，只有用户发送的消息才会让它看到其中的内容。

`openSession(id)` 只在按钮处理函数中有效，且只能打开列表中的会话。`PluginCard` 用插件页自己的信息绘制插件；它的按钮打开插件页面，对于未列出的 npm 包，则通过 `pluginNavigation.openInstall(spec)` 打开安装对话框。程序不能检查、安装或启用插件。

## 编写界面的 subagent

`render_ui` 通过 [`ctx.subagents`](subagent.zh.md) 以 `delivery: 'caller'` 启动子 agent，所以结果返回给工具调用，不会开始新的轮次。子 agent 没有工具：它的第一条消息包含格式和请求，它的回复就是程序。除非 `subagentReasoningEffort` 指定了其他强度，它使用所选模型提供的最低思考强度。用户在子 agent 编写时就能看到界面。同一条消息中的多个调用同时运行，受 subagent 树的并发限制约束。工具不设时间限制；停止轮次会结束子 agent。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxanswerui--answeruiservice"></a>

### `ctx.answerUi` — `AnswerUiService`

Adds interactive answers to the main model and serves the Client half.

```ts cordis-catalog
/**
 * Receive the text of a running `render_ui` call.
 * @param sessionId - Session of the call.
 * @param callId - tool call.
 * @param signal - Client observation lifetime.
 * @returns the complete text so far, once per change, until the call ends.
 */
@Remote({ mode: 'stream' }) async *follow(sessionId: SessionId, callId: string, signal: AbortSignal): AsyncIterable<string>
```

Types: [SessionId](core.zh.md)

Source: [`packages/experimental/answer-ui/src/index.ts`](../../packages/experimental/answer-ui/src/index.ts)
<!-- END GENERATED cordis-surface -->
