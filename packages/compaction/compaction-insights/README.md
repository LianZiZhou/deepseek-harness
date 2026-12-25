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
| `minRequests` | `50` | Requests to one provider and model from which its score and its sizes are given; with fewer, the page shows the plain counts |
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

The estimate replays request growth, starting sizes and rereads for each provider and model. When the provider reports cache hits, each history’s observed share of reusable input adjusts the price of repeated input. Missing reports count neither as hits nor as misses. The comparison includes the current size, the largest available size, and the deployed default and 256K, 400K and 800K where they fit.

Any two consecutive summaries in a simulated conversation must be at least 20 requests apart. A trim alone is not a summary. Larger sizes than the default can qualify, but only the first size above the simulated uncompressed peak is eligible beyond that peak. Of the sizes within 5% of the lowest eligible cost, the largest is suggested only if it saves more than 5% over the current size. With no eligible size there is no lower bound or suggestion.

### What is kept, and where

Each Session keeps counts for its eight most recently used provider and model pairs. For each pair the projection stores its last request time, up to 128 growth entries, and compaction counts, sizes and durations. The time filter checks the last request of each pair and includes all retained counts of qualifying pairs. The projection cache lives in DSH home; calculated results stay in memory. The projection stores no text, tool results, titles or paths. Only connected clients requesting the figures receive them.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`ctx.compactionInsights` serves two Remote methods. `read()` returns the newest result and computes the first one from the states that are available without reading a log. `refresh()` first reads up to `backfillSessions` logs that no stored state covers, newest Session first and one at a time, and then computes everything again; calls during a calculation share its result. The timer calls `refresh()`. A log that cannot be read is left out until the next start. Sessions of subagents and side conversations are left out, and so is history that a Session inherited from another one.

The calculation yields to the event loop after each size and each log. The size in use comes from `ctx.compactionControl` when it is mounted, in the order that compaction itself applies.

The projection merges adjacent growth entries in pairs when it reaches its limit. It counts requests but not growth across model switches, decreases or a compaction. It tracks growth in the first five requests after a compaction separately to estimate rereads. The preceding main request identifies which model owns the compaction, even if another model writes the summary.

`estimateRun` uses the same retention budgets as the default engine. The settings preview uses a synthetic task; the usage page replays observed growth. [`model-advice.ts`](src/model-advice.ts) matches specific versions. Check the linked sources and update `ADVICE_CHECKED` together. Cache price references include [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing), [Kimi](https://platform.kimi.ai/docs/guide/context-caching), [BigModel](https://docs.bigmodel.cn/cn/guide/start/pricing), [Z.ai](https://docs.z.ai/guides/overview/pricing).

Tool defaults are comparison points, not universal optima. With window `W`, Gemini CLI uses 50%, Codex at most 90%, and Kimi Code and Qwen Code normally use the smaller of 85% and `W` less 50,000 and 33,000 tokens respectively. Claude Code’s automatic mode and opt-in Messages API compaction have separate triggers. A vendor’s window example is read-only. DSH estimates a trigger at 80% of the smaller of that window and the actual one. A trigger above the local limit becomes a DSH estimate at 90% of the limit.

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

- **Costs are relative estimates** — The calculation includes input and summaries, not reply output or subscription discounts. A price step applies to a request, not a compaction threshold. The suggested price margin cannot prevent one large step from crossing it.
- **The course of the requests is assumed to stay the same** — another size could make a model take other steps, which no calculation from past requests can show.
- **Counts of provider requests outside the loop are missing** — titles, translations, and other auxiliary requests are not part of a Session's requests.
- **Token counts can lag behind a crash** — a stored state follows at the end of each turn; after a crash inside a turn the next resume folds the rest of the log.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
