---
description: "Teach the agent to write small working interfaces in its answers, or have a subagent write them through a tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-answer-ui

English | [中文](README.zh.md)

## Summary

`ctx.answerUi` lets an answer contain a small working interface: controls, figures, tables, charts, and drawings that recompute as the user changes them. The main model writes one in a `ui` code fence, or calls `render_ui` with a description and a subagent writes it. By default the main model chooses for each interface; a setting can require either way. The [Client plugin](../client-ui-answer-ui/README.md) runs and draws the programs in both cases.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The [interactive answers bundle](../answer-ui-bundle/README.md) enables this row. `generator` selects who writes interfaces:

- `auto` (default): the main model chooses. Its instructions tell it to write small interfaces itself and to give a large one, several at once, or one for which the user asks for a subagent to `render_ui`.
- `agent`: the main model writes every interface in its answer. `render_ui` is not registered.
- `subagent`: the main model calls `render_ui` for every interface. Its instructions state when, without the format.

`local` selected a local model in earlier versions. It now means `auto`, and the plugin logs a warning.

A `render_ui` call waits for its subagent without a time limit of its own; stopping the turn stops the subagent. The subagent appears in the subagent list, counts toward the limits on subagent depth and concurrency, and uses the default subagent model from the settings, or the model of its parent. `subagentReasoningEffort` sets its reasoning effort by an id that this model offers; when it is omitted, the subagent uses the least that the model offers, which is `off` for the DeepSeek models, because the format is fully stated and the user is waiting. When the subagent cannot start or does not finish, the call fails with the reason, and under `auto` the main model is told to write the interface itself.

`harnessAccess` (`false`) lets interfaces read the title, folder name, and status of the user's sessions and the plugin list, open a session, and suggest a plugin. The bundle's page asks the user to accept the risks before it turns this on; a profile that sets the field directly skips that question.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The `system-prompt/assemble` listener records whether a Session's persona is complete. Such a preset drops every other section, so its Sessions receive the same text as a required runtime context. Subagent Sessions receive neither, because another model reads their answers.

`writeInterface()` starts a child of the `spawn` provider in the parent's preset and removes every inherited tool from it: the task comes from a model, so the child can only reply. The program is the first code fence of the reply. `follow()` streams it from the child's `agent/assistant-stream` frames while the call runs. The tool result stores the program in its presentation metadata, so a reloaded Session draws it without the child. Unloading the plugin or changing its settings stops the subagents of running calls.

The section mentions `render_ui` only in Sessions that can call it, which excludes presets that hide the tool and profiles without `ctx.subagents`. A call from a subagent Session fails, because the user does not read that answer.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Subagents](../../../docs/subsystems/subagent.md) · [Interactive answers](../../../docs/subsystems/interactive-answers.md)

-----

<a id="model-experience"></a>
## Model Experience

### Instructions for writing interfaces

#### What the model sees

With `auto` or `agent`, a section at order 9900, just before `HARNESS_SOURCE`, states when an interface helps, the format, the available components, and one example. The text is `ANSWER_UI_SECTION` in [`src/prompt.ts`](src/prompt.ts). With `auto`, `GENERATOR_CHOICE` follows it and states when to call `render_ui` instead. With `subagent`, `RENDER_UI_SECTION` takes their place and states only when to call the tool. Subagent Sessions receive none of them.

#### Token effect

About 5,200 characters per request with `agent`, 5,900 with `auto`, and 1,000 with `subagent`, fixed.

#### KV Cache effect

Prefix-stable; changing `generator` or `harnessAccess` changes the prefix once.

### Access to sessions and plugins

#### What the model sees

With `harnessAccess: true`, `HARNESS_ACCESS` in [`src/prompt.ts`](src/prompt.ts) follows the instructions above and names `useSessions()`, `usePlugins()`, `openSession()`, and `PluginCard`. The main model never receives the lists. The writing subagent receives the same text, and the `render_ui` description gains one sentence.

#### Token effect

About 1,050 characters per request, fixed.

#### KV Cache effect

Prefix-stable; changing the setting changes the prefix once.

### The `render_ui` tool

#### What the model sees

With `generator` `auto` or `subagent`, the tool `render_ui` takes `title`, `brief`, and optional `data`. The result is one line that names the title and the labels of the controls and figures the user sees. The program text is not part of the result.

#### Token effect

The tool definition is fixed. A call costs its description and one result line instead of the program.

#### KV Cache effect

Append-only; the result is a logged tool result.

### The task of the writing subagent

#### What the model sees

The subagent has no tools. Its first message holds `WRITER_INSTRUCTIONS` from [`src/prompt.ts`](src/prompt.ts), with the format, the components, and one example, and then the title, brief, and data of the call.

#### Token effect

About 3,900 fixed characters in each subagent, and then the request. The main conversation does not carry them.

#### KV Cache effect

The instructions precede the request, so calls share a prefix with each other. They share none with the main conversation, because the tool list differs.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Models make mistakes in programs. On 2026-12-23, DeepSeek-V4-Pro and DeepSeek-V4.1-Flash each answered 25 questions that suit an interface once, with `auto`. V4-Pro wrote 25 interfaces and V4.1-Flash 18; for the other seven, it called another tool first. All of them ran, and four from V4-Pro showed `NaN`, `Infinity`, or an error after an extreme value or one of the choices. Neither wrote an interface for ten questions that need none.
- On 2026-12-24, GPT-6.3 Astra answered 12 questions with `agent` and low reasoning effort, after drawings and several blocks in one answer were added. It wrote interfaces for the ten questions that suit one, two of them with two or three blocks, and none for the two others. All ran. DeepSeek models were not measured again with this text.
- In the measurement of 2026-12-23, subagents without reasoning wrote 51 interfaces in 4 to 22 seconds, with a median of 8. All of them ran, and four showed `NaN` or `Infinity` at an extreme value. With `high` reasoning, V4.1-Flash needed 33 to 114 seconds for six comparable ones.
- For a large tool, V4.1-Flash sometimes loads a skill about pages first and offers a page instead of an interface.
- The model sees control values only when the user sends them.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/answer-ui.spec.ts` covers the prompt text, the Session filters, and the tool with a real subagent behind a scripted model. `tests/answer-ui.e2e.ts` boots the shipped headless composition with each `generator`.

</details>
