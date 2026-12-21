---
description: "Run the published context-mode package in a Worker so large tool output is stored locally and searched on demand."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-mode

English | [中文](README.zh.md)

## Summary

`ctx.contextMode` runs the published [`context-mode`](https://github.com/mksglu/context-mode) npm package unmodified through its OpenCode 2 plugin entry, in a Worker thread of the Host. When a `bash`, `pwsh`, `read`, `grep` or `web_fetch` result reaches `replaceTriggerBytes`, the full text is indexed in a local store and the model receives a short pointer that names the `ctx_search` call which retrieves it. The package also registers upstream's `ctx_*` tools, adds upstream's instructions to the system prompt, and serves the `contextMode` Remote that the [settings view](../client-ui-context-mode/README.md) reads.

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

The [context-mode bundle](../context-mode-bundle/README.md) enables this row with `storageDir` under the DSH home. `tools` (all five) lists the DSH tools whose results are stored. `replaceTriggerBytes` (4096, at least 256) is the UTF-8 size from which a result is replaced. `gate` (on) lets upstream refuse a whole-file `read` above its limit and, while `executionTools` is on, a `bash` or `pwsh` command that would flood the conversation; the refusal tells the model which `ctx_*` call to use instead. `executionTools` (on) registers `ctx_execute` and `ctx_batch`. `instructions` (on) adds upstream's instructions. `timeoutMs` (10000, at least 1000) bounds one engine operation; a result that misses it stays as it is.

`enabledByDefault` defaults to `true` while the plugin is loaded. Each `projectOverrides` entry pairs an absolute `directory` with `enabled`. The nearest project setting applies to its subdirectories until another registered workspace starts. Turning a project off stops indexing, automatic output replacement and context-mode instructions. It does not purge existing data.

`ctx_execute` and `ctx_batch` use a read-only macOS `sandbox-exec` process without network access. Foreground shell commands, JavaScript, TypeScript and Python require a supported local interpreter. Unsupported hosts fail closed. `executionTimeoutMs` (600,000 ms), `executionGraceMs` (1,000 ms) and `executionMaxBytes` (8,388,608 bytes) bound execution, termination and total output.

Path indexing requires macOS or Linux with `/proc/self/fd`. A directory becomes one source. Directory traversal honors `.gitignore` files from the project root down, even when a subdirectory is selected. An explicitly named file bypasses ignore patterns. Traversal skips links, binary files, `.git`, `node_modules`, other registered workspaces and the index store. The input limit `executionMaxBytes` includes titles, separators and files inspected for eligibility.

`status()` lists registered workspaces, saved overrides and stored statistics. A row with `updatedAt: 0` has no stored data. The [settings page](../client-ui-context-mode/README.md) groups replacements, saved bytes and UTC daily counts by project. `report({ directory, kind })` reads an existing project’s statistics or diagnostics. `purge({ directory })` clears that project’s active index and counters, not the source files or legacy data. Unknown directories fail with `contextMode/unknown-workspace`. A changed directory or ambiguous database blocks cleanup.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

Each working directory runs an independent Worker with a fixed `CONTEXT_MODE_DATA_DIR` under `storageDir/workspaces`. The Worker holds one upstream instance per DSH Session id. Linked Git worktrees have separate indexes. Worker messages are validated in both directions.

The `tools/post-execute` listener runs inside spill-policy, so it sees the tool's own text before a spill. It replaces a result only when no earlier policy rewrote it, the content is text only, and the call is a direct Agent call on this Host. User prompts reach upstream from `agent/pre-step`; `compaction/start` is forwarded, and a successful `compaction/end` or `agent/disposed` closes the Session's instances so the next instance's instructions carry the resume state.

`dsh-context-mode.db` in `storageDir` (SQLite `user_version` 2) stores directory identities, daily totals and short CJK matches. If upstream finds no match for a CJK query, the Worker searches the stored lines of replaced results by substring. [Upgrade instructions](../../../docs/upgrade-guide/v0.3.0-rc.4/context-mode-workspaces/guide.md) explain which previous totals remain available.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Upstream context-mode documentation](https://github.com/mksglu/context-mode#readme)

-----

<a id="model-experience"></a>
## Model Experience

### Replaced tool results

#### What the model sees

A result of an intercepted tool at or above `replaceTriggerBytes` becomes one text block written by upstream: the stored size, the source label (`bash: <command>`, `read: <path>`, `grep: <pattern>`, `web_fetch: <url>`, or the call id), and the `ctx_search` call that retrieves the text. Smaller results and results with images are unchanged.

#### Token effect

Each replaced result is reduced to its pointer, about 60 tokens instead of the original text.

#### KV Cache effect

Append-only; the pointer is the logged tool result, so later requests repeat it unchanged.

### Upstream tools

#### What the model sees

By default `ctx_*` tools operate in the current local project. Select a registered target with `workspace` (id or absolute root), or give `ctx_index.path` or `ctx_execute.file` within that project. The current workspace and members of its group need no extra project approval, even if delegation is off. Each other workspace requires a one-time grant. An unavailable approver denies the request. `ctx_purge` is local to the current project. URL indexing retains the separate network approval under a confining Session policy.

#### Token effect

Fixed per request while the bundle is on; the size follows the upstream version.

#### KV Cache effect

Prefix-stable; an upstream version change or a change of `executionTools` changes the tool list.

### Upstream instructions

#### What the model sees

A `context-mode` system-prompt section at the `MCP_SERVERS` position with the text upstream's `system` hook returns for the Session and working directory: when to prefer the `ctx_*` tools and, after a compaction, the Session's resume state. The section is absent with `instructions: false`, for a Session on another execution host, and while the engine fails.

#### Token effect

Fixed per Session and directory; it grows after a compaction by the resume state.

#### KV Cache effect

Prefix-stable; the text is read once per Session and directory and read again after a compaction, an upstream version change, or a purge of the directory.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Upstream is licensed under the Elastic License 2.0, which forbids offering it as a hosted service. Upstream's step-finish token counts are not reported, so its `ctx_stats` savings cover only results it stored. `ctx_doctor` checks written for other agent hosts may report not applicable. The CJK fallback covers only results this package replaced, not text indexed with `ctx_index` or `ctx_execute`.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

`tests/context-mode.spec.ts` exercises project selection, approvals and tool results. `tests/project-store.spec.ts` covers isolated worktrees and cleanup. `tests/restricted-runner.spec.ts` checks process isolation. `.github/workflows/fork-context-mode-sync.yml` checks upstream releases.

</details>
