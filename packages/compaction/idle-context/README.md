---
description: "Prompt-cache refreshes and automatic compaction of idle conversations, for users who leave conversations open and for maintainers who follow what is planned for a Session."
kind: "package-reference"
---

# @deepseek-ai/dsh-idle-context

English | [中文](README.zh.md)

## Summary

`dsh-idle-context` acts on a conversation while its user is away. It can repeat the last request shortly before the provider's prompt cache expires, so that the next message still reads the conversation from the cache, and it can compact a conversation that has been idle for some time. Both features are off until a user turns them on, for every model, for one provider, or for one model. The package also tells clients what is planned for a Session. The compaction itself belongs to the backend of the Agent's preset, which is [`dsh-compaction-basic`](../compaction-basic/README.md) in the shipped presets.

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

The shipped `dsh` base mounts the row as `idle-context` with both features off. The Web and Desktop apps edit it from **Settings → Idle context**, which also previews the effect of a rule, and from the **While idle** section of each provider page, both provided by [`dsh-client-ui-compaction`](../../client/ui-compaction/README.md).

### Configure

```yaml
- id: idle-context
  name: '@deepseek-ai/dsh-idle-context'
  config:
    rule:
      compact: true
    providers:
      anthropic:
        rule:
          refresh: true
          refreshFor: 2h
        models:
          claude-haiku-5-5:
            refresh: false
```

| Field | Default | Meaning |
|---|---|---|
| `rule` | `{}` | Rule of every model |
| `providers.<id>.rule` | unset | Rule of every model of one provider |
| `providers.<id>.models.<model>` | unset | Rule of one model |
| `maxRefreshedSessions` | `3` | Refresh only this many of the most recently used Sessions; `0` sets no limit |
| `showStatus` | `true` | Report what is planned to clients, which show it below the message box |
| `requestTimeoutMs` | `60000` | Longest time a refresh may take |
| `retryDelayMs` | `20000` | Time before a failed refresh is sent again |
| `maxAttempts` | `3` | Failures in a row after which refreshes stop until the next answer |
| `checkIntervalMs` | `60000` | Longest time between two looks at the clock |

The first five fields are volatile: an edit reaches the running service without a remount. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-idle-context) lists every accepted field.

### Write a rule

Each field of a rule is taken from the model, else from its provider, else from the rule of every model, else from the default. An empty duration is a choice of its own: it means automatic.

| Field | Default | Meaning |
|---|---|---|
| `refresh` | `false` | Repeat the last request before the cache expires |
| `cacheLifetime` | automatic | How long the provider keeps the cache, from `1m` to `7d`. Automatic uses the lifetime that the provider's settings request |
| `refreshLead` | automatic | How long before the end the refresh is sent, from `5s` to `1d` and at most half of the lifetime. Automatic is 2 minutes, or 1 minute for a lifetime of up to 10 minutes |
| `refreshFor` | automatic | How long after the last answer refreshes are sent, from `1m` to `7d`, or `unlimited`. Automatic stops before the refreshes cost as much as writing the cache again, after 4 hours at the latest |
| `refreshLimit` | `0` | Most refreshes after one answer; `0` sets no number |
| `refreshMinContext` | `20k` | Smallest conversation to refresh |
| `afterMiss` | `stop` | Whether refreshes `stop` or `continue` after one found that the provider had dropped the cache early |
| `compact` | `false` | Compact the conversation after some idle time |
| `compactAfter` | automatic | Idle time before the compaction, from `1m` to `7d`. Automatic waits until shortly before the cache expires, after the last allowed refresh, 20 minutes at least; without refreshes it waits 6 hours at most, and 55 minutes for an unknown lifetime |
| `compactMinContext` | `100k` | Smallest conversation to compact |

A duration is a number with `s`, `m`, `h`, or `d`. A size is a token count of at least 10k such as `100k`, a percentage of the context window from `5%` to `100%`, or `0` for every conversation. Provider and model ids match exactly. The service refuses other values: a refused edit leaves the stored settings unchanged, and a hand-edited file with such a value keeps this entry from activating, with a message that names the field.

