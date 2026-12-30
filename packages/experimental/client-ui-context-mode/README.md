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

Enable the bundle on the Plugins page to open its settings. The page has three sections: usage, projects and behavior.

**Usage** adds up every project for the last 7, 30 or 90 days, or for all time. The chosen period also applies to the project list. The headline is the bytes kept out of the conversation, which is the original size minus the size of the search pointers. The token estimate divides that by four; it is not measured model usage. Calls count processed tool results and explicit Context Mode calls; automatic replacements are listed separately. Point at a bar, or focus the chart and use the arrow keys, Home and End, to read one day. Dates are UTC. Missing counts show a dash, and days without a record say so instead of reading as zero.

**Projects** starts with `enabledByDefault`, which applies to every project without its own setting. Each project has a switch that adds its directory to `projectOverrides`; **Use default** in the open row removes it. Turning a project off stops new indexing and automatic replacements without deleting its stored data. Projects are ordered by the bytes kept out in the chosen period. When calls save no bytes, the row shows the call count. A failed request marks the project until a later success changes the label to **Recovered**. Expand the row for the failure count since startup and the last recorded success, independent of the selected period. Registered projects without usage or failures are folded at the end of the list, and a filter appears when there are more than five projects. Open a row for its chart, counts, statistics, diagnostics and cleanup.

**Behavior** holds `gate`, `executionTools`, `instructions` and `replaceTriggerBytes` (an integer of at least 256). A bar with **Save** and **Discard** appears while changes are pending. **Save** applies all of them together, and the Host restarts the plugin with the saved values.

Cleanup asks for confirmation, then permanently clears only that project's current index, stored output and usage. It is disabled if the index is missing or its ownership is uncertain. Older read-only records contribute to all-time bytes and replacement counts but not to shorter periods, charts or current index counts. Cleanup preserves those records.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The `plugins.bundle.config` entry owns one `context-mode` form through `ctx.configForms`. It reads status when the page opens, on refresh and after successful cleanup. A failed refresh keeps the earlier figures and marks them as old; only a failed first reading replaces the page's figures. `src/client/usage.ts` computes every total and bar from the daily records, so the headline, the rows and the charts agree for a period. One project is open at a time, and closing it drops its report and confirmation without discarding pending settings.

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
