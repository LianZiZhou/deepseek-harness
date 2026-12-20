---
description: "Edit context-mode settings and review or clear what it stored per working directory on the Plugins page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-mode

English | [中文](README.zh.md)

## Summary

This Client plugin draws the [context-mode bundle](../context-mode-bundle/README.md)'s settings and status on the Plugins page. The settings form edits the `context-mode` row, and the status section reads the [`contextMode` Remote](../context-mode/README.md) to list what each working directory stored.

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

The bundle enables this row. The bundle's card shows one summary line. Its details hold switches for `gate`, `executionTools` and `instructions` and a field for `replaceTriggerBytes`, whole numbers from 256; the changes take effect after the save control writes the row and the Host restarts the plugin.

While the bundle is on, the details also show the upstream version and the store folder, and one row per working directory with the number of replaced results, the bytes kept out of the conversation, and that share of the original size. Each row opens upstream's statistics or diagnostics as text and clears the directory's stores after a second confirmation. A failure is reported in the row it concerns.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The form registers as `context-mode` in `ctx.configForms` and its view goes in `plugins.bundle.config` under the bundle's key. The status section registers as `context-mode-status` in `plugins.detail.section` and renders only on the bundle's own page while it is enabled. The status is read when the section mounts and again after a clear.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[context-mode service](../context-mode/README.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as the settings form and statistics view edit configuration and read stores in the browser without adding model input.

#### KV Cache effect

No effect; a saved setting reaches model requests only through the restarted service.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The `tools` list and `timeoutMs` have no field; they are edited in the profile's `cordis.yml`.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/mount.client.spec.ts` covers the form, the summary, and the status section against a Remote double.

</details>
