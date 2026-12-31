---
description: "The Composer presets page in the dsh web client's Settings, and the opening text it puts into blank Sessions. For users who preset the composer of new Sessions, and for maintainers of the page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-defaults

English | [中文](README.zh.md)

## Summary

Open **Settings → Composer presets** to choose what the composer of a new Session starts with: Session mode, permission, model, reasoning effort, and opening text. The page shows that composer, and clicking a control sets it for one layer: all Sessions, a Workspace group, a Workspace, a provider, or a model. The package also puts the resulting opening text into blank Sessions, and gives the kit and prompt preset editors their **Default for** list and **Final result**. [`dsh-session-defaults`](../../preset/session-defaults/README.md) stores the layers and applies the other values.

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

The Web and Desktop apps mount the row as `ui-session-defaults`. Choose the layer to edit at the top of the page, then click a control of the composer below it. The icon beside a value names the layer it comes from: blue is the layer being edited, gray is another layer, and an orange dot means that the value covers a different value of a lower layer. Click the icon to go to that layer. The eye chooses another model for the preview only.

The list under the composer shows every layer from the highest priority to the lowest. Drag a row by its handle, or press Up or Down on the handle, to change the order. During a drag, the composer and the list already show the result of dropping the row there. **Default** holds the values of General settings, Session modes settings, and the last used model; it can move but is not edited here. A line above the list names the layers that keep a value of the edited layer from being used, and its button moves the edited layer to the top.

Nothing is written until **Save**. Unsaved edits remain when Settings closes and are lost when the page reloads. A permission that asks for confirmation in the composer asks here before it enters the edits. If the settings changed elsewhere, saving is refused, the edits stay, and **Reload** replaces them with the saved settings. The page is read-only when the deployment has no settings service.

The opening text of a layer is added after the text of lower layers or replaces it. A kit that a layer uses also supplies values; its icon names the kit and the layer.

A blank Session that is open in the browser receives the combined text in its empty composer. Until the user edits it, the text follows the layers and the chosen model. A text that the user edited or deleted does not return to that Session, also after a reload.

### Defaults of a kit or prompt preset

The Library editors of [kits](../ui-agent-preset/README.md#scenario-kits) and [prompt presets](../ui-prompt-preset/README.md) show **Default for**, which lists the layers whose new Sessions use the item. Each layer has one kit, so adding a layer that already uses another kit shows which one saving replaces. A layer can have several prompt presets, and the menu of a layer chooses whether they add to those of lower layers or replace them. A menu of more than ten layers can be searched by layer, provider, or model. In the kit and prompt preset lists, each row shows the layers that use it.

**Final result** shows what a new Session gets after every layer, kit, and prompt preset applies, with unsaved edits included: the composer, prompt presets, Skills, and MCP servers, each with the layer that decided it. Choose another Workspace or model to see the result there. Values that are skipped or not used are listed with the reason.

### Use the shared parts in another plugin

`ctx.defaultTargets` edits the layers that use one item. `edit(kind, id)` returns an editor whose `store` holds the draft; `change` edits it, `revert` reloads it, `save(id)` writes it and resolves to whether that succeeded, and `close` releases it. Omit `id` for an item that is not stored yet, and pass its new id to `save`. `forget({ kind, id })` removes the item from every layer before it is deleted, and returns `undefined` on success. The service is optional: read it with `ctx.get('defaultTargets')`.

| Factory slot | Shows | Props |
|---|---|---|
| `sessionDefaults.targets` | **Default for** | `targets`, `disabled`, `onChange`, `onReload`, and `builtin` for a deployment default that can be removed |
| `sessionDefaults.result` | **Final result** | `draft` (`kind`, `id`, `document`) and `targets` |
| `sessionDefaults.usedBy` | The layers that use a list row's item, as saved | `item` (`kind`, `id`) |
| `sessionDefaults.kitComposer` | The composer that edits a kit's mode, permission, model, effort, and opening text | `values`, `inherited`, `disabled`, `onChange` |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row. The browser half registers `SessionDefaultsPage` into `settings.section` at order 20.5, after Session modes, with its icon and the `settings.sessionDefaults` dictionary.

`SessionDefaultsController` owns the saved view and the edits, and reads and saves them through `ctx.remote.sessionDefaults`. [`preview.ts`](src/client/preview.ts) derives everything shown from the resolver that the Host uses, `@deepseek-ai/dsh-session-defaults/resolve`; a drag calls it with the order that a drop would produce. Names and choices come from the services of the composer: `ctx.sessionModes`, `ctx.permissionDefaults`, and `ctx.modelDirectories`. [`fields.ts`](src/client/fields.ts) and [`layers.ts`](src/client/layers.ts) hold the fields and layers as tables.

[`targets-store.ts`](src/client/targets-store.ts) implements `ctx.defaultTargets` on the same controller. **Final result** renders the Host's `sessionDefaults.preview` answer for the draft item and draft layers; the browser does not merge kits or prompt presets itself. Edits are debounced, only the newest answer is shown, and changes of the settings, kits, prompt presets, or connection request it again.

[`opening-text.ts`](src/client/opening-text.ts) follows the `sessionDefaults` projection of each blank Session and initializes its composer. The text it placed and the texts that the user dropped are kept per Session in local storage under `dsh.session-defaults.opening-text.<sessionId>` until the Session starts. It registers the placed text with the conversation, so an untouched opening text is not [a draft of the user](../ui-conversation/README.md#unsent-drafts).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [session-defaults](../../preset/session-defaults/README.md) — how layers combine and when a Session stops following them.
- [ui-settings](../ui-settings/README.md) — the Settings shell and the `settings.section` slot.
- [ui-conversation](../ui-conversation/README.md) — the composer that receives the opening text, and its drafts.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the session-defaults plugin, which applies the saved mode, permission, model, and effort; an opening text reaches the model only as part of a message that the user sends.

#### KV Cache effect

None. The page changes no Session that has started.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Opening text needs an open browser page** — a Session created through another client or the command line starts without it.
- **Final result still counts a deployment default preset that is being removed** — it leaves the result after **Save**.
- **The record of dropped texts belongs to one browser** — another browser or device can place a deleted text into the same blank Session again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
