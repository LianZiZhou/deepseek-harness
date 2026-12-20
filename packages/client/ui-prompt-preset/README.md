---
description: "The prompt-preset browser surfaces for users and maintainers editing rule stacks or switching a task's prompt preset."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-prompt-preset

English | [中文](README.zh.md)

## Summary

This package is the browser half of prompt presets: a settings page that lists presets in the order they stack, where each card switches on or off, drags to a new position, and opens in place into its model selectors, an ordered rule stack, and a live preview of the resulting prompt; and a switcher on the new-task screen and in the task header that shows the presets a task runs and toggles them for that task only. Edits are staged and written only on save, so a broken rule is refused beside its field rather than after a round trip. The preview is always the Host's answer, drawn against the task the main view shows, because which sections exist depends on that task. A deployment storing no presets renders neither surface.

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

Add the `dsh.client` row to the Web roster; there is nothing to configure. The node half is an empty `apply` so the plugin appears in the Loader, and the browser half registers two surfaces:

| Surface | Slot | Position |
|---|---|---|
| Settings section | `settings.section` | `id: 'prompt-presets'`, `order: 22` — after Agent presets, before Archived tasks |
| New-task switcher | `conversation.hero.controls` | `id: 'prompt-preset'`, `order: 10` — after the agent-preset chip |
| Task switcher | `conversation.session.header.actions` | `id: 'prompt-preset'`, `order: -9` — right after the agent-preset label |

Several presets can apply to one task: every enabled preset whose selectors match the task's model, in the listed order. Drag a card by its handle, or focus the handle and press the up or down arrow key, to move it; the order and the card's on/off switch are written at once through `promptPresets.reorder` and `promptPresets.update`, while everything inside the editor waits for Save. **Run alone when it applies** stores `exclusive`.

Under **Models**, choose what the preset applies to by itself. **Choose from catalog** opens the models.dev tree, vendor > family > version > model, read through `ctx.remote.modelCatalog` with a search box, the catalog's source and last check, and a button that downloads models.dev on the Host now. Ticking a vendor, family, or version stores a selector on that node, so it also covers models the catalog adds there later, and shows every node below it as covered. A model tick stores its exact model id. **Add by hand** takes any combination of vendor, family, version requirement such as `>=5 <6`, and model pattern. One pair of agent-kind checkboxes applies to every selector. **Model names** keeps the provider-route patterns and their provider checkboxes. The tree re-reads on the Host's `model-catalog/updated`.

A save closes the editor on its card; Cancel, a second Edit, or opening another preset asks before dropping unsaved edits. All surfaces read one roster over `ctx.remote.promptPresets` and refresh together on a `settings/document-updated` for the `prompt-presets` namespace, on the Host's own `prompt-preset/changed`, and on `connection/reset`.

The preview applies the draft **With this task's presets**, at its own position among the enabled presets the shown task runs, or **This preset alone**, through `promptPresets.previewStack`. When several presets applied, each section a preset's rule created names that preset, a warning from another preset names it, and a `replace` rule that discards what earlier presets added is marked beside that rule.

Open a row under **Sections** to read its full text in a dialog. Under **Prompt**, choose **Text only** or **Group by ID** to read the complete sections in model order. Expand or collapse individual groups or all of them. **Show changes** compares the draft with the same task without a preset. Hover or focus an expanded variable value to see its original placeholder, such as `{{model}}`.

Filter rule targets by ID. If an ID is absent, enter it manually, for example when writing a preset for a different task. Editing a section and inserting after one take one target; removal and find-and-replace allow multiple selections that remain selected across searches.

### The switcher is a control, not a label

