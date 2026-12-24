---
description: "Context compaction in the dsh web client: live progress in the conversation, the Context compaction settings page, and the automatic compaction section of each provider page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-compaction

English | [中文](README.zh.md)

## Summary

`dsh-client-ui-compaction` is the compaction interface of the Web and Desktop apps. While a compaction runs, its row in the conversation shows live progress in one of seven displays. **Settings → Context compaction** decides when conversations compact, what stays afterwards, and how summaries are written and displayed, and draws the estimated effect of each choice. Each provider page has an **Automatic compaction** section with the sizes for that provider and its models. The preferences and the progress stream belong to [`dsh-compaction-control`](../../compaction/compaction-control/README.md); without that Host plugin, conversations keep their plain compaction rows and the settings do not appear.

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
| **Token meters** | Input with its cached share, output with its reasoning share, speed, and the used part of the output cap |
| **Context window** | The size before and after, and which part of the window is kept, replaced, and summarized |
| **Steps** | Prepare, read history, think, write summary, and replace history, each with its time |
| **Summary outline** | The headings and points of the summary as they appear |
| **Folding history** | Old messages folding into a checkpoint |
| **Single line** | Stage, model, tokens, and time in one row |

### Choose what matters more

**Balanced** is the default and the best value between cost and detail kept. **Cheaper** compacts large windows at 150K and repeats fewer recent steps. **Keeps more** repeats more of what the user wrote and finishes each summary before the conversation goes on. A preset stages the settings below it, which stay editable one by one; a combination that matches no preset is named as the user's own.

**Estimated effect** draws the context size over a coding task of 240 steps for the current choice and the default, with cost, number of compactions, and largest context. The menu picks the model to estimate for: its window, its thresholds, and the published price of cached input decide the result. These are estimates, not measurements. Cost covers input and summaries, and differences are rounded to 5%. Without a known window the page says that an example stands in.

**What stays after a compaction** offers four settings as cards with a picture and the estimated result of each option: the user's own words, recent steps, whether old tool output is shortened first, and whether the summary is written in the background. **Tips** lists working habits that save context, each with its source.

### Read your own figures

**Your usage** rates how the user's conversations of the last 30 days used each model's window. The score out of 100 has four parts: cache hits, the size of the first request, growth with each request, and the compact-at size. A sentence below names what to change about the lowest part. The curve shows what the same requests would have cost at each compact-at size, with the size used now and the best one marked; the button stages the best size for that model only. The Host computes the figures in the background and after a change of these settings; **Recalculate** does so at once. [`dsh-compaction-insights`](../../compaction/compaction-insights/README.md#read-the-score) describes how. The section is absent when the Host does not run that package.

### Choose when conversations compact

**Compact at** accepts an offered size, a share of the context window, or a custom value such as `345k` or `80%`; **Default** keeps the shipped policy, which follows each model's window. A model takes its own size first, then its provider's, then this one. **Provider and model sizes** lists every size set for a single provider or model, with a remove button, and adds a provider. A provider without a page of its own, such as the DeepSeek account, is set here.

**Recommended sizes** lists the user's models that have a better size than the default, the reason, and a link to its source: a price that rises for all input above a certain size, or a published measurement of how much a model still finds in a longer context. The button stages the size for those models only. The page shows the month in which the sources were checked.

On a provider page, **Automatic compaction** sets the provider's size and lists its models with their window, the size at which each one compacts, and a size of its own. A size above what a model can hold is lowered to the largest possible one, and the row says so. The row also says when a model never compacts automatically because its window is too small or unknown. A model that the provider no longer offers stays listed while it has a size, so the size can be removed.

### Choose who writes the summary, and how

**Summary model** uses the conversation's model unless another one is chosen. The conversation's model reuses the prompt cache; another model reads the whole history at full input price. A chosen model also offers its reasoning effort and **Use the conversation's model if it fails**.

**Summary prompt** starts as the shipped prompt. **Templates** replaces it with a coding handoff, a brief summary, one that keeps the wording, or one for research and writing; **Undo** brings back a prompt of your own that a template replaced. A prompt holds up to 20,000 characters; the editor counts them, and a longer prompt cannot be saved. The rules below the editor are always added and cannot be changed. For a request that applies to one compaction, type `/compact` followed by the request in the conversation.

Edits on the settings page wait for **Save**, and leaving the page drops them, so the link to the provider pages waits until the edits are saved or discarded. Saving keeps what another window changed meanwhile. When both changed the same setting, the first **Save** stores nothing and says so, and the next one overwrites. Sizes on a provider page and the display menu in the conversation apply at once.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row. The browser half has two modules that share the display components: `src/client/settings` imports from `src/client/progress` only through `src/client/contract/progress.ts`.

`src/client/progress` registers a layer in the `conversation.chat.node.frame` slot. The layer passes every row through except a running compaction, which it matches to the stream by compaction id or, for `/compact`, by command id. `createRunSource` opens `compactionControl.follow` with the first running row of a Session and closes it with the last, so an idle conversation holds no stream. The row keeps its native text until a matching frame arrives and after the stream failed. The card advances the elapsed time itself, because the Host sends no frame while the provider is silent. Every display keeps one height for the whole run.

`src/client/settings` binds the `compaction-control` namespace through `ctx.configForms` and mounts both surfaces and the navigation icon only while the Host serves it. The settings page registers in `settings.section` at order 24 and stages its edits in `CompactionPageController` over the shared `SettingsFormModel`; `providers` is staged as a list of size edits, and a save writes one path for each, so a size stored elsewhere meanwhile stays. A blank choice clears the stored field, or stores `''` when the deployment sets a value that would come back. The provider section registers in [`settings.models.provider-section`](../ui-settings-models/README.md) and writes one path per change, with the exact model id as one path element; clearing a size also removes the objects that only it filled. Writes run one after another, and a refused one is reported at its row.

`effectiveSize` repeats the Host's order of precedence with `compactAtTokens` from `dsh-compaction/compact-at`, over the window and limits that `compactionControl.describeProvider` returns. The page checks typed sizes with the same `parseCompactAt` that the Host uses.

`src/client/settings/balance` holds the presets and the pictures of the estimate. The estimate itself and the advice come from the client-safe entries `estimate` and `model-advice` of [`dsh-compaction-insights`](../../compaction/compaction-insights/README.md), so the preview and the user's own figures follow one calculation. `src/client/settings/usage` reads those figures through the `compactionInsights` Remote namespace when the page opens and after a change of the settings they depend on. `ModelFactsReader` reads windows and thresholds once per provider through `compactionControl.describeProvider`, and only for the estimated model and for providers that offer a model with advice.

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
- **Advice covers listed models** — `dsh-compaction-insights` knows a model by the start of its id. Prices and measurements change; a model that is not listed gets no recommended size and is estimated with cached input at a tenth of the input price.
- **Generic refusal text** — a refused save shows that the values were not stored, not the Host's reason, because the shared settings form reports only acceptance.
- **Fixed prompt limit** — the page checks a prompt against the shipped `maxPromptLength` of `dsh-compaction-control`, which the Host does not send to clients. A deployment with a smaller limit refuses a prompt that the page accepts, and the page never accepts more than 20,000 characters.
- **No saved prompt library** — the page keeps one prompt; the templates are fixed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
