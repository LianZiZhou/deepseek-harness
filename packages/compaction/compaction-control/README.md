---
description: "User preferences for context compaction and its live progress, for users choosing the summary model, prompt, and compact-at sizes, and for maintainers who follow a running compaction."
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-control

English | [中文](README.zh.md)

## Summary

`dsh-compaction-control` holds what a person decides about context compaction: which model writes the summary, which prompt it gets, at which context size each provider or model compacts, what a compaction keeps word for word, and how the conversation shows a running compaction. It also reports the progress of a running compaction, including the summary text and the tokens in and out, to any client that follows a Session. The compaction itself belongs to [`dsh-compaction-basic`](../compaction-basic/README.md), which reads these preferences for each compaction, so a change applies to the next one without a restart.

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

The shipped `dsh` base mounts the row as `compaction-control` without a choice in any preference, so compaction works as its backend is configured until a person chooses otherwise. The Web and Desktop apps edit it from **Settings → Context compaction** and from the **Automatic compaction** section of each provider page, both provided by [`dsh-client-ui-compaction`](../../client/ui-compaction/README.md).

### Configure

```yaml
- id: compaction-control
  name: '@deepseek-ai/dsh-compaction-control'
  config:
    summaryProvider: deepseek-official
    summaryModel: deepseek-v4-flash
    compactAt: 80%
    providers:
      openai:
        compactAt: 200k
        models:
          gpt-6-luna: 128k
```

| Field | Default | Meaning |
|---|---|---|
| `summaryProvider`, `summaryModel` | `''` | Exact provider and model ids of the model that writes summaries. Set both, or neither to use the conversation's own model |
| `summaryEffort` | `''` | Reasoning effort of that model; empty uses its default |
| `summaryFallback` | `true` | Repeat a summary that failed on that model with the conversation's own model |
| `prompt` | `''` | Replaces the shipped guidance on what a summary keeps; empty keeps the shipped text |
| `compactAt` | `''` | Compact-at size of every model without a more specific one. No size, not even a token count, has an effect on a model without a declared context window |
| `providers.<id>.compactAt` | unset | Compact-at size of every model of one provider |
| `providers.<id>.models.<model>` | unset | Compact-at size of one model |
| `keepRecent` | `standard` | Newest messages and tool calls that a checkpoint repeats after the summary: `none`, `less` (a quarter), or `standard` |
| `keepUserMessages` | `standard` | Earlier words of the user that a checkpoint repeats: `less` (a quarter), `standard`, or `more` (twice) |
| `background` | `true` | Write the summary in the background shortly before the compact-at size, where the backend is configured to; `false` always waits for it |
| `trimToolResults` | `true` | Shorten old tool results first and summarize only when that frees too little; `false` summarizes at once |
| `display` | `stream` | What the conversation shows during a compaction: `stream`, `meter`, `bar`, `steps`, `outline`, `fold`, or `line` |
| `maxPromptLength` | `20000` | Most characters of `prompt` |
| `progressFlushMs` | `80` | Longest time in milliseconds that streamed text waits to be sent together with later text |

All fields except the last two are volatile: an edit reaches the running service without a remount. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-compaction-control) lists every accepted field.

### Choose a compact-at size

