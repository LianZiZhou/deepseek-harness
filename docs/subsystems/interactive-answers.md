# Interactive answers

English | [中文](interactive-answers.zh.md)

Experimental interactive answers let the main model put a small working interface in an answer: controls, figures, tables, charts, and drawings that recompute as the user changes them. The [service](../../packages/experimental/answer-ui/README.md) owns the model-facing text and the subagents that write interfaces. The [Client plugin](../../packages/experimental/client-ui-answer-ui/README.md) runs the programs and draws them. The [optional bundle](../../packages/experimental/answer-ui-bundle/README.md) composes both.

## Who writes the program

An interface reaches the user in one of two ways:

| Writer | Model input | Where the program is stored |
|---|---|---|
| The main model | A system-prompt section, or a required runtime context for presets with a complete persona | The `ui` code fence in the assistant message |
| A subagent | The `render_ui` tool | The presentation metadata of the tool result |

The `generator` setting is `auto` by default: the main model receives both inputs and a paragraph on when to use each. With `agent`, only the main model writes, and `render_ui` is not registered. With `subagent`, a short section tells the main model when to call `render_ui`, and it does not receive the format.

Both ways keep the program in the parent's Session log, so a reloaded Session draws the interface without a model.

## The program

A program is a list of JavaScript statements and JSX elements. There is no page, module, or component around it. State comes from `useState`; each `useState` stands above the control that uses it, so the finished part of a partial program is already usable. The Client compiles the finished statements each time the text grows and keeps the state of earlier controls.

The `ui` fences of one text are one program, so an explanation can stand between two parts of an interface: a later fence uses the names and state of the earlier ones, and a control in one changes all of them. A fence that declares an earlier name differently keeps its own value to itself.

Besides controls, a chart with `onSelect` and a shape of a `Drawing` with `onDrag` or `onClick` change state.

Programs run in QuickJS inside a Web Worker. They reach no network, storage, page, or timer. Their output is a tree of component names and JSON attributes; event handlers stay in the interpreter and are addressed by id. The page checks each attribute and draws the tree with its own components, which accept no URL, HTML, or styles. `send(text, data)` in a button handler adds text to the composer, and the user decides whether to send it.

A program has limits for memory, run time, and tree size. The page replaces a Worker that stops answering, and the affected programs start again from their source.

## Access to DeepSeek Harness

`harnessAccess` is off by default, and the bundle page states the risks before it is turned on. While it is on, `useSessions()` returns the title, folder name, status, and time of the user's sessions, and `usePlugins()` returns the plugin list. The page sends a program only the lists it calls for and empties them when access ends. The main model does not receive the lists; it sees their content only in a message that the user sends.

`openSession(id)` works in a button handler and only for a listed session. `PluginCard` draws a plugin from the Plugins page's own facts, and its button opens the plugin's page or, for an unlisted npm package, the install dialog through `pluginNavigation.openInstall(spec)`. A program cannot check, install, or enable a plugin.

## The writing subagent

`render_ui` starts a child through [`ctx.subagents`](subagent.md) with `delivery: 'caller'`, so the result returns to the tool call and starts no new turn. The child has no tools: its first message holds the format and the request, and its reply is the program. It uses the least reasoning that its model offers unless `subagentReasoningEffort` names another level. The user sees the interface while the child writes it. Calls in one message run at the same time, within the concurrency limit of the subagent tree. The tool sets no time limit; stopping the turn ends the child.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [SessionId](core.md)

Source: [`packages/experimental/answer-ui/src/index.ts`](../../packages/experimental/answer-ui/src/index.ts)
<!-- END GENERATED cordis-surface -->
