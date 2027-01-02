---
description: "Edit context-mode settings, review or clear what it stored per working directory, and sync it with other programs' context-mode data on the Plugins page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-mode

English | [中文](README.zh.md)

## Summary

This Client plugin draws the [context-mode bundle](../context-mode-bundle/README.md)'s settings and status on the Plugins page. The settings form edits the `context-mode` row, and the status section reads the [`contextMode` Remote](../context-mode/README.md) to list what each working directory stored. The data sync section manages the databases that Claude Code, Codex and other programs keep in `~/.context-mode` and settles conflicts between their records and DSH's. A notice above the composer offers sync for a directory until it is answered.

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

Enable the bundle on the Plugins page to open its settings. The page has four sections: usage, projects, data sync and behavior.

**Usage** adds up every project for the last 7, 30 or 90 days, or for all time. The chosen period also applies to the project list. The headline is the bytes kept out of the conversation, which is the original size minus the size of the search pointers. The token estimate divides that by four; it is not measured model usage. Calls count processed tool results and explicit Context Mode calls; automatic replacements are listed separately. Point at a bar, or focus the chart and use the arrow keys, Home and End, to read one day. Dates are UTC. Missing counts show a dash, and days without a record say so instead of reading as zero.

**Projects** starts with `enabledByDefault`, which applies to every project without its own setting. Each project has a switch that adds its directory to `projectOverrides`; **Use default** in the open row removes it. Turning a project off stops new indexing and automatic replacements without deleting its stored data. Projects are ordered by the bytes kept out in the chosen period. When calls save no bytes, the row shows the call count. A failed request marks the project until a later success changes the label to **Recovered**. Expand the row for the failure count since startup and the last recorded success, independent of the selected period. Registered projects without usage or failures are folded at the end of the list, and a filter appears when there are more than five projects. Open a row for its chart, counts, statistics, diagnostics and cleanup.

**Data sync** exchanges a directory's records with `~/.context-mode`, where Claude Code, Codex and other programs that run context-mode keep theirs. A synced directory writes its DSH records there, where those programs can search them, and receives their records. Only records of the directory's current worktree are exchanged; the [service](../context-mode/README.md) describes what is merged. `syncByDefault` applies to every directory without its own setting. A directory's switch adds it to `syncOverrides`, and **Follow default** removes it. A directory syncs only while context-mode itself is on for it, and a changed switch takes effect after **Save**. The Host syncs before an Agent receives its first message; **Sync now** syncs at once a directory that is saved as syncing.

**Shared databases** lists every database in `~/.context-mode` with its size and the DSH directories that sync with it. One database serves a whole Git repository, so it can hold several worktrees. Open a row for its counts, last change, the programs that wrote to it, its worktrees and **Delete database**. Deleting is permanent and other programs lose those records too; records stored in DSH are kept. It is unavailable while a directory still syncs with the database or another program has it open. Directories without a shared database are folded below the list.

A conflict is a file or URL whose stored text changed on both sides; everything else merges by itself. While `syncConflicts` is **Ask me**, a directory's row shows how many conflicts wait, and **Resolve conflicts** compares both texts. Keep **DSH** or **Shared** for each conflict or for all at once; the kept text replaces the other side's. A text over 64 KiB is compared in part, and keeping it keeps all of it. **Let the agent decide** leaves conflicts to the model at the start of its next Session.

A one-line notice above the composer offers data sync when context-mode is on for a Session's local working directory, sync is off for it, and `~/.context-mode` already holds records of its worktree. The link opens this page, scrolls to the directory and flashes its row, so its sync switch is easy to find. Following the link or dismissing the notice answers the offer, and the notice is not shown for that directory again.

**Behavior** holds `gate`, `executionTools`, `instructions` and `replaceTriggerBytes` (an integer of at least 256). A bar with **Save** and **Discard** appears while changes are pending. **Save** applies all of them together, and the Host restarts the plugin with the saved values.

Cleanup asks for confirmation, then permanently clears only that project's current index, stored output and usage. It is disabled if the index is missing or its ownership is uncertain. Older read-only records contribute to all-time bytes and replacement counts but not to shorter periods, charts or current index counts. Cleanup preserves those records.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The `plugins.bundle.config` entry owns one `context-mode` form through `ctx.configForms`. It reads status when the page opens, on refresh and after successful cleanup. A failed refresh keeps the earlier figures and marks them as old; only a failed first reading replaces the page's figures. `src/client/usage.ts` computes every total and bar from the daily records, so the headline, the rows and the charts agree for a period. One project is open at a time, and closing it drops its report and confirmation without discarding pending settings.

The data sync section reads `syncOverview` when the page opens, on refresh, after a saved switch takes effect, and after a sync, a conflict choice or a deletion. A failed refresh keeps the earlier list. Directory switches stage `syncOverrides` in the same form as the other settings. **Sync now**, conflict choices and deletion call the Remote at once and act on the saved settings, so the first two appear only for a directory saved as syncing. Handing conflicts to the agent from the dialog stages `syncConflicts`. The notice is a `conversation.input.dock` entry registered while the Remote is mounted. It asks `syncOffer` each time a conversation opens until the directory's offer is answered, stays hidden while the Plugins page cannot be opened, and opens the bundle's page through `pluginNavigation`. The page then scrolls to that directory's row, which it lists under the database `syncOffer` named even before the Host matches them. When the list cannot be read, it scrolls to the section heading.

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
- A directory's sync switch shows only its own `syncOverrides` entry. The Host also applies an entry to subdirectories until another registered workspace starts, which the page does not show.
- Conflicts cannot be handed to the agent for one directory; the hand-over changes `syncConflicts` for every directory.
- The shared database list has no filter.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/mount.client.spec.ts` exercises registration and Remote calls. `tests/status.client.spec.tsx` renders the settings page with the shared form model. `tests/sync.client.spec.tsx` renders the data sync section and the conflict dialog, and `tests/offer.client.spec.tsx` renders the notice.

</details>
