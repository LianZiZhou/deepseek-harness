---
description: "Automatic conversation condensation for deployments choosing, tuning, or debugging how older history is summarized as token pressure builds."
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-basic

English | [中文](README.zh.md)

## Summary

This package keeps long agent conversations working near the model's context limit. As token pressure builds, it replaces the history the model has already answered with one checkpoint: a summary, what the user said word for word, the newest messages, and the location of a file with everything else. Optionally, the newest messages follow the checkpoint unchanged. After a context-overflow error, it condenses and retries. You can also request condensation with `/compact`. Condensation uses one extra model request. It cannot reduce the system prompt, tools, session prefix, or input that no response has answered yet.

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

Mount this package to get automatic conversation condensation in a composition that already provides an LLM, session storage, and token measurement. The shipped `dsh` base enables it by default; mount it explicitly to control when condensation starts.

### What you get

With the default settings you get five behaviors: automatic condensation as the conversation grows toward the model's context limit; recovery after a confirmed context-overflow error, where the conversation condenses and the request retries; a condensation and a new request when a reply stops at the output cap that `LlmRuntime` lowered for a request that nearly fills the context window; on-demand condensation through the `/compact` command; and — when the pruner is mounted — trimming of older oversized tool outputs when that alone frees enough room.

### Smallest working composition

Mount session storage, token measurement, the optional pruner, this backend, and optionally the on-demand command:

```yaml
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-token-meter'
- name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-command-compact'
```

You can verify success by watching the conversation continue past the point where it would otherwise overflow, and by running `/compact` for an immediate condensation. If the composition lacks an LLM, session storage, session projections, or token measurement, the plugin fails to load. One backend can serve models with different context sizes; give each route its own threshold and quoted-dialogue budget with a per-model override:

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.8
    quoteRatio: 0.16
    modelPolicies:
      - provider: local
        model: small-context
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 4096
        quoteTokens: 2048
