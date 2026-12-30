---
description: "The Subagent settings page on the dsh web client's Plugins page: delegation depth and capacity over the subagent namespace, and the default Subagent model and the models agents may choose over subagent-model-selection, on one page with one save."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-subagent

English | [中文](README.zh.md)

## Summary

Open **Plugins** in the sidebar and select **Subagent** in the Official group to set how deep and how wide delegation may go, which model subagents use by default, and which models agents may choose for their subagents. The page groups the two Host namespaces, `subagent` and `subagent-model-selection`, under one save; it exists while the Host serves either and shows the sections it serves.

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

**Limits** holds **Maximum recursion depth** and **Subagent parallelism limit** side by side, stacking on narrow screens; the information button beside each label discloses its rule — a two-row depth example, and the count that capacity bounds — and a draft that is not a whole number in range blocks the save and says so under the field. Depth yields to a tool's own maximum; capacity counts every live subagent under one main agent across all levels, the main agent excluded.

**Model selection** starts with **Allow agents to choose models for Subagents**. Turning it on shows the list of authorized models. Turning it off hides the list and retains the selections. If model selection is already enabled in an older configuration, **Save** is available once to apply the default model authorization. Opening the page writes nothing.

**Default Subagent model** stays on the second row in both modes. It applies when the agent omits a model and the delegation tool has no model of its own. Choose **Same as parent agent** to clear the override. A model no provider advertises appears in this menu only if it is the saved default or the default selected in the current draft. If the catalog fails to load, choose **Retry** in the menu in either mode. The menu stays open and shows a spinner in place of **Retry** for at least 800 ms.

While the switch is on, the **Same as parent agent** checkbox above the list belongs to no provider. It follows the calling Agent's current model. The default is always checked and locked, even when it is the parent model, and bulk steps leave it alone. You can save with just the default. Choosing another default restores the previous item's manual selection, including after saving and reopening the page.

The list below holds the models agents may choose. A row's checkbox is the setting itself, and the save bar counts the models added and removed. Providers that share a display name carry their provider IDs in parentheses, here and in the default model menu.

- **Groups** follow the provider that serves a model or, with **By vendor**, the maker models.dev names. A header selects its whole group from the checkbox and folds it from the rest of the line; a folded group names its selected models. A list above 20 models starts with groups above eight folded, and a list above 100 with every group folded. A provider that failed to load comes first with its error and **Retry**; routes the Host stored but no adapter advertises come last under **Saved but currently unavailable** and stay removable, except the current default, which needs another default first. Bulk steps never add such a route to a selection that names a listed model.
- **Search and filters** cover names, ids, providers, vendors, and descriptions, plus reasoning, image input, and unsaved changes; **Selected** leaves only the selected models. The result is computed when a condition changes, so a row stays in place after its checkbox is cleared. The toolbar appears above four models and, with the group headers, stays in view while the page scrolls.
- **Bulk steps** apply to the whole result, folded groups included: **Select all**, **Invert**, and **Clear**. Shift+click repeats the last click's change on everything between the two rows; a folded group counts as a whole, and a shorter range gives back the models it no longer covers.
- **Keys** on the focused row: ↑, ↓, Home, and End move; ← and → fold; Space selects; Shift+↑ and Shift+↓ extend a range; Ctrl or ⌘ with A selects all or clears, with Shift+I inverts, and with Z undoes one step. Choosing another default forgets the earlier steps. `/` focuses the search. The keyboard button lists them on the page and is absent on touch screens.

One **Save** writes both sections through their own namespaces, each fenced by the revision its draft read. The writes are independent: a section the Host refuses keeps its draft with the failure reported while the other lands, and a model draft a newer Host revision superseded is reported as a conflict to discard rather than overwriting the newer routes. Leaving the page drops every draft.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row the client module system serves the browser half for. The browser half binds each namespace through `ctx.configForms.get`: `SubagentLimitsCardController` stages the limits over the shared `SettingsFormModel` of `ui-primitives`, with a field spec that admits safe whole numbers at or above each field's floor; `SubagentModelSelectionCardController` keeps its own draft because its selections save as one revision-fenced `mutate` (clearing the default route unsets it), joins the stored routes with the catalog of the `modelDirectories` service from `ui-model-selection`, and drops its draft on a connection reset. That service holds the catalog the chat model menu shows and refreshes it on every Host event that can change it, stored credentials included, so the page subscribes to none of them. `model-list.ts` computes the groups and the selection rules without React; `SubagentModelList` renders them in the shared `SelectionList` of `ui-primitives`, which owns the folds, ranges, and undo steps, and stages every change as one complete selection through `selectModels`. `subagentCardFace` composes the two into the one face `SubagentCard` renders inside the shared `SettingsForm`, whose save validates both and writes the dirty ones. The page registers into the Plugins page's `plugins.item` slot through `ctx.configForms.whileServed` over both namespaces.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and the `plugins.item` slot the page registers into.
- [ui-settings](../ui-settings/README.md) — the settings scope and the served-namespace watch the page rides.
- [ui-primitives](../ui-primitives/README.md) — the settings form model and fields the limits section renders.
- [ui-model-selection](../ui-model-selection/README.md) — the `modelDirectories` service whose catalog the list shows.
- [tool-subagent](../../subagent/tool-subagent/README.md) — the delegation tools that register both namespaces.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side settings surface that registers no model surface.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Clearing the default restores the deployment value** — **Same as parent agent** removes the user override; a composition that sets its own `defaultModel` falls back to that route, which the page reports as a failed save.
- **A vendor is known only through models.dev** — a model that catalog does not list, or any model of a composition without `dsh-model-catalog-models-dev`, is grouped under **Unknown vendor**.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
