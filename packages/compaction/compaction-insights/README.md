---
description: "Scores and compact-at sizes computed from the user's own requests, for users who tune context compaction and for maintainers who show or extend the figures."
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-insights

English | [中文](README.zh.md)

## Summary

`dsh-compaction-insights` measures how well a person's own conversations use the context window. It records the token counts of each request in a Session projection, and computes three things for each model in the background: a score of 100, the price of the same requests with other compact-at sizes, and what earlier compactions did. The settings page for context compaction shows the figures, with a button that applies a cheaper size. The package also owns the estimate and the published model prices that the page uses for its previews. It keeps no conversation text and sends nothing.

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

The shipped `dsh` base mounts the row as `compaction-insights`. The figures appear under **Settings → Context compaction → Your usage**, provided by [`dsh-client-ui-compaction`](../../client/ui-compaction/README.md). Remove the row from a profile to stop the calculation; the section then disappears.

### Configure

```yaml
- id: compaction-insights
  name: '@deepseek-ai/dsh-compaction-insights'
  config:
    historyDays: 30
    refreshMinutes: 60
    minRequests: 50
    backfillSessions: 20
```

| Field | Default | Meaning |
|---|---|---|
| `historyDays` | `30` | Sessions whose newest request is at most this many days old count |
| `refreshMinutes` | `60` | Minutes between two calculations in the background, at most a day |
| `minRequests` | `50` | Requests to one model from which its score and its sizes are given; with fewer, the page shows the plain counts |
| `backfillSessions` | `20` | Most Sessions from the time before this plugin whose logs one calculation reads; `0` reads none |

<a id="read-the-score"></a>
### Read the score

The score adds up the parts that apply and is scaled to 100. Each part falls evenly from all of its points to none.

| Part | Points | Measures | All points | No points |
|---|---|---|---|---|
| `cache` | 35 | Share of the input that the provider read from its prompt cache. Left out when the provider does not report it | 90% | 0% |
| `start` | 25 | Middle value of the first request's size, against the window. Left out when every Session continues an earlier one | 5% | 30% |
| `pace` | 20 | Tokens by which one request makes the context grow, against the window | 1% | 6% |
| `size` | 20 | Price of the size in use against the cheapest size worth changing to | the same | half more |

### Read the sizes

The package repeats the recorded requests in a calculation with each size in a list: how large every request would have been, where compactions would have started, and what the model reads again after each. It uses the same estimate as the settings page's preview, with the user's own growth, first requests, and compaction results instead of a typical task. The published prices of [`src/model-advice.ts`](src/model-advice.ts) decide what cached input and long requests cost.

A better size is the largest one within 5% of the lowest price, and is offered only when it costs at least 5% less than the size in use. Two limits keep the advice from trading memory for price: a size below which fewer than 20 requests fit between two compactions is never offered, and neither is one above the shipped default, because models find less in a longer context.

### What is kept, and where

The Session projection keeps token counts, the time of the newest request, the provider and model ids, and the number, sizes, and duration of compactions. It holds at most 128 numbers for the growth of one Session. The projection cache stores it with the other Session states in the DSH home. The computed figures stay in memory. No message, tool result, title, or path is read into either, and nothing leaves the Host except the figures that a connected client asks for.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ctx.compactionInsights` serves two Remote methods. `read()` returns the newest result and computes the first one from the states that are available without reading a log. `refresh()` first reads up to `backfillSessions` logs that no stored state covers, newest Session first and one at a time, and then computes everything again; calls during a calculation share its result. The timer calls `refresh()`. A log that cannot be read is left out until the next start. Sessions of subagents and side conversations are left out, and so is history that a Session inherited from another one.

The calculation yields to the event loop after each size and each log. The size in use comes from `ctx.compactionControl` when it is mounted, in the order that compaction itself applies.

After 128 entries the projection adds each pair of growth entries together, so a long Session keeps its course with fewer, longer steps. A request that is smaller than the one before, uses another model, or follows a compaction adds no growth. The growth of the first five requests after a compaction is counted separately, because it holds what the model reads again.

`estimateRun` follows the shipped engine's rules. For the settings page's preview it runs a typical task with fixed token counts per step; the counts were fitted to runs of the engine over a simulated provider, and the mean cost error of those runs is about 5%. `model-advice.ts` is the one place that names models, prices, and sources; update `ADVICE_CHECKED` with them. It lists models whose vendors publish a price for cached input; a row is no endorsement, and the order has no meaning beyond longer names first.

The idea of a context score and of repeating one's own requests with other sizes comes from [magpie](https://github.com/yetone/magpie) (MIT); this implementation shares no code with it.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, the service, its Remote methods, the timer, and the older logs |
| [`src/history.ts`](src/history.ts) | The Session projection of token counts |
| [`src/insights.ts`](src/insights.ts) | Score, compared sizes, and the better size of one model |
| [`src/estimate.ts`](src/estimate.ts) | Client-safe calculation of a task under one compaction plan |
| [`src/model-advice.ts`](src/model-advice.ts) | Client-safe table of published prices and measured accuracy by model |
| [`src/types.ts`](src/types.ts) | Types shared with clients |
| — | No runtime invariant companion is published; the figures are recomputed from Session states and own no lifecycle. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Compaction preferences](../compaction-control/README.md) — where the size in use is stored.
- [Compaction backend](../compaction-basic/README.md) — what the estimate follows: when a compaction starts and what it keeps.
- [Settings page](../../client/ui-compaction/README.md) — how the figures are shown.
- [Session projection subsystem](../../../docs/subsystems/session-projection.md) — how the token counts are stored and read again.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package reads token counts of finished requests and registers nothing model-facing; a size changes only when the user applies one in the settings.

#### KV Cache effect

None; the package never assembles or sends provider requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Prices are relative estimates** — only input and summaries count, so an answer's output is left out, and a provider's discounts or subscription limits are unknown. The figures rank sizes; they are not a bill.
- **The course of the requests is assumed to stay the same** — another size could make a model take other steps, which no calculation from past requests can show.
- **Counts of provider requests outside the loop are missing** — titles, translations, and other auxiliary requests are not part of a Session's requests.
- **Token counts can lag behind a crash** — a stored state follows at the end of each turn; after a crash inside a turn the next resume folds the rest of the log.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