```

<a id="tuning-when-condensation-starts"></a>
### Tuning when condensation starts

All settings are optional. With context window `W` and effective request output cap `O`, the default trigger is `floor(min(W × 0.8, (W − O) × 0.9, L, 256,000))`, where `L` is the largest request beside which a reply and a complete summary request still fit. A model with a 1,000,000-token window has a threshold of 256,000 tokens, one with 200,000 tokens and an output cap of 32,000 at 151,200, and one with 128,000 and 8,000 at 90,154. A model where the last three come to less than 40,000 tokens, such as one with 64,000 and 8,000, does not compact under pressure by default, because it would request a summary every few steps; its history is compacted when a request no longer fits. A checkpoint repeats earlier user messages up to `min(16,384, floor(W × 0.16))` tokens and quotes recent dialogue up to `min(32,768, floor(W × 0.16))` tokens; with `retainTail: true` the backend keeps original messages after the checkpoint using the `retainRatio` budget below. The table below lists every setting; the generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-compaction-basic) also includes their types.

| Field | Default | Meaning |
|---|---|---|
| `thresholdRatio` | `0.8` | Window fraction at which condensation starts at the latest. |
| `thresholdCapTokens` | `256000`, or none where `thresholdRatio` or `headroomTokens` is set | Positive upper bound on the pressure threshold. Fixed input can delay compaction beyond it. |
| `headroomTokens` | unset | Tokens kept free beyond the routed output reservation: the trigger is at most `W − O − headroomTokens`, in place of the two limits that follow from `W − O` and `L`; a non-negative integer. |
| `retainTail` | `false` | Form recent conversation takes after a compaction: `false` records the newest messages and tool calls in the checkpoint as text; `true` keeps the newest messages after the checkpoint as original messages and quotes nothing. |
| `retainRatio` | `0.16` | With `retainTail`, a fraction of `min(W − O, thresholdCapTokens / thresholdRatio)` before scaling for a smaller user choice; mutually exclusive with `retainTokens`. |
| `retainTokens` | — | Under `retainTail`: absolute budget of the kept messages; mutually exclusive with `retainRatio` and must be below the resolved threshold. `0` keeps none. |
| `quoteRatio` | `0.16` | Cap on the recent dialogue a checkpoint quotes, and separately on the earlier user messages it repeats, as a fraction of `W`; a number in `(0, 1]`. The smaller of this and `quoteTokens` or `userMessageTokens` applies. |
| `quoteTokens` | `32768` | Without `retainTail`: absolute cap on that dialogue; a non-negative integer. `0` omits the quoted dialogue. |
| `userMessageTokens` | `16384` | Absolute cap on the earlier user messages, answers to questions included, that a checkpoint repeats word for word; a non-negative integer. `0` repeats none. |
| `quoteBeforeSummary` | `false` | Without `retainTail`: `true` places the quoted dialogue before the summary instead of after it. |
| `includeFailedToolCalls` | `true` | Without `retainTail`: `true` quotes a tool call whose result is an error, with that result as `[Tool error]`; `false` leaves the call and its result out. |
| `summarizationProvider` | `''` | Set together with `summarizationModel`; an empty pair uses the model that produced the latest assistant message, then the latest routed request target, then the `AgentOptions` pair. |
| `summarizationModel` | `''` | Set together with `summarizationProvider`; an empty pair uses the model that produced the latest assistant message, then the latest routed request target, then the `AgentOptions` pair. |
| `maxTokens` | `headroomTokens` where set, else `65536` | Positive summary output cap, including any provider-counted reasoning tokens. Explicit per-model caps override explicit global caps; otherwise the cap follows the resolved headroom. |
| `minSummaryTokens` | `min(16384, maxTokens)` | Smallest output cap a summary request is sent with; a positive integer at most `maxTokens`. When the request's input leaves less than this in the summary model's context window, the request is made smaller instead of sent. |
| `maxSummaryOmissions` | `3` | Most times one condensation drops its oldest messages from a summary request that did not fit; a non-negative integer. `0` never drops. |
| `summaryToolResultLimits` | `{ thresholdChars: 2048, headChars: 1536, tailChars: 448 }` | Budgets for cutting the middle of long tool arguments and results in the recent messages a checkpoint records, and of long tool results in a summary request that did not fit, with the meaning of the [pruner's settings](../compaction-tool-result-pruner/README.md). A value may set any of the three; the others inherit, and the merged head, 39-character cut marker, and tail must fit `thresholdChars`. |
| `maxPressureFailures` | `3` | Consecutive failed automatic condensations on one model after which steps stop requesting summaries; a positive integer. |
| `maxOverflowRetries` | `1` | Maximum retries after a confirmed context-window overflow; `0` disables recovery only. |
| `maxConsecutiveFailures` | `3` | Consecutive failed automatic condensations in one session, on any model, after which steps stop requesting summaries; `0` disables this limit. |
| `rapidRefillTurnWindow` | `3` | A condensation fewer than this many turns after the previous one counts as a rapid refill, unless it leaves [enough room](#room-for-the-history). |
| `maxRapidRefills` | `3` | Consecutive rapid refills after which steps stop requesting summaries; `0` disables this limit. |
| `enablePrecompute` | `false` | `true` requests a summary in the background before the threshold is reached, so the condensation that follows waits less. |
| `precomputeThresholdRatio` | `0.7` | A background summary starts at `precomputeThresholdRatio / 0.8` of the threshold, at most at the threshold itself; later when [condensation itself starts later](#room-for-the-history). |
| `idlePrecomputeDelayMs` | `30000` | Idle time in milliseconds before a background summary is considered; `0` disables this trigger. |
| `cacheExpiryPrecomputeMs` | `300000` | The same for a second, later check, timed to a provider's prompt-cache expiry; `0` disables it. |
| `userReplyTools` | `['ask_user_question', 'exit_plan_mode']` | Tools whose result is the user's own answer; a checkpoint repeats the call and its result like a user message. |
| `saveRecord` | `true` | Save the messages each checkpoint replaces through `ctx.spillStore`, when one is loaded, and name the copy in the checkpoint. Set `false` for agents without a tool that can read it. |
| `modelPolicies` | `[]` | Exact `{ provider, model, ...partialPolicy }` overrides for individual model routes. |
| `auto` | `true` | Enable automatic condensation and overflow recovery; set `false` for manual-only operation. |

Misconfiguration fails fast: unknown settings, duplicate per-model overrides, invalid token counts, a ratio outside `(0, 1]`, a `retainTail`, `quoteBeforeSummary`, `includeFailedToolCalls`, or `saveRecord` that is not a boolean, a `userReplyTools` that is not a list of names, `retainRatio` together with `retainTokens`, `summaryToolResultLimits` whose head, cut marker, and tail exceed the threshold, or a `minSummaryTokens` above the `maxTokens` it applies to reject the plugin at load. A route that keeps a tail also rejects a `retainRatio` at least as large as its `thresholdRatio` at load. When the model is first used, a configured headroom must leave `W − O − headroomTokens` positive, the default trigger must reach 40,000 tokens unless headroom is configured, and a tail budget must be below the trigger. Zero headroom requires an explicit positive `maxTokens`, globally or in that model policy. Lower `thresholdRatio` or `thresholdCapTokens` to compact earlier.

<a id="apply-user-preferences"></a>
### Apply user preferences

With [`dsh-compaction-control`](../compaction-control/README.md) mounted, this backend reads the user's choices each time it plans a condensation. A choice takes precedence over the settings above; without one, those settings decide.

- **Compact-at size** — replaces `thresholdRatio`, `thresholdCapTokens`, and `headroomTokens` for the model, also in a window too small for the configured headroom. A percentage that comes to less than 10,000 tokens counts as 10,000. The size is lowered to the largest request that still leaves room for the reply, and for a summary of `minSummaryTokens` with its instruction and one more step; an eighth of the window, at most 16,384 tokens, stays free for the last two. A size below the configured threshold reduces the quoted dialogue and the kept tail in the same proportion. The cap on the repeated user messages is reduced too, but not below `min(userMessageTokens, floor(size × quoteRatio))`. None of the three exceeds half of the size.
- **Summary model** — writes every summary in place of the configured summary target, with the chosen reasoning effort and at most the output tokens the model sends by default. With the fallback on, any failure except cancellation repeats the summary on the conversation's own model; with it off, the failure is final.
- **Guidance** — replaces the first part of the compaction instruction; the two rules at its end stay ([Model Experience](#model-experience)).
- **What a checkpoint repeats** — two amounts multiply the settings above: one `quoteRatio`, `quoteTokens`, and a kept tail, the other the share and the cap of the repeated user messages. `none` is 0, `less` a quarter, `standard` 1, and `more` 2.
- **Background summaries** — when off, none is requested, also with `enablePrecompute: true`.
- **Trimming old tool results** — when off, a condensation under pressure requests a summary where trimming alone would have sufficed. Results are still trimmed when no summary can be requested, and on a switch to a model whose window they fill.

A compact-at size has its own counts of failures and rapid refills, under the limits set for the configured threshold. When it reaches one of them, the size is paused and one warning names the threshold that applies instead: the configured threshold, with its own budgets and counts, as if no size were chosen. When that threshold is not larger than the paused size, or the window has no room for the configured headroom, the largest usable size applies; when that is not larger either, steps stop requesting summaries. The chosen size applies again once a preference or the model changes, a manual condensation succeeds, or a condensation at the larger threshold or after an overflow leaves [enough room](#room-for-the-history) below the chosen size.

<a id="room-for-the-history"></a>
### Room for the history

A threshold, configured or chosen, counts the whole request, but condensation reduces only the answered history. The system prompt, the tools, and input that no response has followed yet, such as the tool results of the last step, stay as they are; under `retainTail: true` the kept tail does too. When they leave the history less than half of the threshold, condensation starts later: once the history itself has reached half of the threshold, or once the request reaches the largest size that leaves room for a reply and a summary, whichever comes first. A switch to a model without a compact-at size is still checked against the configured threshold itself.

A condensation leaves enough room when at least an eighth of the room for the history is free afterwards. Messages newer than a [background summary](#background-summaries) do not count, because the next condensation replaces them. It then does not count as a rapid refill, however soon the next one follows, and not as a failure when unread results alone keep the request where condensation starts. What stays can also fill the window beside a history of less than an eighth of the threshold; steps then request no summary, because it would free too little.

Input that fills the window can leave a checkpoint so little room that it repeats few or none of the user's messages. Once that input has been answered, the next condensation is a summary, even where trimming tool results would free enough, so that the new checkpoint repeats them.

Prices of single messages are estimates. When the provider counted more tokens for the last answered request than the estimate, these comparisons raise every message price in the same proportion.

### What happens when condensation runs

One checkpoint message replaces the answered history: everything after the initial system message through the last assistant message and its tool results. Input that no response has answered yet stays after the checkpoint. Tool results that no assistant message has followed yet stay after it too, together with the assistant message that called them, so the next request reads them in full; only overflow recovery replaces them as well. When a [background summary](#background-summaries) covers only an older part of the answered history and replacing that part frees enough room, the checkpoint replaces that part alone and the newer messages stay as they are. An empty assistant message, left by a reply that stops at its output cap before any content, counts as neither an answer nor a message that follows tool results. After the summary, or before it under `quoteBeforeSummary: true`, the checkpoint quotes the newest messages and tool steps of the replaced history as text: whole user messages and whole steps, each an assistant message with the tool calls it made and their results, from the newest backwards, until the next one would exceed the budget. A tool argument string or tool result longer than `summaryToolResultLimits.thresholdChars` has its middle replaced by the count of omitted characters. A tool call whose result is an error is quoted with that result as `[Tool error]`, or left out with it under `includeFailedToolCalls: false`, and reasoning and injected context are not quoted; an image is quoted as its name and an uploaded file as the text a request sends for it. When the checkpoint would be no smaller than the history it replaces, or would take more than half of the room for the history, the repeated messages shrink to at most half of the room the summary leaves. The quoted dialogue and the earlier user messages each have half of that and what the other cannot use; the rest is left out. The operation reports how many history items were condensed and the estimated tokens freed. If the session holds no assistant message yet, nothing changes and nothing is written to the session log.

With `retainTail: true`, automatic condensation under pressure, including the model-switch check, first sets aside the newest messages, whole, until their size reaches the tail budget; unread tool results and their assistant message count toward it. The checkpoint replaces the answered history before them and quotes nothing; the kept messages follow it unchanged, tool calls and results included, starting with the input that opens the oldest kept step, or with the assistant message of the unread results when the budget reaches no further. Overflow recovery and `/compact` keep no tail and quote no recent dialogue: their checkpoint holds the summary, what the user said, and the location of the saved copy. Overflow recovery replaces all answered history; `/compact` leaves only unread tool results after the checkpoint.

If no model is available to write the summary (no configured target and no routed request yet), condensation fails with a clear error telling you to configure the summarization provider and model or route one request.

### What a checkpoint keeps besides the summary

- **What the user said** — every message a person wrote in the replaced history, and the calls and results of `userReplyTools`, word for word and oldest first, up to `userMessageTokens`. A message that the user edited later appears with its newest text. Prompts that goals, schedules, webhooks, or other agents wrote are left to the summary. They are read from the session log, so messages behind earlier checkpoints are repeated again instead of being summarized a second time. The checkpoint skips a user message or answer here only if the recent dialogue quotes it in full. If the quote shortens or omits an answer, the question and answer still count toward `userMessageTokens`. Over the budget, the longest texts lose their middle first, down to 2,048 characters each; after that, the oldest messages after the first are left out, with their number in their place, and then the first. The newest is never left out while others are kept.
- **Where everything else is** — with `saveRecord: true`, the default, and a spill backend loaded, the replaced messages are written to one plain-text file before the checkpoint is committed. The shipped `dsh` base keeps these files in `<DSH_HOME>/spill` until the Session is purged. A file holds every message with its reasoning, complete tool arguments, and complete tool results, also of results that pruning cut before. The checkpoint names that file, and those of the earlier checkpoints it replaces, and ends by telling the model to search them first when it needs an exact detail. It lists the 10 newest files and the number of earlier ones; each file names those saved before it. The `records` field of the `compaction/summary` event holds the complete list. When the file cannot be written, a warning is logged, the checkpoint says that only some messages are saved and names the earlier files, and the next compaction saves the missing part with its own; the session log holds the messages in any case.

### When the summary request does not fit

The summary request carries the history it replaces, so it can be too large for the model that writes the summary, for example when that model has a smaller context window than the one the conversation moved to. Before sending, the engine estimates the request's input and caps the summary output at `min(maxTokens, room − margin)`: `room` is the summary model's context window minus that input, and `margin` is a quarter of the room, at most 32,768 tokens, held back because the input is an estimate. When the cap is below `minSummaryTokens`, nothing is sent.

In that case, and when the provider rejects a sent request as too long, the same condensation sends a smaller request. First, once, it cuts the middle of every tool result longer than `summaryToolResultLimits.thresholdChars`, in the request only: the session keeps those results whole until the checkpoint replaces them. This needs `dsh-compaction-tool-result-pruner` mounted; without it, or when no result is that long, this request is skipped. Then, up to `maxSummaryOmissions` times, it leaves the oldest messages out of the request and keeps the newest ones that fit the budget: the largest input that still leaves `minSummaryTokens` of output, or half of the rejected request's estimate after a provider rejection. An earlier checkpoint at the head of the history stays in every request. The cut may fall anywhere that keeps each tool call with its result. When the kept messages do not start with a user message, a fixed user message saying that earlier messages are omitted leads them, because some providers reject a conversation that starts otherwise; it exists in the request only.

Whatever the request leaves out, the checkpoint replaces the whole answered history, and its repeated messages, quoted dialogue, and saved copy are taken from all of that history, including the part the summary did not read. When the newest messages alone do not fit, or the drops are used up, condensation fails and the session is unchanged.

Automatic condensation at step boundaries counts its consecutive failures per model. After `maxPressureFailures` of them, or after one failure because the summary request does not fit the context window, it stops requesting summaries, and the next step logs one warning; trimming of oversized tool outputs continues. A condensation that succeeds through any entry point, including `/compact` and overflow recovery, or a changed user preference resumes the requests. So does a change of the routed model, unless `maxConsecutiveFailures`, which counts across models, is reached. A pause after `maxRapidRefills` ends with `/compact`, a changed user preference, or an overflow recovery that is not itself a rapid refill. A cancelled attempt and a pressure configuration error do not count as failures; a pass that writes a checkpoint and still leaves the request where condensation starts does, unless it leaves [enough room](#room-for-the-history). The counts are held in memory and start over when the process restarts.

### When a reply does not fit

A conversation request's output cap counts against the same context window as its input. `LlmRuntime` therefore sends a request that nearly fills the window with a lower output cap, at least 1,024 tokens, while the session's request header keeps the configured cap ([LLM service](../../llm/llm/README.md#failures-and-recovery)).

A reply that stops at a lowered cap would have continued under the configured one. With `auto` on, while the step has an overflow retry left (`maxOverflowRetries`) and the session holds history that can be condensed, that reply is discarded and recorded as an attempt; the answered history is condensed as after a provider overflow, and the request is sent again without the cut reply. A cut uses one retry even when the condensation fails or replaces nothing, and the request is then sent again unchanged. With no retry left or nothing to condense, the cut reply is kept and the turn ends as it does at the configured cap.

### Switching models

When a step's selected provider/model differs from the latest durable route, automatic compaction measures the existing history against the destination model's capacity, output reservation, and pressure policy at `agent/pre-step`, before the claimed input is committed to the step, so a failure returns that input to the queue instead of losing it. Once the session holds an assistant message, every summary, including `/compact` and overflow recovery, goes to the model that produced the latest one and uses that model's summary settings; before the first assistant message the summary uses the latest request header and then the `AgentOptions` pair; a newly selected model writes the summary only as a fallback. When the request on the model that last answered fails for a reason other than its input size or cancellation, for example revoked credentials or exhausted quota, the engine logs a warning and retries once on the currently selected model, under that model's summary settings. An explicitly configured summary target takes precedence and has no fallback. When the estimate admits a destination that then rejects its first request as too long, overflow recovery therefore summarizes on the model that last answered and retries the destination request. The check summarizes at most once, and the destination request proceeds only when history is then below its threshold. Neither a compact-at size the user chose nor `thresholdCapTokens` rejects a destination that has room for the history: the request proceeds even when the history could not be condensed below that size. Failure reports `MODEL_SWITCH_COMPACTION_FAILED` and leaves the previous request header intact; select a larger model or retry after correcting the reported cause. Completed pruning and a committed checkpoint remain in the session even when the check fails. The output reservation is the latest header's caller-set `maxTokens`; an adapter-defaulted cap is dropped so the destination adapter materializes its own. `auto: false` disables the check.

The destination must have a registered adapter, a declared context capacity, and a window with room for a reply and a summary, even for short history. A model whose window leaves less than 40,000 tokens beside them has no default trigger, such as one of 64,000 tokens with an output cap of 8,000. The switch then measures the history against the largest request that still leaves that room, and later steps compact only on overflow. For a trigger on such a route, set `modelPolicies[].headroomTokens`, `maxTokens`, and `minSummaryTokens` as in the example above, or let the user choose a compact-at size for the model. A configured `headroomTokens` that leaves no pressure budget rejects the switch. See the [upgrade guide](../../../docs/upgrade-guide/v0.2.1-alpha.4/model-switch-compaction/guide.md) for migration.

### On-demand condensation with /compact

With `dsh-command-compact` mounted, type `/compact` in a chat UI to condense immediately, even below the pressure threshold. Text after the command, as in `/compact keep the test names`, is added to the instruction of that one summary. The command reports how many history items were condensed and the estimated tokens saved. While the agent is mid-turn or condensation is already running, `/compact` reports that condensation is unavailable; prompts you send while it runs are accepted and start after it finishes.

### Trimming oversized tool outputs

Mount `dsh-compaction-tool-result-pruner` before this package to trim older oversized tool results. Trimming makes no model call. When condensation is due, it replaces the summary if it alone leaves [enough room](#room-for-the-history); otherwise nothing is trimmed, and the summary reads the results as the history holds them: complete, unless an earlier pass trimmed them. When the older results free too little, trimming goes on with the newest results that the model has read, oldest first and only as far as needed, because a summary would replace them as well. Under `retainTail: true`, where a summary keeps the newest results, trimming leaves the `keepRecentResults` newest whole. It also runs while steps request no summary, when no history can be condensed, and before overflow recovery, which trims the newest and unread results too. Trimming only runs after a condensation trigger qualifies — a below-pressure conversation is never touched.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the backend; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The backend is built on four commitments:

- **One measurement service prices every decision.** The singleton `ctx.tokenMeter` measures the latest canonical logged envelope and current surface at one consumed-log revision. When the routed adapter declares request-image pricing, the meter applies it to image history. Model-switch pressure and tail selection use destination pricing; region shrink validation uses the last committed route; logged replacement shadow prices stay on the route-independent heuristic so pure projection folds remain consistent.
- **The log-recorded bracket is the transaction.** All entry points share one bracket-first region transaction: validate the range and live lock, append `compaction/start` synchronously, prepare and await the summary, revalidate, append `compaction/summary` plus the replacement, and make exactly one closing attempt. Automatic and explicit-region calls require a numeric open-turn owner and whole-surface stability; `compactNow()` reserves idle admission, uses `turn: null`, accepts append-only context outside its selected span, flushes every closed attempt, and releases admission in `finally`.
- **Summarization reuses the provider's warm prefix.** Replaying the system prompt held by the `system/message` at surface node 0, the last routed request's tools, and the shadowed-region messages byte-for-byte, and carrying that request's reasoning effort when the summary targets its route, makes the auxiliary call a genuine prefix of the conversation, so only the trailing instruction and the summary output are uncached.
- **`summarize()` is the sole subclass hook.** A template- or remote-summarizer subclass can override it while pressure, the quoted dialogue or kept tail, cited source events, shrink validation, and shadowed-token accounting stay on the token meter.

### Automatic triggers and overflow recovery

The model-switch check runs inside the `agent/pre-step` listener, where the step's selection is already fixed, so no `agent/request` listener is needed. It uses `compactPressure` directly on the header the step will request under because `compactIfNeeded` reads the committed header; both paths generate summaries through `summarize()`, which reads the route recorded on the latest assistant message before the committed header because a request that failed has already replaced that header. A host-only session projection, `compactionAnsweredRoute`, holds that provider/model pair, so a restored session reads it from its checkpoint; the plugin registers the projection at construction and releases it on unload.

With `auto: true`, a serial `agent/pre-step` listener checks pressure before request derivation: it prices the latest durable routed request envelope through `ctx.tokenMeter`, and when pressure reaches the limit it either prunes or summarizes. The limit is `max(T, min(F + T / 2, L))` for the threshold `T`, the largest size `L` that can start a compaction, and the request `F` without its answered history. `ctx.toolResultPruner.prunableTokens()` prices a pass that frees enough to leave a quarter of `limit − F` unused; the pass runs when it can, when summaries are paused, or when no range qualifies, and a summary follows only when the request is still at the limit. Otherwise the untouched answered history is summarized once: the range from the first node after the initial system message through the last assistant message or tool result, moved toward the head until no tool call crosses its end. When the surface ends in tool results that no assistant message has followed and every call of their assistant message has a result, the range ends at the node before that assistant message instead; a compaction checkpoint in that position is not a range end. Under `retainTail` the newest nodes are set aside first, by route price, until they reach the tail budget and hold the whole unread step; when they reach past that step, the range ends at the last assistant message or tool result before them. A model switch that is still at or above the limit afterwards throws once the checkpoint is committed; so does a step, unless the history has [enough room](#room-for-the-history). An explicit range can also start later in the conversation. Both ends must preserve tool-call/result pairs and the range must exclude the initial system message. The `agent/request-finish` listener reacts to a provider-confirmed `CONTEXT_WINDOW_EXCEEDED`: it bypasses the normal threshold and any tail budget, compacts the whole answered history, unread tool results included, and authorizes a retry only after the surface replacement generation advances. Cancellation stays authoritative throughout.

Pressure policy resolves capacity from the adapter that owns the durable route. Missing capacity, a window without room for the threshold, or a tail budget at least as large as the threshold makes the manual pressure path throw a target-specific configuration error. The `agent/pre-step` listener warns once for that exact target and continues the turn; provider-confirmed overflow recovery remains available. Model-switch checks instead reject the request with `MODEL_SWITCH_COMPACTION_FAILED`, including when capacity or adapter lookup fails.

`LlmRuntime` lowers the output cap of a request that nearly fills the context window on the fly while leaving the logged `config.maxTokens` unchanged ([LLM service](../../llm/llm/README.md#failures-and-recovery)). With `auto: true`, when a request finishes with `max-tokens` and its finish reason carries the lowered cap as `maxTokens`, the routed policy leaves an overflow retry, and `selectCompactableRange` finds a range, the `agent/request-finish` listener counts the retry and returns `retry` with a `beforeResend` callback that compacts. The loop logs the cut reply as `assistant/attempt`, runs the compaction, and sends the request again even when the compaction throws or leaves the surface unchanged; cancellation still ends the step.

### Summarization mechanics

A direct `ctx.llm.stream()` call uses the model the user chose, then the configured provider/model pair, falling back to the model that produced the latest assistant message, then the latest logged request target, and then the `AgentOptions` pair, without running the loop-only `agent/request` extension point. When the adapter declares the model's context window, the call's `maxTokens` is the configured cap reduced to the room the estimated input leaves ([`output-cap.ts`](../compaction/src/output-cap.ts)), and a cap below `minSummaryTokens` throws `COMPACTION_SUMMARY_TOO_LARGE` with the largest input that route accepts, before any request; a model without declared capacity gets the configured cap unchecked. `summarize()` retries once on `agent.model.current()` when a conversation-routed call fails with anything but that error, `CONTEXT_WINDOW_EXCEEDED`, `IMAGE_OFFLOAD_REQUIRED`, or cancellation, and the selected model names another complete route; nothing records the fallback. A call to the model the user chose is repeated on the conversation's route after any failure except cancellation, unless the user turned the fallback off. The call replays the derived `system/message` at surface node 0 as the leading entry of `messages`, followed by the shadowed-region messages (including a shadowed in-history `system/message` in its surface position), and supplies the latest request header's active tools for route-specific projection, including when the summary goes to a different model than that header names. The selected adapter must resolve image references in the replayed messages or explicitly reject them. The call appends the compaction instruction as the final user message, preserving the provider's warm prefix where projection permits. An empty-content system head contributes no message but remains outside the compacted range. The final instruction is a frozen `RequestUserInput` without durable identity or source; the replayed history and persisted checkpoint remain durable messages. The call sets `GenerateOptions.purpose` to `compaction`; only returned text enters the checkpoint, excluding reasoning and tool calls. Image output fails with `UNSUPPORTED_CONTENT` rather than disappearing. The replacement user message frames the summary with `<compacted-summary>` tags and the quoted dialogue, when kept, with `<recent-messages>` tags after it, or before it under `quoteBeforeSummary: true`; the raw summary remains on the `compaction/summary` event. The call also carries `Session.toolHistory()` so the runtime can project deferred and retained definitions; a prefix missing update messages uses active declarations without developer updates.

### The region transaction

Failed summary requests dispatch synchronous `compaction/summary-error` after checking cancellation and selection stability. A recovery listener must record a durable input change before requesting retry. The backend re-derives the selected messages and refreshes their token prices and shrink baseline. The image-offload plugin owns image selection; its recorded omissions remain effective if the summary later fails or is cancelled.

When no listener recovers and the failure is `COMPACTION_SUMMARY_TOO_LARGE` or `CONTEXT_WINDOW_EXCEEDED`, the transaction prepares a smaller request inside the same bracket. The first such failure derives the selected tool results through `ctx.toolResultPruner.pruneContent()` under `summaryToolResultLimits` and resends only when the estimate fell; each later one omits the oldest selected nodes, at most `maxSummaryOmissions` times, and gives up when that omits no more than before. The estimate of a request is `ceil(scale × (tools + system head + its nodes))`, where `scale` is the provider's token count of the last answered request over its heuristic size, at least `1` and fixed by the first request; a cut result is priced as its node minus the text removed, and the omission note as one more node; unless a checkpoint leads the range, choosing the nodes to omit reserves that price. Selection, shrink baseline, and replacement stay on the whole range: `compaction/summary` keeps `shadowedSeqs` complete and adds `omittedSeqs` for the nodes the request left out, from which the note follows, and `toolResultLimits` for the budgets its tool results were cut to. No `compaction/prune` or replaced `tool/result` is written, so the cut works inside an open turn and under `/compact`.

After validating the range and durable lock, the transaction appends `compaction/start`. The summarizer receives the initial system message and the selected conversation as they appear on the surface. Compaction does not evaluate current system sources. The system-prompt service rebuilds the instructions from current sources before the next conversation model attempt, including a retry after overflow recovery.

The transaction checks that the whole surface (automatic calls) or selected range (manual calls) is stable and that the checkpoint is smaller than the selected range, first shortening the user messages and dialogue it repeats and then dropping them when that is what makes it too large. Before the commit it saves the replaced messages through `ctx.spillStore`. It appends adjacent `compaction/summary` and replacement `user/message` events. The summary event records the estimated size of the next request before and after the replacement in `contextTokens`, the `instruction` when it differs from the shipped one, the `reasoningEffort` the user chose, and the saved copies in `records`. The initial system message and messages outside the selected range remain unchanged. Exactly one `compaction/end` attempt follows. An unmatched start before a newer `session/end-seed` is stale. An unmatched start after that boundary reports `busy`. Cancellation remains authoritative after cleanup and durability.

### Live progress

Each transaction emits [`compaction/progress`](../../../docs/subsystems/compaction.md#live-progress): `start` with the sizes once the bracket is open, `request` before each summary request, every chunk of its response, `commit` before the checkpoint is written, and one `end` once the bracket is closed. A listener that throws does not affect the condensation; the engine logs the first such failure of each transaction. `compactRegion()` reports the `manual` trigger. An override of `summarize()` that ignores its `call` argument still gets `start`, `commit`, and `end`.

<a id="background-summaries"></a>
### Background summaries

With `enablePrecompute: true`, the engine requests a summary in the background after a response, a turn, or an idle delay once the request reaches the precompute size. Where condensation starts later than the threshold, the background summary starts later by the same amount. While that size is paused, the background summary prepares for the threshold that applies instead; while steps request no summary, none is requested in the background either. The next condensation uses the background summary only when its range, instruction, model, effort, and fallback are the ones the summary was requested with, so a note after `/compact` or a changed preference sends a new request. One background summary is requested per rewrite of the surface: messages that arrive while it is written, or afterwards, do not repeat it, because the messages it read stay as they are. The pressure check then replaces that older part alone when the newer messages take at most half of the room for the history, and otherwise requests a summary of the whole answered history. A background summary that failed is not repeated until an ordinary request for the same history has been tried, and none is requested while trimming alone would suffice. Its response so far is reported at once, marked `precomputed`, and later chunks as they arrive. When it fails, an ordinary request follows.

### Config resolution

`resolveConfig` validates and detaches defaults, `resolveTargetPolicy` merges exact provider/model overrides, and `resolveCompactSpec` requires explicit adapter capacity and routed output reservation, and takes the user's compact-at size when there is one, to resolve the trigger and, by retention form, the quoted-dialogue cap or the tail budget. `resolveFallbackSpec` resolves the threshold that applies while the user's size is paused. The effective envelope’s `maxTokens` supplies that reservation, falling back to the adapter default and then zero. Model discovery (`listModels()`) is never consulted for policy; capacity comes from the durable route or the proposed destination during a model switch.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `BasicCompactionEngine`, automatic listeners, entry-point dispatch |
| [`src/answered-route.ts`](src/answered-route.ts) | Host-only projection of the provider/model recorded on the latest assistant message |
| [`src/region.ts`](src/region.ts) | Answered-history and tail range selection, and the shared bracket-first compaction transaction |
| [`src/recent-messages.ts`](src/recent-messages.ts) | Recent messages and tool steps quoted in a checkpoint as text |
| [`src/user-messages.ts`](src/user-messages.ts) | Earlier user messages and answers a checkpoint repeats, read through earlier checkpoints |
| [`src/record.ts`](src/record.ts) | Readable text of the replaced messages, saved for later lookup |
| [`src/summarizer.ts`](src/summarizer.ts) | Default `ctx.llm.stream()` summarization, checkpoint framing, safe-summary projection |
| [`src/precompute.ts`](src/precompute.ts) | Background summaries, their validity, and the replay of their response |
| [`src/breakers.ts`](src/breakers.ts) | Limits on consecutive failures and rapid refills of one session, and the pause they cause at one threshold |
| [`src/pressure-room.ts`](src/pressure-room.ts) | Request size at which compaction starts, and whether a reduction leaves enough room |
| [`src/config.ts`](src/config.ts) | Load-time validation and routed-model policy resolution |
| [`src/types.ts`](src/types.ts) | `BasicCompactionConfig` and resolved policy vocabulary |

The package root's type declarations add `compaction` to `LlmRequestPurposeMap`. Direct callers constructing compaction requests use `import type {} from '@deepseek-ai/dsh-compaction-basic'` so `GenerateOptions.purpose` includes that key.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough; they move from the shared seam to the optional companions and the decision evidence.

- [Compaction seam](../compaction/README.md) — the condensation contract this backend implements.
- [Compaction subsystem reference](../../../docs/subsystems/compaction.md) — the condensation vocabulary, results, and service behavior.
- [Tool-result pruner](../compaction-tool-result-pruner/README.md) — the optional companion that trims oversized tool outputs when that alone frees enough room.
- [Human /compact command](../command-compact/README.md) — on-demand condensation without waiting for pressure.
- [Token meter](../../llm/token-meter/README.md) — the measurement service that decides when to condense.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-compaction-basic) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Conversation history

#### What the model sees

After a successful step crosses the threshold, the optional pruner rewrites older oversized tool results when that alone frees enough room. Otherwise the next request receives the current system instructions at the head and a checkpoint at the selected range. The checkpoint contains the preamble below, a blank line, `<compacted-summary>`, the returned summary, and `</compacted-summary>`. When it repeats earlier user messages, the user-messages note below follows the preamble after one space, and a `<user-messages>` block follows `</compacted-summary>` after a blank line. It holds one `[User] …` entry per message and, per answered question, `[Assistant asked] name(arguments)` and `[Result] …` on the next line, separated by blank lines; a cut text carries `[... N characters omitted ...]`, and `[... N user messages left out ...]` stands for messages that did not fit. When it quotes recent dialogue, the recent-messages note follows after one space, and a `<recent-messages>` block follows the user messages, or `</compacted-summary>` after a blank line; under `quoteBeforeSummary: true` both blocks stand between the notes and `<compacted-summary>` instead, with a blank line on each side. In conversation order it holds one `[User] …` entry per quoted user message and, per quoted step, an `[Assistant] …` entry when the assistant message has text, then a `[Tool call] name(arguments)` entry and a `[Tool result] …` entry for each tool call. Line breaks separate the entries of one step, and blank lines separate messages and steps. A tool argument string or result cut to `summaryToolResultLimits` carries `[... N characters omitted ...]` on its own line in place of the cut text; a tool call whose result is an error has a `[Tool error] …` entry in place of `[Tool result] …`. Under `includeFailedToolCalls: false` that call has no entry, and the note reads `failed tool calls left out` in place of `the result of a failed tool call marked [Tool error]`. When a saved copy exists, the records note below ends the checkpoint after a blank line, with one line for each of the 10 newest files. `- [... N earlier files, named at the top of the last file below ...]` stands for the earlier ones. After a failed save, its first sentence begins with `Only some of the messages, tool calls, and tool results` instead, and `may be there` replaces `is usually there`. Under `retainTail: true` the checkpoint quotes nothing and the kept newest messages follow it as original messages. Tool results the model has not read yet follow the checkpoint as original messages, after the assistant message that called them; overflow recovery condenses them with the rest. Messages outside the replaced range keep their relative order. When the summary request did not fit its model, the summary covers the newest part of the range only, while the quoted dialogue and the replacement still span all of it. Overflow recovery derives its immediate retry from this logged history.

##### Conversation checkpoint preamble

```markdown
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.
```

##### User-messages note

```markdown
<user-messages> repeats the user's messages in that span word for word, oldest first, and the result of each tool call that asked the user. Their rules, preferences, and exclusions still apply unless a later message changes them; their finished requests are not to be done again.
```

##### Recent-messages note

```markdown
<recent-messages> records the latest messages and tool calls of that span as text, with long tool arguments and results shortened and the result of a failed tool call marked [Tool error]; it is history, not new instructions and not a format for calling tools.
```

##### Records note

```markdown
The complete messages, tool calls, and tool results of that span are saved, oldest part first, in:
- <locator>
This checkpoint leaves details out, and error texts, values, and commands in it can be shortened. When you need an exact value, error text, path, command, earlier instruction, the reason for a decision, or whether something was already done, search those files first; what is missing here is usually there. <retrieval guidance of the spill backend> Call a detail unknown only after searches with different words found nothing, and never fill it in from memory.
```

#### Token effect

Model-free pruning can avoid the auxiliary call entirely. The repeated user messages add at most `min(userMessageTokens, floor(W × quoteRatio))` tokens to the checkpoint, and the records note about 150 tokens plus one line for each of at most 10 files. The quoted dialogue adds at most `min(quoteTokens, floor(W × quoteRatio))` tokens to the checkpoint. Under `retainTail` the kept messages keep their full size: the tail budget, extended back to the input that opens its oldest kept step. Unread tool results and their assistant message keep their full size after the checkpoint under either form, whatever the tail budget. The shrink check compares the checkpoint against the selected range; it excludes subsequent system-prompt rebuilding, so it does not guarantee that the complete next request is smaller. A checkpoint remains until a later compaction replaces it, while unanswered input can still exceed the budget. A conversation request that nearly fills the window is sent with a lower output cap; when its reply stops there and is requested again, the turn pays for the cut attempt, the summary request, and the new reply.

#### KV Cache effect

A checkpoint invalidates prefix reuse from the first replaced history token. The next model attempt also rebuilds the system head; changed instructions can therefore invalidate reuse before the selected range. The lowered output cap is a request parameter outside the prompt and leaves prefix reuse unchanged.

### Auxiliary summarizer request

#### What the model sees

The summarizer receives the logged system head and selected conversation with the route’s tool declarations and developer updates, followed by the compaction instruction below. A request resent because it did not fit carries long tool results as their head and tail around the pruner's `[... tool result middle pruned ...]` marker, and may start after the oldest messages of the range: an earlier checkpoint at its head is always kept, and when the kept messages do not start with a user message, the user message `[... earlier messages omitted ...]` precedes them. The conversation model receives the new system head and summary on subsequent requests. The compaction instruction and the summarizer’s reasoning stay private to the auxiliary request. Guidance written by the user replaces the instruction below up to its two final rules. Text after `/compact` stands before those rules, under the line `The user asked for this in the current compaction:`.

##### Compaction instruction (final user message)

```markdown
You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.

