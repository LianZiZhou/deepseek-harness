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

`ctx_execute`, `ctx_batch`, and `ctx_index` with a `url` run on this computer outside the DSH sandbox. While the Session's sandbox policy is not `danger-full-access`, each call asks for approval and the reason names the sandbox mode. `ctx_upgrade` is not registered, because the npm dependency owns the version. A Session whose working directory is on another execution host is not intercepted, and its `ctx_*` calls fail with `CONTEXT_MODE_NO_WORKSPACE`.

`status()` returns the upstream version, `storageDir`, and per working directory the number of replaced results with their original and pointer bytes. `report({ directory, kind })` returns upstream's `ctx_stats` or `ctx_doctor` text, and `purge({ directory })` deletes the directory's stores. A directory the status does not list is rejected with `contextMode/unknown-workspace`, and an engine failure with `contextMode/unavailable`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Worker holds one upstream instance per Session id and working directory, so `ctx_resume` and the session journal see the DSH Session id and each project keeps its own store. The environment the Worker receives drops `CLAUDE_PROJECT_DIR`, `CLAUDE_PID` and `CLAUDE_CODE_SESSION_ID` and sets `CONTEXT_MODE_DATA_DIR` and `CTX_REPLACE_TRIGGER_BYTES`. Messages between the Host and the Worker are validated with zod on both sides.

The `tools/post-execute` listener runs inside spill-policy, so it sees the tool's own text before a spill. It replaces a result only when no earlier policy rewrote it, the content is text only, and the call is a direct Agent call on this Host. User prompts reach upstream from `agent/pre-step`; `compaction/start` is forwarded, and a successful `compaction/end` or `agent/disposed` closes the Session's instances so the next instance's instructions carry the resume state.

Upstream's FTS5 trigram index cannot match a query of two CJK characters inside a longer CJK run. `dsh-context-mode.db` in `storageDir` (SQLite, `user_version` 1) keeps every CJK line of a replaced result, at most 400 characters each, and the per-directory totals. When `ctx_search` answers "No hits" for a query with CJK text, the Worker answers from that table by substring match.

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

`ctx_execute`, `ctx_batch`, `ctx_index`, `ctx_search`, `ctx_resume`, `ctx_stats`, `ctx_doctor` and `ctx_purge` with the names, descriptions and JSON schemas of the installed upstream version. `executionTools: false` leaves out `ctx_execute` and `ctx_batch`.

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

`tests/context-mode.spec.ts` runs the real upstream package in the Worker: replacement and search, the CJK fallback, one store per working directory, resume by DSH Session id, the withheld tools, approval outside the sandbox, the system-prompt section, the Remote methods, and unloading. `.github/workflows/fork-context-mode-sync.yml` updates the dependency when npm publishes a new version and these tests pass.

</details>
