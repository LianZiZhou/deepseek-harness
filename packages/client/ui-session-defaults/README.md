---
description: "The Composer presets page in the dsh web client's Settings, and the opening text it puts into blank Sessions. For users who preset the composer of new Sessions, and for maintainers of the page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-defaults

English | [中文](README.zh.md)

## Summary

Open **Settings → Composer presets** to choose what the composer of a new Session starts with: Session mode, permission, model, reasoning effort, and opening text. The page shows that composer, and clicking a control sets it for one layer: all Sessions, a Workspace group, a Workspace, a provider, or a model. The package also puts the resulting opening text into blank Sessions. [`dsh-session-defaults`](../../preset/session-defaults/README.md) stores the layers and applies the other values.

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

The opening text of a layer is added after the text of lower layers or replaces it. A blank Session that is open in the browser receives the combined text in its empty composer. Until the user edits it, the text follows the layers and the chosen model. A text that the user edited or deleted does not return to that Session, also after a reload.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half is an empty `apply`, present only so the package holds a Loader row. The browser half registers `SessionDefaultsPage` into `settings.section` at order 20.5, after Session modes, with its icon and the `settings.sessionDefaults` dictionary.

`SessionDefaultsController` owns the saved view and the edits, and reads and saves them through `ctx.remote.sessionDefaults`. [`preview.ts`](src/client/preview.ts) derives everything shown from the resolver that the Host uses, `@deepseek-ai/dsh-session-defaults/resolve`; a drag calls it with the order that a drop would produce. Names and choices come from the services of the composer: `ctx.sessionModes`, `ctx.permissionDefaults`, and `ctx.modelDirectories`. [`fields.ts`](src/client/fields.ts) and [`layers.ts`](src/client/layers.ts) hold the fields and layers as tables.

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
- **The record of dropped texts belongs to one browser** — another browser or device can place a deleted text into the same blank Session again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