A compact-at size is a token count of at least 10k, written as `272k`, `1.5m`, or `200000`, or a percentage of the model's context window from `5%` to `100%`. `k` and `m` are decimal. An empty value makes no choice. The size of the model applies first, then the size of its provider, then the global one; without any of them the backend's own threshold decides. A percentage that comes to less than 10k tokens counts as 10k. A size larger than the model can use is lowered to the largest size at which a reply and a complete summary request still fit. A request can exceed a small size when the system prompt, the tools, and unread tool results fill most of it ([details](../compaction-basic/README.md#room-for-the-history)). When compactions at a size keep failing or free too little, the backend pauses that size and compacts at a larger one ([details](../compaction-basic/README.md#apply-user-preferences)).

A provider id is the route id that requests carry, such as `deepseek-official`; the accounts of one provider share it. Provider and model ids match exactly. A model id can contain `/`, `.`, or `:` and stays one key.

### Balance what stays against cost and waiting

These four settings affect both cost and what the model can use after compaction. The defaults are a starting point, not a cost guarantee.

| Field | What the other choices change |
|---|---|
| `keepRecent` | Less leaves more room after each compaction, so compactions are rarer and each step costs less, but the model knows its last steps only through the summary |
| `keepUserMessages` | More keeps instructions and corrections in the user's own words for longer and takes that room from the history; less does the opposite |
| `background` | Off never spends a request on a summary that is not used and lets the summary read the newest messages, but the conversation stands still while it is written |
| `trimToolResults` | Off keeps every tool result whole until a summary replaces it and roughly doubles the number of summaries |

### Fix a rejected value

The service refuses values it cannot apply: a summary model without its provider or the reverse, a prompt over `maxPromptLength`, and a text that is not a compact-at size. A refused edit leaves the stored settings unchanged, and the writer receives `settings/rejected` with a message that names the field. When a hand-edited `cordis.patch.yml` holds such a value at startup, this entry does not activate, the launch prints a warning that names the field, and compaction runs with its backend's own configuration until the file is corrected.

### Follow a compaction

The `compactionControl` Remote namespace serves two methods; [`src/types.ts`](src/types.ts) defines their frames and fields.

| Method | Result |
|---|---|
| `follow(sessionId)` | A stream that stays open between compactions. Its first frame is `idle` or a `snapshot` of the running compaction. Each new run then opens with a `snapshot`, and each `delta` carries the complete status and the text to append |
| `describeProvider(provider)` | The context window, reserved output, deployed threshold before user overrides, and largest usable compact-at size of each model of a provider |

The status names the trigger, the stage and when each stage began, the summary request with its attempt number, and the token counts. Output tokens are estimated while text arrives; `usage.exact` turns `true` when the response is complete and the provider reported its use. A `delta` with `restarted` voids the earlier text, because another request replaced the one that wrote it. A client that reads slowly receives everything it missed in one frame.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ctx.compactionControl` implements the `CompactionControl` interface of [`dsh-compaction`](../compaction/README.md). A backend reads it with `ctx.get('compactionControl')` when it plans a compaction and runs without it. The service lives in the root realm, which the isolated `compaction` realm of an Agent preset can read.

The Loader's `internal/config` waterfall runs before an edit is stored. The service checks its own candidate Config there, after the schema parsed it, with the function its constructor uses.

Backends emit `compaction/progress` in their preset's realm; the service listens globally and folds the updates of each Session into one run. Followers hold references to runs instead of queued frames, so memory is bounded by the text of the running compaction whatever the number and speed of the followers. A change of stage, a new request, and the end of a run are sent at once; text and usage wait at most `progressFlushMs` on one timer per run, and no timer runs while nobody follows. A finished run is released once each follower received its last frame. Disposing the Session drops its run and sends `idle`; disposing the plugin ends every stream. Elapsed times come from a monotonic clock.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, the service, and its Remote methods |
| [`src/settings.ts`](src/settings.ts) | Checks of the stored values, and the preferences they mean |
| [`src/run.ts`](src/run.ts) | Folds the updates of one compaction into its status and text |
| [`src/feed.ts`](src/feed.ts) | Runs by Session, frame merging, and stream lifetime |
| [`src/models.ts`](src/models.ts) | Compaction sizes of a provider's models |
| [`src/types.ts`](src/types.ts) | Types shared with clients |
| — | No runtime invariant companion is published; the preferences are the Loader's Config, and progress is a disposable view of events the backend owns. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Compaction subsystem reference](../../../docs/subsystems/compaction.md) — the compaction service, its results, and its events.
- [Compaction backend](../compaction-basic/README.md) — when a compaction starts and how its summary is requested.
- [Settings page and progress card](../../client/ui-compaction/README.md) — the client side of these preferences and of the progress stream.
- [Settings forms](../../settings/settings/README.md) — how an edit reaches this entry's Config.

-----

<a id="model-experience"></a>
## Model Experience

### Summary preferences

#### What the model sees

Nothing with the shipped defaults. A `prompt` takes the place of the shipped guidance in the final user message of each summary request; the backend still appends its fixed rules on the output. The model that writes the summary is the chosen one, and the conversation's model later reads that summary as its checkpoint. Progress and the display choice never reach a model.

#### Token effect

A longer `prompt` is paid once per summary request. A smaller compact-at size compacts earlier, which makes conversation requests smaller and summaries more frequent; a larger one does the reverse.

#### KV Cache effect

A summary by the conversation's own model repeats the conversation as its prefix and can reuse that cache; another provider or model cannot. Each compaction rewrites the history that follows the system prompt, so an earlier compact-at size also ends the reuse of that history earlier.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Progress is live only** — a client that starts to follow after a compaction ended receives `idle`; the finished checkpoint is in the Session log.
- **Provider sizes assume the shipped policy** — `describeProvider` derives its thresholds from the shipped ratio and headroom, so a profile that configures the backend differently sees sizes that differ from the ones in effect. The `thresholdTokens` of a running compaction comes from the backend.
- **The summary model is not checked when it is saved** — a model that no longer exists fails at the next compaction, where `summaryFallback` decides what happens.
- **The shared auxiliary model does not apply to compaction** — the choice in [`dsh-auxiliary-model`](../../llm/auxiliary-model/README.md) covers titles, translation, Timeline reports, and Auto review. A summary follows the conversation's model unless a summary model is set here, because only that model can read the history from its prompt cache.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