The agent-preset surfaces split into a before-the-fact chip and a read-only header label, because a task's composition is fixed once it starts. A prompt preset is not: the system prompt is re-rendered every step, so the header offers a live menu and the copy says a change applies from the next turn and leaves sent messages alone. The chip names the first preset the task runs and how many more follow. In the menu, a running preset carries a check; choosing one turns it off for this task, choosing another turns it on, and the menu stays open for the next one. A preset switched on or off by hand says so; **Let the model decide** drops those choices through `resetToggles`, and **No preset** runs none. The control takes each neighbor's geometry: the agent-preset chip's on the new-task screen, and the agent-preset label's smaller size in the header.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | `apply`: dictionaries, both slot registrations, refresh wiring, preview targeting |
| [`src/client/section-store.ts`](src/client/section-store.ts) | The settings section's controller: roster, one draft, dialogs, debounced preview |
| [`src/client/seat-store.ts`](src/client/seat-store.ts) | The switcher's controller: the menu roster and the toggle, reset, and select writes |
| [`src/client/models-dev-store.ts`](src/client/models-dev-store.ts) | The models.dev tree, its status, and the manual refresh |
| [`src/client/match-model.ts`](src/client/match-model.ts) | Pure selector model: the selector of each tree node, picked or covered, chips, search |
| [`src/client/MatchEditor.tsx`](src/client/MatchEditor.tsx) | Selector chips, agent kinds, the catalog tree, and the hand-written selector form |
| [`src/client/preset-model.ts`](src/client/preset-model.ts) | Pure draft model and the checks that decide whether Save is offered |
| [`src/client/PromptPresetSection.tsx`](src/client/PromptPresetSection.tsx) | The page: preset cards in the Models page's list form with drag reordering, the in-place editor, dialogs |
| [`src/client/RuleCard.tsx`](src/client/RuleCard.tsx) / [`RuleFields.tsx`](src/client/RuleFields.tsx) | Rule controls, fields, and searchable section selection |
| [`src/client/PromptPreview.tsx`](src/client/PromptPreview.tsx) | Warnings, the section list, and the final prompt |
| [`src/client/TextArea.tsx`](src/client/TextArea.tsx) | Package-local multi-line field |
| [`src/client/locales.ts`](src/client/locales.ts) | The one home of this surface's copy |
| — | No runtime invariant companion is published: this package owns presentation and staging only, and every fact it renders is the Host's. |

### Why the preview is a Host call

A browser-side rule engine would be a second implementation of `applyRules`, and the two would drift. Instead the draft is sent as a document — not a stored id — so an unsaved edit is what the person sees, and the Host answers with the same transform a step would apply. Edits debounce, a monotonic generation drops a late reply, and the timer is cleared on teardown.

### Why rule text renders literally

Section and prompt text go into `<pre>`, never `MarkdownText`. A prompt carries `{{…}}` groups, fences, and headings that a Markdown renderer would interpret; the point of this pane is showing exactly what the model receives.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [prompt-presets package](../../preset/prompt-presets/README.md) — the Host store, the rule semantics, and the failure policy this page surfaces.
- [Prompt-presets subsystem](../../../docs/subsystems/prompt-presets.md) — the wire payloads both halves pass.
- [ui-agent-preset package](../ui-agent-preset/README.md) — the mode surfaces this one sits beside, and why that choice locks where this one does not.
- [Web Client architecture](../../../docs/subsystems/web-client.md) — the slot, props, and store discipline every surface here follows.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the prompt preset a task runs under; the preset it selects owns every model-facing effect.

#### KV Cache effect

None directly. A switch made here writes through the Host, whose own contract records that a changed selection rewrites the committed `system/message` and starts a new request series.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The preview needs an open task** — it assembles for one task's own scope, so the page says so rather than guessing when the main view shows none.
- **Rules reorder by buttons** — presets drag, but rules inside a preset keep per-rule move buttons, which a keyboard reaches without a drag affordance.
- **A model tick matches one model id spelling** — the stored pattern is the catalog id, such as `claude-sonnet-5-5`; a gateway that spells it `anthropic/claude-sonnet-5.5` is not matched. A version or family tick, which reads the catalog lookup instead, covers both.
- **The multi-line field is package-local** — `ui-primitives` ships no `TextArea`, and the two raw textareas elsewhere are different controls; promoting one belongs to the first change that genuinely needs it in two packages.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
