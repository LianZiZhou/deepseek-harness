---
description: "Context compaction in the dsh web client: live progress in the conversation, the Context compaction and Idle context settings pages, the sections of each provider page, and the countdown of an idle conversation."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-compaction

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-compaction` shows compaction progress in Web and Desktop conversations. Under **Settings → Context compaction**, choose when to compact, what to keep and how to write the summary. Compare the estimated costs and summary counts before saving. **Automatic compaction** on each provider page sets thresholds for that provider and its models. **Settings → Idle context** refreshes the prompt cache of idle conversations and compacts them; it is off by default and has a preview. Without [`dsh-compaction-control`](../../compaction/compaction-control/README.md) on the Host, conversations show plain compaction rows and these settings are hidden; without [`dsh-idle-context`](../../compaction/idle-context/README.md), only the idle settings are.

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

### Follow a running compaction

The progress card takes the place of the running compaction row, for an automatic compaction and for `/compact` alike. The menu in the card changes the display at once for every conversation. Numbers with `~` are estimates; the numbers the provider reports replace them. A finished compaction shows its normal result row again.

| Display | Shows |
|---|---|
| **Live text** | The model's reasoning, then the summary as it is written |
| **Token usage** | Input and its cached share, output and its reasoning share, speed and progress toward the output limit |
| **Context window** | The size before and after, and which part of the window is kept, replaced, and summarized |
| **Steps** | Time spent preparing, reading history, thinking, writing the summary and replacing earlier messages |
| **Summary outline** | The headings and points of the summary as they appear |
| **Folding animation** | An animation of a summary replacing older messages |
| **Single line** | Stage, model, tokens, and time in one row |

### Choose a preset

**Default** restores the deployment’s global threshold. **Lower cost** sets it to 150K and repeats fewer recent steps. **Keep more messages** restores the default threshold, retains more of your messages and pauses the task while writing the summary. You can edit the staged settings before saving. Presets leave provider and model thresholds unchanged.

**Estimate** compares the current settings with the defaults over a 240-step coding task. It shows the largest context, summary count and estimated cost of input and summaries. Cost differences are rounded to the nearest 5%. The estimate assumes cache hits for reusable input. Select a model to use its window, thresholds and input prices. If the window is unknown, the page identifies the example used instead.

**What is kept after compaction** shows how each option affects the estimate. Choose how much of your messages and the recent steps to retain, whether to shorten older tool output first, and whether to start the summary in the background. If the summary is not ready when compaction starts, the task waits.

### Check recent usage

**Recent usage** groups requests by provider and model within each conversation. By default, it includes groups whose last request was in the past 30 days. The score uses the available data on cache hits, initial size, growth and cost at the current threshold. Compare estimated costs on the chart. Selecting a suggestion stages a threshold for that model only. This section requires [`dsh-compaction-insights`](../../compaction/compaction-insights/README.md#read-the-score) on the Host.

### Choose when conversations compact

Set **Compaction threshold** to a token count or a share of the window, such as `345k` or `80%`. A model uses its own threshold first, then its provider’s, then the global setting. **Default** uses the deployment’s policy. You can remove individual overrides or add a provider here, including one without its own page, such as the DeepSeek account.

**Threshold for one model** shows the model’s window, the highest allowed threshold and which setting determines the current value. Windows of at least 1,000,000 tokens offer 256K, 400K and 800K. Compare estimated input and summary costs and the number of summaries. A choice above the limit shows the effective threshold. Choices with the same effective value appear once unless already selected. Save to apply. Select **Use the provider or global setting** to remove the override.

Check each source for the model version, region and plan. A tool default, an API default, a price change, a retrieval test and a DSH estimate describe different things. A window example is not a threshold and has no apply button. Selecting a reference value stages a change for that model only. Selecting a model under **Models whose default threshold is above a reference** only shows its figures.

On the provider page, **Automatic compaction** lists each model’s window, effective threshold and override. Each row explains any limit or why a model has no automatic threshold. A model removed from the provider stays listed until you remove its override. Large-window options appear only for eligible models, not in the provider-wide menu.

### Choose who writes the summary, and how

By default the conversation model writes the summary and can reuse its prompt cache. If you choose another model, it may read the entire history at full input price. You can set its reasoning effort and choose whether the conversation model should retry if it fails.

**Summary prompt** starts with the built-in instructions. Choose a template under **Templates**: Coding, Brief, Keep the wording, or Research and writing. **Undo** restores the prompt you replaced. The editor shows the character count and prevents saving more than 20,000 characters. A prompt other than the default is followed by the fixed rules shown below the editor. For a single summary, type `/compact` followed by your instructions in the conversation.

Edits on the settings page wait for **Save**, and leaving the page drops them, so the link to the provider pages waits until the edits are saved or discarded. Saving keeps what another window changed meanwhile. When both changed the same setting, the first **Save** stores nothing and says so, and the next one overwrites. Sizes on a provider page and the display menu in the conversation apply at once.

### Set what happens while you are away

**Idle context** has two features, both off by default: refreshing the prompt cache shortly before it expires, and compacting the conversation after some idle time. The buttons under **Applies to** open the rule of every model, or one for a provider or a single model; a row there shows the inherited value until it is changed, and **Reset to inherited** removes the rule. Every time and size accepts an offered value or one of the user's own. Changes apply at once. A provider page turns both features on or off for its provider.

**Preview** plays an absence under the open rule: how long the cache lasts, when it is refreshed, when the conversation is compacted, and what the first message after the return costs beside doing nothing. The slider picks the time away; the menus pick a model's cache and the size of the conversation. The preview sends no request and changes no setting. While both features are off it shows them on.

While an idle conversation has a feature turned on, a countdown below the message box shows how long the cache lasts and when the conversation is compacted. Its tooltip gives the reason when a feature does nothing, and a click refreshes the cache at once.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host registers an empty `apply` for the Loader. In the browser, `src/client/progress` registers the `compaction.progress.view` component factory. `src/client/settings` uses it to preview the same displays as the conversation. `src/client/contract/progress.ts` declares the factory inputs and the display order.

`src/client/progress` registers a layer in the `conversation.chat.node.frame` slot. The layer passes every row through except a running compaction, which it matches to the stream by compaction id or, for `/compact`, by command id. `createRunSource` opens `compactionControl.follow` with the first running row of a Session and closes it with the last, so an idle conversation holds no stream. The row keeps its native text until a matching frame arrives and after the stream failed. The card advances the elapsed time itself, because the Host sends no frame while the provider is silent. Every display keeps one height for the whole run.

`src/client/settings` binds the `compaction-control` namespace through `ctx.configForms` and mounts both surfaces and the navigation icon only while the Host serves it. The settings page registers in `settings.section` at order 24 and stages its edits in `CompactionPageController` over the shared `SettingsFormModel`; `providers` is staged as a list of size edits, and a save writes one path for each, so a size stored elsewhere meanwhile stays. A blank choice clears the stored field, or stores `''` when the deployment sets a value that would come back. The provider section registers in [`settings.models.provider-section`](../ui-settings-models/README.md) and writes one path per change, with the exact model id as one path element; clearing a size also removes the objects that only it filled. Writes run one after another, and a refused one is reported at its row.

`effectiveSize` repeats the Host's order of precedence with `compactAtTokens` from `dsh-compaction/compact-at`, over the window and limits that `compactionControl.describeProvider` returns. The page checks typed sizes with the same `parseCompactAt` that the Host uses.

`src/client/settings/balance` uses `estimate` and `model-advice` from [`dsh-compaction-insights`](../../compaction/compaction-insights/README.md). `src/client/settings/usage` reads `compactionInsights` when the page opens and after relevant settings change. `ModelFactsReader` reads windows and thresholds through `compactionControl.describeProvider` for the selected model, models with overrides and providers with references.

`src/client/settings/idle` holds the idle page, its provider section, and the countdown. `IdleSettingsController` writes each change at once as one path edit, one write after another. The preview computes its timeline with `idleTimeline` from the client-safe entry `plan` of [`dsh-idle-context`](../../compaction/idle-context/README.md), the function the Host plans with. The countdown registers in `conversation.composer.dock` and follows `idleContext.follow` only while its composer is mounted.

The gallery on the settings page draws the real display components on `simulatedRun`, a function of elapsed time without a model request. One timer drives the previews on screen; it stops while none is visible, and reduced motion shows one still moment. The previews are hidden from assistive technology, and the choice is a native radio group.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [compaction-control](../../compaction/compaction-control/README.md) — the stored preferences, their validation, and the progress stream.
- [compaction-basic](../../compaction/compaction-basic/README.md) — how a compaction runs and applies the preferences.
- [ui-settings-models](../ui-settings-models/README.md) — the provider page and its section slot.
- [ui-chat](../ui-chat/README.md) — the compaction rows and the row-layer slot.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through [`dsh-compaction-control`](../../compaction/compaction-control/README.md), whose prompt, model, and sizes this package edits. The prompt templates in `src/client/settings/prompt-templates.ts` reach the summary model once a user saves one.

#### KV Cache effect

None directly. A summary written by the conversation's model reuses its cached prefix; a different summary model cannot.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Estimates use one typical task** — the task has a fixed amount of tool output per step and leaves out output tokens other than summaries, so the cost of a real conversation can differ.
- **Model references** — Only listed model versions have public references. Unlisted models can still receive usage-based suggestions. Without a known rate, estimates value cached input at one tenth of uncached input.
- **The idle preview is an estimate** — it assumes cached input at a tenth of the input price, a summary of 3,000 tokens, and output at five times the input price.
- **Generic refusal text** — a refused save shows that the values were not stored, not the Host's reason, because the shared settings form reports only acceptance.
- **Fixed prompt limit** — the page checks a prompt against the shipped `maxPromptLength` of `dsh-compaction-control`, which the Host does not send to clients. A deployment with a smaller limit refuses a prompt that the page accepts, and the page never accepts more than 20,000 characters.
- **No saved prompt library** — the page keeps one prompt; the templates are fixed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
