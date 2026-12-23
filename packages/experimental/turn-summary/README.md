---
description: "Records a structured status after each turn, for maintainers composing Session lists and notifications."
kind: "package-reference"
---

# @deepseek-ai/dsh-turn-summary

English | [中文](README.zh.md)

## Summary

`dsh-turn-summary` records what state a Session is in after each turn: working, completed, needs action, error, or aborted, with a short detail and the latest action. It derives the status from the log, and can ask a model when a completed turn is ambiguous. No shipped bundle loads this package.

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

Load the plugin after the Agent and Session services:

```yaml
- id: turn-summary
  name: '@deepseek-ai/dsh-turn-summary'
```

| Field | Default | Effect |
|---|---|---|
| `useLlmFallback` | `false` | Asks a model about ambiguous completed turns |
| `provider`, `model` | Session route | Route of that model call |
| `maxTokens` | `180` | Output limit of that model call |

Read the latest status from the `turnSummary` Session projection.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each Session counts its turns. A summary that finishes after a newer turn started is discarded, so an old status never replaces a new one. The plugin stores the status as a `plugin:turn-summary/entry` record.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, status rules, optional model call, record, and projection |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tool-use summary](../tool-use-summary/README.md) — labels for the tool batches inside a turn.
- [Prompt suggestion](../prompt-suggestion/README.md) — the predicted next prompt.

-----

<a id="model-experience"></a>
## Model Experience

### Status request

#### What the model sees

Nothing by default. With `useLlmFallback`, a separate request describes one ambiguous turn and asks for JSON. The status never enters the conversation.

#### Token effect

None by default. With `useLlmFallback`, one small request per ambiguous turn with at most `maxTokens` output tokens.

#### KV Cache effect

None. The request does not share the conversation prefix.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **No bundled surface** — a client must render the status itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above and the package code.

- An answer outside the five statuses is ignored.

</details>
