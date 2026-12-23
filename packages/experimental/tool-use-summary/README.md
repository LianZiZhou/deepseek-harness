---
description: "Records a one-line summary for each settled batch of tool calls, for maintainers composing transcript surfaces."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-use-summary

English | [中文](README.zh.md)

## Summary

`dsh-tool-use-summary` writes a short label for every finished batch of tool calls and keeps it in the Session log. A label comes from the tool names and results, or optionally from a small model call. The next model step never waits for it. No shipped bundle loads this package.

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

Load the plugin after the tool and Session services:

```yaml
- id: tool-use-summary
  name: '@deepseek-ai/dsh-tool-use-summary'
```

| Field | Default | Effect |
|---|---|---|
| `useLlm` | `false` | Asks a model for the label instead of deriving it |
| `provider`, `model` | Session route | Route of that model call |
| `maxTokens` | `60` | Output limit of that model call |
| `maxSummaryChars` | `96` | Longest label |

Read the labels from the `toolUseSummaries` Session projection.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin listens to `tools/post-batch`, delegates at once, and appends a `plugin:tool-use-summary/batch` record when the label is ready.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, label derivation, optional model call, record, and projection |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tools package](../../core/tools/README.md) — the batch event that starts a summary.
- [Turn summary](../turn-summary/README.md) — the status recorded after a turn.

-----

<a id="model-experience"></a>
## Model Experience

### Summary request

#### What the model sees

Nothing by default. With `useLlm`, a separate request holds the calls and results of one batch. The label never enters the conversation.

#### Token effect

None by default. With `useLlm`, one small request per batch with at most `maxTokens` output tokens.

#### KV Cache effect

None. The request does not share the conversation prefix.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **No bundled surface** — a client must render the labels itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above and the package code.

- A failed model call falls back to the derived label.

</details>
