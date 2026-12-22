# 交互式回答

[English](interactive-answers.md) | 中文

实验性的交互式回答让主模型在回答中放入一个可操作的小界面：控件、数值、表格和图表会随用户的修改重新计算。[服务](../../packages/experimental/answer-ui/README.zh.md)拥有面向模型的文本和本地模型。[Client 插件](../../packages/experimental/client-ui-answer-ui/README.zh.md)运行并绘制程序。[可选 Bundle](../../packages/experimental/answer-ui-bundle/README.zh.md) 组合两者。

## 由谁编写程序

`generator` 设置在两条路径中选择一条，并且只注册该路径的模型输入。

| `generator` | 模型输入 | 程序存放位置 |
|---|---|---|
| `agent` | 一个系统提示段落；对于 persona 完整的预设，则是必需的运行时上下文 | 助手消息中的 `ui` 代码块 |
| `local` | `render_ui` 工具 | 工具结果的展示元数据 |

两条路径都把程序保存在 Session 日志中，所以重新加载的 Session 无需模型即可绘制界面。

## 程序

程序是一串 JavaScript 语句和 JSX 元素，外面没有页面、模块或组件。状态来自 `useState`；每个 `useState` 位于使用它的控件上方，所以未完成程序中已写完的部分就能使用。文本每次增长时，Client 都会编译已写完的语句，并保留先前控件的状态。

程序在 Web Worker 内的 QuickJS 中运行，无法访问网络、存储、页面或计时器。程序的输出是一棵由组件名和 JSON 属性组成的树；事件处理函数留在解释器中，通过 id 引用。页面检查每个属性，并用自己的组件绘制这棵树，这些组件不接受 URL、HTML 或样式。按钮处理函数中的 `send(text, data)` 把文字加入输入框，由用户决定是否发送。

程序有内存、运行时间和树大小的上限。页面会替换停止响应的 Worker，受影响的程序从源码重新开始。

## 使用 DeepSeek Harness

`harnessAccess` 默认关闭，Bundle 页面在开启前说明风险。开启后，`useSessions()` 返回用户会话的标题、文件夹名、状态和时间，`usePlugins()` 返回插件列表。页面只把程序调用到的列表发给它，并在权限关闭时清空。主模型收不到列表，只有用户发送的消息才会让它看到其中的内容。

`openSession(id)` 只在按钮处理函数中有效，且只能打开列表中的会话。`PluginCard` 用插件页自己的信息绘制插件；它的按钮打开插件页面，对于未列出的 npm 包，则通过 `pluginNavigation.openInstall(spec)` 打开安装对话框。程序不能检查、安装或启用插件。

## 本地模型

`ctx.answerUi` 通过 [`ctx.subprocess`](subprocess.zh.md) 在回环端口上启动 llama.cpp 的 `llama-server`，并使用随机 API key；也可以把请求发送到已配置的 OpenAI 兼容服务。下载权重是单独的用户操作，所以工具调用无法触发下载。`LocalModelStatus` 报告 `Placement`：权重能放进 GPU、分布在 GPU 和 CPU 上、在 CPU 上运行，还是对这台电脑来说过大。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxanswerui--answeruiservice"></a>

### `ctx.answerUi` — `AnswerUiService`

Adds interactive answers to the main model and serves the Client half.

```ts cordis-catalog
/**
 * Describe the local model and whether this machine can run it.
 * @returns the state the Plugins page shows.
 */
@Remote async localStatus(): Promise<LocalModelStatus>

/** Download and load the local model; {@link localStatus} reports progress. */
@Remote prepareLocal(): void

/**
 * Stop the local server and free its memory.
 * @returns after its processes exit.
 */
@Remote async stopLocal(): Promise<void>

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
