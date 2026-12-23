---
description: "Predicts the user's next prompt after a completed turn, for maintainers composing suggestion surfaces."
kind: "package-reference"
---

# @deepseek-ai/dsh-prompt-suggestion

English | [中文](README.zh.md)

## Summary

`dsh-prompt-suggestion` asks the model for one short prompt that the user is likely to send next, right after a turn completes. It reuses the conversation prefix that the provider has cached, filters the answer, and publishes it through `ctx.promptSuggestion`. No shipped bundle loads it.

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

Load the plugin after the Agent and LLM services:

```yaml
- id: prompt-suggestion
  name: '@deepseek-ai/dsh-prompt-suggestion'
```

| Field | Default | Effect |
|---|---|---|
| `enabled` | `true` | Predicts a prompt after each completed turn |
| `warmCacheWindowMs` | `300000` | Longest idle time after which the provider cache still counts as warm |
| `maxUnusedStreak` | `3` | Ignored suggestions in a row before a pause |
| `backoffTurns` | `3` | Completed turns skipped during a pause |
| `maxTokens` | `48` | Output limit of the prediction |

Listen to `prompt-suggestion/updated` for each new or cleared suggestion.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin repeats the last request with a trailing instruction. It stops the call when the model starts a tool call, and drops an answer that fails a rule in the filter.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, request, cache window, and pause after ignored suggestions |
| [`src/filter.ts`](src/filter.ts) | Rules that reject unusable suggestions |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [LLM package](../../llm/llm/README.md) — the request purposes that auxiliary calls declare.
- [Turn summary](../turn-summary/README.md) — the status recorded after a turn.

-----

<a id="model-experience"></a>
## Model Experience

### Prediction request

#### What the model sees

The logged conversation followed by one instruction to predict the next user prompt. The answer never enters the conversation.

#### Token effect

One extra request per completed turn, mostly cached input, with at most `maxTokens` output tokens.

#### KV Cache effect

The request extends the existing prefix, so the conversation's next request still finds its cache.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **No bundled surface** — a client must render the suggestion itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above and the package code.

- The filter rules are independent of the model that answers.

</details>