### Follow a Session

The `idleContext` Remote namespace serves two methods; [`src/types.ts`](src/types.ts) defines their frames and fields.

| Method | Result |
|---|---|
| `follow(sessionId)` | A stream with the current status and each change. A frame is `none` while the Session works, was not used since the Host started, or has neither feature turned on |
| `refreshNow(sessionId)` | Refreshes the cache at once, also when refreshes are off, and answers `refreshed`, `cache-lost`, `failed`, or `unavailable` |

Times in a status are Host times; each frame carries the Host's clock, so that a client can count down with its own.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The service keeps the request of each answered loop step in memory and sends the same object again with `maxTokens: 1` and the purpose `cache-refresh`. A copy rebuilt from the Session log could differ in one byte and miss the cache. An adapter must not change anything before the end of the prompt for that purpose; `dsh-llm-pi-ai` also turns off response continuation for it. A refresh that reads less than half of its prompt from the cache counts as lost. The reply is dropped, and nothing is written to the Session.

`planIdle` in the client-safe entry [`./plan`](src/plan.ts) decides from the rule, the model's facts, and the progress since the last answer when the next step is due. The service and the preview on the settings page both use it. One unreferenced timer waits for the earliest step of all Sessions, `checkIntervalMs` at most. When a step is found late by more than two intervals, the computer slept: an expired cache is not refreshed, and a compaction waits for up to 20 more minutes, because the user may just have come back.

A compaction is requested through the agent-scoped waterfall `idle-context/compact`, so the backend of the Agent's preset runs it with the user's compaction preferences. A backend that does not listen leaves the default, `null`. The session controller asks `pending(sessionId)` before it releases an idle Agent and keeps the Agent while a step is planned.

New work in a Session aborts a running refresh at once, and the next answer starts the plan over. Conversations of subagents are left out.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, the service, its timer, and its Remote methods |
| [`src/plan.ts`](src/plan.ts) | Durations, rule defaults and levels, and the plan of an idle Session |
| [`src/settings.ts`](src/settings.ts) | Checks of the stored values, and the rule of one model |
| [`src/sessions.ts`](src/sessions.ts) | What is known about each Session, and the status made from it |
| [`src/feed.ts`](src/feed.ts) | Wakes the followers of a Session |
| [`src/types.ts`](src/types.ts) | Types shared with clients |
| — | No runtime invariant companion is published; the rules are the Loader's Config, and the plan is a disposable view of the last request. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Compaction subsystem reference](../../../docs/subsystems/compaction.md) — the compaction service, its results, and its events.
- [Compaction backend](../compaction-basic/README.md) — how a compaction runs.
- [Settings page and countdown](../../client/ui-compaction/README.md) — the client side of these rules.
- [pi-ai adapter](../../llm/llm-pi-ai/README.md) — the cache lifetime of each provider.

-----

<a id="model-experience"></a>
## Model Experience

### Idle requests

#### What the model sees

Nothing with both features off. A refresh shows the model exactly the last request again and asks for one token (`maxTokens: 1`), which no one reads. An idle compaction replaces older history with a summary, as any other compaction does.

#### Token effect

A refresh is billed as one cached read of the whole conversation and one output token. An idle compaction costs one summary request and makes later requests smaller.

#### KV Cache effect

Refreshing exists to keep the cache: each read starts its lifetime over at providers that count from the last use. A compaction ends the reuse of the replaced history; by default it runs while that history can still be read from the cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only while the Host runs** — a Session is covered after its first answer in the running process. After a restart, or while the computer sleeps, nothing is refreshed or compacted.
- **A lifetime must be known** — an endpoint without a published cache lifetime needs `cacheLifetime`, or its conversations are not refreshed.
- **Token-budget reasoning cannot be refreshed** — for older Claude models with a fixed reasoning budget, the shorter output cap would change the request and miss the cache, so refreshes skip them while they reason.
- **Costs are not metered** — refreshes appear in the status of the Session, not in its token usage.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