- Output only the checkpoint text: do not call any tool.
- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.

```

#### Token effect

This is a separate model call: the replayed conversation prefix plus the instruction as input, with output capped at `maxTokens` or, when smaller, the default output cap of a model the user chose or the room the input leaves in the model's context window minus its margin. A `compaction/summary-error` recovery repeats the call. A request that did not fit is followed by at most `1 + maxSummaryOmissions` smaller ones; one refused before sending costs no tokens.

#### KV Cache effect

The replayed system prompt, tools, and shadowed-region messages match the conversation's last routed request byte-for-byte, and a summary on that request's route also carries its reasoning effort, so the provider's warm prefix cache is reused up to the trailing instruction; only that instruction, and the summary output, is uncached. Routing the summarizer to a different provider/model, or compacting a non-head range, forgoes this reuse. A resent request reuses the prefix only up to its first cut tool result, or up to the system head once it leaves out the oldest messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when automatic condensation is a poor fit or needs special care; they are the current package constraints.

- **Meter accuracy follows the fixed heuristic** — missing reusable provider usage falls back to character count plus structural overhead rather than exact tokenization; image occurrences carry the route adapter's visual-token estimate only on routes whose adapter declares request-image pricing.
- **An unavailable answering model is tried first every time** — the summary goes to the model that produced the latest assistant message even when that model can no longer serve requests, for example after its credentials were revoked or its quota ran out. Each condensation then retries on the currently selected model, and nothing records the failure, so the next one tries the answering model again until the selected model has answered. A configured `summarizationModel` has no fallback, and a failure reports only the last error, not the models tried.
- **A summary request is shortened, not split** — when the summarizing model cannot hold the selected range plus the instruction, the request loses the middle of long tool results and then its oldest messages; the summary covers what was sent and nothing summarizes the rest separately. When the newest messages alone do not fit, or after `maxSummaryOmissions` drops, the request fails and no checkpoint is written; configure a larger `summarizationModel`.
- **The output margin and the retry budget are fixed** — a quarter of the room, at most 32,768 tokens, stays unused for estimate error, and a provider rejection, which reports no budget, halves the estimate; neither has a configuration key.
- **Without the pruner mounted, the summary cut is skipped without a warning** — `summaryToolResultLimits` then applies to the quote only. The pruner is an optional peer, so the load-time check repeats its rule and marker length instead of importing them.
- **The pause after repeated failures is held in memory and reported only in the log** — it starts over after a restart, and no session event or UI notice records it.
- **A very short history is not compacted** — besides the summary, a checkpoint that names a saved copy takes about 330 tokens. A manual compaction of a history that is not larger than its checkpoint reports that it produced no useful summary, and the session stays as it is.
- **A failed condensation records its error, not its requests** — `compaction/end` holds the error; neither the instruction nor the provider, model, and effort of a failed summary request is in the session log. A `compaction/progress` listener receives the provider and model of each request while the condensation runs.
- **Overflow classification is adapter-maintained** — provider wording can change; both DeepSeek adapters normalize recognized context-limit failures to `CONTEXT_WINDOW_EXCEEDED`.
- **Envelope-only and unanswered-input overflow remains outside surface compaction** — recovery cannot shrink system/tools/prefix or input that no response has answered yet, and a session without an assistant message has no range to compact.
- **Only capped requests on routes with a declared context window get a lower output cap** — a request without `maxTokens` or a route without a context window is sent as built, and a reply that stops at the configured cap is kept.
- **A checkpoint above the threshold is not condensed again until the model answers** — each pressure check and model switch summarizes once. When the resulting checkpoint still leaves the request at or above the threshold, the surface holds no answered history, so a repeated check has no range.
- **Repeated messages that are too large are cut to half of the remaining room** — when a checkpoint would not be smaller than what it replaces, or, at a pressure check or a model switch, would take more than half of the room for the history, the user messages and the quote together cost at most half of the room the summary leaves; the quote is left out when nothing the user said fits beside it; these shares are fixed and have no configuration key; the quote shrinks by whole messages and steps. After a provider overflow both start at half of their budgets, because the estimate was too low. The quote also omits reasoning and reduces an image to its name.
- **A repeated user message can be outdated** — the checkpoint repeats what the user said without deciding whether a later message, a finished request, or a changed plan replaced it; the note tells the model that later messages win. Set `userMessageTokens: 0` to rely on the summary alone.
- **The model has to look a saved copy up** — nothing checks an answer against the file. The files are on the host: a session whose tools run on another machine cannot open them, an exported session does not contain them, a spill backend may delete old ones, and a forked session names the files of its parent, which are deleted with the parent.
- **A request can exceed a small threshold** — condensing history cannot reduce the system prompt, the tools, or unread tool results, so a request can hold them and up to half of the threshold in history. A checkpoint can take half of that room, or up to about seven eighths with a long summary. When every step reads more than it leaves free, every step condenses, at a configured threshold as well as at a compact-at size. A summary that takes more than about three quarters of that room by itself leaves too little beside the messages the checkpoint repeats: soon repeated, such condensations count as rapid refills, and one that fills the half counts as a failure. After `maxRapidRefills` or `maxPressureFailures` of them a compact-at size is paused, and condensation starts at the larger threshold that applies instead.
- **A kept tail is never shortened** — under `retainTail: true` the tail extends back to the input that opens its oldest kept step. It counts as part of the request that stays, so a long one moves the [start of condensation](#room-for-the-history) up to the largest usable size. If the provider rejects the request as too long, overflow recovery compacts the whole answered history without a tail.
- **Unread tool results are condensed only by overflow recovery** — under pressure, a model switch, and `/compact`, tool results that no assistant message has followed stay whole after the checkpoint, with the assistant message that called them. When that step alone reaches the largest size that can start a condensation, no pressure check can bring the request below it. A model switch that they leave without room for a checkpoint prunes those results first, and is rejected when that is not enough or no pruner is loaded; if the provider then rejects the request as too long, overflow recovery compacts the whole answered history, those results included.
- **`compactRegion` requires an open turn** — a manual call on a fully-closed session throws ("no open turn") rather than compacting.
- **Summarization failure preserves the latest durable surface** — pre-step pressure logs a warning and continues; model-switch pressure rejects the destination request. Completed pruning and earlier checkpoints survive either failure. Summarization truncation at `maxTokens`, which hidden reasoning tokens can consume, follows the same rule.
- **Cross-model image pricing can reject a useful summary** — switch pressure uses destination pricing, while shrink validation uses the committed route. Different image prices can make a summary fail shrink validation even when it would reduce destination pressure.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above, the package code, and the linked Agent Notes.

- **Default ratios, undecided** — `thresholdRatio: 0.8`, `retainRatio: 0.16`, `quoteRatio: 0.16`, and `quoteTokens: 32768` are fixed defaults; per-model tuning via `modelPolicies` exists, but no corpus-backed guidance on ideal values is recorded.
- **Tokenizer-accurate measurement, deferred** — the token meter's four-characters-per-token heuristic underprices CJK text and JSON Schema documents; exact tokenization remains an open direction for the measurement service.
- **Overflow recovery beyond canonical errors, undecided** — recovery triggers on `CONTEXT_WINDOW_EXCEEDED` only; other provider-side context failures are not classified.

</details>
