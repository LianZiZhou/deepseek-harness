---
description: "Teach the agent to write small working interfaces in its answers, or let a local model write them through a tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-answer-ui

English | [中文](README.zh.md)

## Summary

`ctx.answerUi` lets an answer contain a small working interface: controls, figures, tables, and charts that recompute as the user changes them. With `generator: agent`, a prompt section teaches the main model to write one in a `ui` code fence. With `generator: local`, the main model calls `render_ui` with a description and a model on this computer writes the program. The [Client plugin](../client-ui-answer-ui/README.md) runs and draws the programs in both cases.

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

The [interactive answers bundle](../answer-ui-bundle/README.md) enables this row with `storageDir` under the DSH home. `generator` (`agent`) selects who writes interfaces.

The other settings apply to `generator: local`. `localModel` is a Hugging Face `repository:quantization` or an absolute GGUF path; empty selects an Inkling-2-Mini quantization that fits this computer's memory. `localServer` (`llama-server`) is the llama.cpp server program. `localEndpoint` is the base URL of an OpenAI-compatible server that is already running, such as Ollama; when it is set, this package starts no server. `idleMinutes` (10) is the time without a request after which the server stops. `contextTokens` (16384), `maxOutputTokens` (4096), `startTimeoutMs` (180000), and `generateTimeoutMs` (900000) bound the server and one call.

`harnessAccess` (`false`) lets interfaces read the title, folder name, and status of the user's sessions and the plugin list, open a session, and suggest a plugin. The bundle's page asks the user to accept the risks before it turns this on; a profile that sets the field directly skips that question.

A `render_ui` call never downloads weights. The first use of a model starts with **Download and prepare** on the bundle's page, or `prepareLocal()`; until then the tool fails and names that step. `localStatus()` reports the chosen model, its size, the memory found, and whether the model fits the GPU, is split between GPU and CPU, runs on the CPU, or is too large. `stopLocal()` ends the server.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The `system-prompt/assemble` listener records whether a Session's persona is complete. Such a preset drops every other section, so its Sessions receive the same text as a required runtime context. Subagent Sessions receive neither, because another model reads their answers.

`LocalModel` starts `llama-server` through `ctx.subprocess` on a free loopback port with a random API key, and passes the key in the environment. A `prepared.json` file in `storageDir` records the models that started once; later starts pass `--offline`. The tool result stores the program in its presentation metadata, so a reloaded Session draws it without the server. `follow()` streams the text of a running call.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[llama.cpp server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) · [Inkling-2-Mini](https://huggingface.co/thinkingmachines/Inkling-2-Mini)

-----

<a id="model-experience"></a>
## Model Experience

### Instructions for writing interfaces

#### What the model sees

With `generator: agent`, a section at order 9900, just before `HARNESS_SOURCE`, states when an interface helps, the format, the available components, and one example. The text is `ANSWER_UI_SECTION` in [`src/prompt.ts`](src/prompt.ts). It is absent in subagent Sessions.

#### Token effect

About 4,000 characters per request, fixed.

#### KV Cache effect

Prefix-stable; changing `generator` or `harnessAccess` changes the prefix once.

### Access to sessions and plugins

#### What the model sees

With `harnessAccess: true`, `HARNESS_ACCESS` in [`src/prompt.ts`](src/prompt.ts) follows the instructions above and names `useSessions()`, `usePlugins()`, `openSession()`, and `PluginCard`. The main model never receives the lists. The local model receives the same text, and the `render_ui` description gains one sentence.

#### Token effect

About 1,050 characters per request, fixed.

#### KV Cache effect

Prefix-stable; changing the setting changes the prefix once.

### The `render_ui` tool

#### What the model sees

With `generator: local`, the tool `render_ui` takes `title`, `brief`, and optional `data`. The result is one line that names the title and the labels of the controls and figures the user sees. The program text is not part of the result.

#### Token effect

The tool definition is fixed. A call costs its description and one result line instead of the program.

#### KV Cache effect

Append-only; the result is a logged tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Models make mistakes in programs. On 2026-12-22, DeepSeek-V4-Pro and DeepSeek-V4.1-Flash each answered 25 questions that suit an interface once. V4-Pro wrote 25 interfaces, and one of them showed `NaN` at a rate of 0%. V4.1-Flash wrote 18 without an error and called another tool first for the other seven questions. Neither wrote an interface for ten questions that need none.
- A model on the CPU needs several minutes per interface. Four server cores generated about three tokens per second.
- GPU memory detection covers NVIDIA through `nvidia-smi` and Apple silicon. Other GPUs are reported as not found, and llama.cpp may still use them.
- The model sees control values only when the user sends them.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/answer-ui.spec.ts` covers the prompt text, the Session filters, and the tool with a scripted server. `tests/local-model.spec.ts` starts a stand-in server process. `tests/answer-ui.e2e.ts` boots the shipped headless composition.

</details>
