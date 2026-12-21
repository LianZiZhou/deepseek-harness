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

Enable the bundle on the Plugins page to open its settings. `enabledByDefault` starts on for projects without an override. Search by directory, select a project and choose **On**, **Off** or **Use default**. The last option removes only that directory from `projectOverrides`. Registered projects are selectable before their first use. Turning a project off stops new indexing and automatic replacements without deleting its stored data.

**Save** applies all pending project and global changes together, including `gate`, `executionTools`, `instructions` and `replaceTriggerBytes` (an integer of at least 256). The Host restarts the plugin with the saved values.

**All projects** and individual projects show cumulative usage. Calls count processed tool results and explicit Context Mode calls separately from automatic replacements. Bytes kept out are the original size minus pointer size. The percentage uses the combined original size. Estimated token savings divide the bytes kept out by four; this is not measured model usage. The trend shows recorded UTC days over the last 30 days, 90 days or all time. Missing counts and days are not treated as zero.

Select a project with stored data for statistics, diagnostics or cleanup. Confirm the directory to permanently clear only its current index, stored output and usage. Cleanup is disabled if the index is missing or its ownership is uncertain. Older read-only records contribute to cumulative bytes and replacement counts but not daily trends or current index counts. Cleanup preserves those records.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The `plugins.bundle.config` entry owns one `context-mode` form through `ctx.configForms`. It reads status when the page opens, on refresh and after successful cleanup. The selected directory identifies the report and confirmation controls. Switching projects drops those controls without discarding pending settings.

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

`tests/mount.client.spec.ts` exercises registration and Remote calls. `tests/status.client.spec.tsx` renders the settings page with the shared form model.

</details>
