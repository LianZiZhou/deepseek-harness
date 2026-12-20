---
description: "Enable experimental context-mode, which keeps large tool output out of the conversation and lets the model search it."
kind: "package-bundle"
---

# @deepseek-ai/dsh-context-mode-bundle

English | [中文](README.zh.md)

## Summary

This optional bundle composes the [context-mode service](../context-mode/README.md) and its [settings view](../client-ui-context-mode/README.md). With it on, large command, file, search and web results are indexed locally and the model receives a search pointer in their place. The engine is the published `context-mode` npm package under the Elastic License 2.0.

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

Turn the bundle on in **Plugins**, in the More list. The bundle's details hold the settings and, per working directory, what was stored, upstream's statistics and diagnostics, and a clear action. While the Session's sandbox confines commands, the model's `ctx_execute`, `ctx_batch`, and URL indexing ask for approval because they run outside it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`cordis.patch.yml` inserts two rows: `context-mode` with `storageDir: !!js dshHomePath('context-mode')`, and `ui-context-mode`. The package entry exports nothing at runtime.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Upstream context-mode documentation](https://github.com/mksglu/context-mode#readme)

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [context-mode service](../context-mode/README.md#model-experience), which owns the tools, the prompt section and the replaced results.

#### KV Cache effect

Turning the bundle on or off changes the tool list and the system prompt, so the next request starts a new prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Sessions whose working directory is on another execution host are not intercepted.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

The bundle is listed in `OPTIONAL_BUNDLES` and `MORE_BUNDLES` of `@deepseek-ai/dsh-official-bundles`, so `apps/web/tests/plugin-manager.e2e.ts` lists it disabled.

</details>
