---
description: "Enable experimental interactive answers: small working interfaces inside the agent's answers."
kind: "package-bundle"
---

# @deepseek-ai/dsh-answer-ui-bundle

English | [中文](README.zh.md)

## Summary

This optional bundle composes the [interactive answers service](../answer-ui/README.md) and its [display](../client-ui-answer-ui/README.md). With it on, the agent can answer a question about changing numbers or options with sliders, tables, and charts that recompute in place. A local model can write the interfaces instead of the agent.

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

Turn on **Interactive answers** in **Plugins → More**, then ask a question whose answer depends on values you want to change, such as a comparison of two loans. The bundle page selects who writes the interfaces.

**Let interfaces use DeepSeek Harness** is off by default. With it on, an interface can list your sessions and plugins, open a session, and suggest a plugin to install. The model writes interfaces and can be misled by a web page or a file, so check a suggested plugin before you install it: an installed plugin runs code with your permissions.

**Use a local model** needs [llama.cpp](https://github.com/ggml-org/llama.cpp) on this computer or a running OpenAI-compatible server. The smallest quantization of the default model takes about 10 GB, so the computer needs at least 16 GB of memory. An Apple silicon computer with 32 GB or a GPU with 20 GB runs a better quantization, and faster.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`cordis.patch.yml` inserts two rows: `answer-ui` with `storageDir: !!js dshHomePath('answer-ui')`, and `ui-answer-ui`. The package entry exports nothing at runtime.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Prompt and components](../answer-ui/src/prompt.ts)

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [interactive answers service](../answer-ui/README.md#model-experience), which owns the prompt section and the tool.

#### KV Cache effect

Turning the bundle on or off, changing who writes interfaces, or changing access to DeepSeek Harness starts a new prefix with the next request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Clients without this plugin, such as the TUI, show the program as a code block.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

The bundle is listed in `OPTIONAL_BUNDLES` and `MORE_BUNDLES` of `@deepseek-ai/dsh-official-bundles`, so `apps/web/tests/plugin-manager.e2e.ts` lists it disabled.

</details>
