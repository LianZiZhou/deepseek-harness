---
description: "Layered defaults for new Sessions: scenario kit, session mode, permission, model, reasoning effort, starting text, and prompt presets, for users who preset new Sessions and for maintainers who follow what a blank Session received."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-defaults

English | [中文](README.zh.md)

## Summary

`dsh-session-defaults` decides what a new Session starts with: its scenario kit, session mode, permission preset, model, reasoning effort, prompt presets, and the text already in the message box. A user fills in any of these for every Session, a workspace group, a workspace, a provider, or a model. The deployment's own defaults form a sixth layer. The order of the layers, which the user can change, decides which value wins. A Session follows the layers until its first turn; a value the user changes in it stays. A preview shows everything a new Session would get, and from which layer.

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

The Web and Desktop apps mount the row as `session-defaults`, with every layer empty. Edit the layers in **Settings → Composer presets**, which [`dsh-client-ui-session-defaults`](../../client/ui-session-defaults/README.md) provides, in the row's configuration, or through the [Remote methods](#combine-the-layers). With empty layers, Sessions start exactly as they do without this package.

### Configure

```yaml
- id: session-defaults
  name: '@deepseek-ai/dsh-session-defaults'
  config:
    user:
      kit: office
      agentPreset: standard
      startText: { mode: replace, text: Reply in English. }
      promptPresets: { mode: append, items: [house-style] }
    providers:
      deepseek:
        models:
          deepseek-v4-pro:
            permission: read-only
            startText: { mode: append, text: Think before you edit. }
```

| Field | Default | Meaning |
|---|---|---|
| `order` | `default`, `user`, `group`, `workspace`, `provider`, `model` | Every layer exactly once, from the lowest to the highest priority |
| `user` | `{}` | Values for every Session |
| `groups.<id>` | unset | Values for the workspaces of one group |
| `workspaces.<id>` | unset | Values for one workspace |
| `providers.<id>.defaults` | unset | Values for every model of one provider |
| `providers.<id>.models.<model>` | unset | Values for one model |
| `catalogWaitMs` | `100` | The longest wait, in milliseconds, for one answer from a provider's model catalog while a Session is created; at most 60000 |

A layer sets any of these fields:

| Field of a layer | Value |
|---|---|
| `kit` | The id of a [scenario kit](../scenario-kits/README.md); `''` means no kit |
| `agentPreset` | The id of a session mode |
| `permission` | The name of a permission preset |
| `model` | `provider` and `model`. The provider and model layers cannot set it |
| `reasoningEffort` | An effort of the model |
| `startText` | `mode` (`replace` or `append`) and `text` |
| `promptPresets` | `mode` (`replace` or `append`) and `items`, the ids of [prompt presets](../prompt-presets/README.md) |

All fields of the entry are volatile. An `order` that omits or repeats a layer keeps the entry from activating; a hand edit that breaks a running entry is logged, and the previous settings stay in use.

<a id="combine-the-layers"></a>
### Combine the layers

Every field takes its value from the highest layer that sets it. `startText` and `promptPresets` can also be stacked: `append` adds to what the lower layers give, `startText` on a line of its own, and `replace` drops it. The `default` layer includes the prompt presets that match the model and the deployment's default prompt preset, so a `replace` above that layer drops those too. The order in which prompt presets apply comes from the presets themselves.

The model comes from the layers that do not depend on a model; the provider and model layers of the result then join. When the user picks another model in a blank Session, the layers of that model apply.

A client can compute the same result with `planLayers`, `resolveDefaults`, and `conflictsOf` from the browser-safe entry [`./resolve`](src/resolve.ts), which also has `layersUsing`, `withTarget`, and `withoutTarget` for an editor that lists, adds, and removes the layers a kit or prompt preset is a default of. The `sessionDefaults` Remote namespace serves `read()`, `save({ settings, expectedRevision })`, and [`preview(request)`](#preview-a-new-session); the `session-defaults/changed` event tells clients to read again. A save based on an older revision fails with `session-defaults/conflict`, an unusable order with `session-defaults/invalid`, and settings that a `--patch` overlay fixes with `session-defaults/read-only`.

### Set a kit as a default

A Session uses one kit: that of the highest layer that names one. The kit's values join directly below that layer, so a value of the layer itself wins over the kit, and the kit wins over every lower layer. A kit that a higher layer overrides gives nothing. The Session records the kit, which also gives it the kit's Skill and MCP server lists.

A kit can set the model, and the model decides which provider and model layers join, so the layers are resolved in two steps:

1. The layers that do not depend on a model choose the kit and the model.
2. The provider and model layers of that model join, and the kit is chosen again. A kit that one of these two layers names never sets the model, and the model of step 1 stays even when its kit is overridden here.

A kit that the user picks in the Session, including the choice of no kit, stands above every layer. Without a kit, the values are those that the layers themselves give.

The default kit of a workspace is the `kit` of its workspace layer. The private default that scenario kits offers for a workspace is this same value; the first save moves the private defaults stored by scenario kits here. The workspace's shared file `.dsh/scenario-kit.json` is used when the workspace layer names no kit. A kit that only this file selects gives no permission, and the kit that would apply without the file still gives its own, so a file that comes with a project does not decide a permission. It can choose a model, and the layers of that model then apply, including a permission the user set there.

A kit that is not stored, or that names something the deployment does not supply, is skipped and logged once, and the kit of the next lower layer is used. Deleting a kit clears it from every layer. A prompt preset that is not stored or not enabled is skipped as well, and the others apply.

<a id="preview-a-new-session"></a>
### Preview a new Session

`preview(request)` returns everything a new top-level Session would get. It writes no Session and no setting.

| Request | Meaning |
|---|---|
| `workspaceId` | The workspace of the Session; without it, the Session belongs to none |
| `route`, `kit` | The model and the kit the user picks in the Session; `kit: null` is the choice of no kit |
| `settings` | Layers to use instead of the saved ones |
| `capabilities` | Unsaved Skill and MCP server switches of groups and workspaces, as `{ groups, workspaces }` |
| `draftKit`, `draftPromptPreset` | An unsaved kit or prompt preset as `{ id, document }`, used instead of or beside the stored ones |

| Result | Meaning |
|---|---|
| `session` | The mode, permission, model with its effort, and starting text the Session gets |
| `resolved` | For each field, the result and every layer that gives a value; `via` names the kit a value comes from |
| `conflicts` | The fields where the value of a layer or its kit is overridden by a different one; the `default` layer does not count |
| `skipped` | The values that do not apply, with the reason |
| `kit` | The kit, the layer that chose it, its contents, and its items that are switched off, not trusted, or not offered |
| `promptPresets` | The prompt presets that run, with every reason, and those that an exclusive preset or a `replace` drops |
| `capabilities` | Every Skill and MCP server, whether the Session can use it, the highest layer that decides so, and in `overridden` the lower layers that say the opposite |

`kit`, `promptPresets`, and `capabilities` are absent when there is no kit or the package that owns them is not composed. A preview fails with `session-defaults/unknown-workspace`, with `session-defaults/invalid` for an unusable order, with `scenario-kit/invalid` for an unusable draft kit, and with `capability-library/invalid-shared-layer` when the project file of Skill and MCP server switches is unusable. Unsaved switches fail with the errors that saving them would give. `session-defaults/changed` also fires when the models, permissions, kits, prompt presets, or Skill and MCP server switches behind a preview change, and when a late model catalog answers.

<a id="skills-and-mcp-servers"></a>
### Skills and MCP servers

The switches of groups and workspaces are not in the settings of this package. The [capability library](../../workspace/capability-library/README.md#group-layers) stores them, and an editor saves them with its `layers()` and `saveLayers()`, which have a revision of their own. This package supplies the order: a group's switches are above both switches of the workspace when `group` is above `workspace` in `order`. The other layers have no switches of their own; a kit brings its lists.

To clear a layer, save the settings without it and save empty switches for it. To restore the default order, save `DEFAULT_ORDER` from `./resolve`.

### Know when a value applies

| Situation | Result |
|---|---|
| A top-level Session is created | It starts with the values of the layers. A mode or model named by its creator stays |
| The settings, the ordinary defaults, or the groups change | Every open blank Session follows |
| The user changed a value in the blank Session | That value stays; the others keep following |
| A blank Session opens again after a restart | It is brought up to date, and the user's own changes stay |
| The user picks or clears a kit in the blank Session | The Session gets the values of that choice; values the user changed by hand afterwards stay |
| The first turn started | Only prompt presets still follow the settings and the Session's model. Its kit and every other value stay |
| A mode, permission, model, effort, kit, or prompt preset is not available | It is skipped and logged once; the other values apply, and it applies as soon as it becomes available |
| A provider's model catalog does not answer within `catalogWaitMs` | The last answer is used. Without one, the Session is created with its other values and keeps its model; the model and effort of the layers apply when the answer arrives, unless the first turn started or the user picked a model |
| The Session belongs to a subagent | The layers do not apply |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The session mode decides which plugins an Agent mounts, so it is chosen before the Agent exists, by answering [`agent-preset/new-session`](../agent-preset-registry/README.md#use-this-package). The permission preset, the model, and the reasoning effort are written on `agent/created`, which the creator awaits, so no turn starts earlier. The only exception is a model catalog that does not answer in time: the catalog can come from the network, so a Session waits for it only up to `catalogWaitMs`, and the read continues in the background. Each value goes through the service that owns it: `agentPresets.select`, `permissionPresets.set`, and the Agent's own model selection. The deployment's default model is never changed.

[Scenario kits](../scenario-kits/README.md) hands over its default kits through `driveDefaults`: this package chooses the kit, scenario kits records it and checks what it names. A change of kit made by the user runs in the same per-Session queue as this package's own writes. [Prompt presets](../prompt-presets/README.md) reads the added presets through `registerDefaultsSource`, a synchronous call, so the answer for each Session is worked out beforehand; a blank Session whose model has just changed answers `'pending'` until its layers are resolved again. Both packages, and the capability library, are optional.

The preview runs the same steps as a new Session: `planLayers` and `resolveDefaults`, the availability checks, `explainNewSession` of prompt presets, and `previewSession` of the capability library.

What a Session received is recorded in the log-only event `session-defaults/applied`; nothing is written when the record would stay the same. A field belongs to the user when its current value differs from the last recorded one, or from the value it was created with when nothing is recorded. The `sessionDefaults` projection folds the record, serves the starting text to clients, and becomes null when the first turn starts.

A Session's workspace is the one that registered it, else the deepest one whose main directory contains the Session's directory, because a new Session is registered only after its creation.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, the service, its triggers, and its Remote methods |
| [`src/resolve.ts`](src/resolve.ts) | Browser-safe entry of the resolution and of the operations on settings |
| [`src/plan.ts`](src/plan.ts) | Which layers take part, the winning kit, and where its values join |
| [`src/merge.ts`](src/merge.ts) | The result of each field, its sources, and its conflicts |
| [`src/settings.ts`](src/settings.ts) | The default order and the checks of the stored layers |
| [`src/targets.ts`](src/targets.ts) | The layers a kit or prompt preset is a default of, and how to add or remove one |
| [`src/stored-settings.ts`](src/stored-settings.ts) | Reads and writes the layers in the configuration |
| [`src/planner.ts`](src/planner.ts) | The layers of one Session without the kits, models, and efforts that cannot be used |
| [`src/place.ts`](src/place.ts) | The workspace and group of a Session |
| [`src/session-values.ts`](src/session-values.ts) | Checks and writes the mode and the permission |
| [`src/kit-link.ts`](src/kit-link.ts) | The connection to scenario kits |
| [`src/template-source.ts`](src/template-source.ts) | The prompt presets of each Session, as prompt presets reads them |
| [`src/prompt-preset-plan.ts`](src/prompt-preset-plan.ts) | The prompt presets of a new Session, with reasons |
| [`src/preview.ts`](src/preview.ts) | The complete result for a new Session |
| [`src/settle.ts`](src/settle.ts) | Whether a field of one Session follows or belongs to the user |
| [`src/bounded-reads.ts`](src/bounded-reads.ts) | Model catalog reads with a longest wait, and the last answer per model |
| [`src/session.ts`](src/session.ts) | The `session-defaults/applied` event and its projection |
| [`src/schema.ts`](src/schema.ts) | Config schemas of the layers |
| [`src/types.ts`](src/types.ts), [`src/preview-types.ts`](src/preview-types.ts) | Types shared with clients |
| — | No runtime invariant companion is published; the layers are the Loader's Config, and each consumer service validates the value it receives. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent preset registry](../agent-preset-registry/README.md) — session modes and the extension point that chooses one.
- [Scenario kits](../scenario-kits/README.md) — sets of defaults, prompt templates, and Skill and MCP server lists for one kind of work.
- [Prompt presets](../prompt-presets/README.md) — rules on the system prompt, and the order and matching of several presets.
- [Capability library](../../workspace/capability-library/README.md) — which Skills and MCP servers a Session can use.

-----

<a id="model-experience"></a>
## Model Experience

### Session start

#### What the model sees

Nothing from this package itself. The mode set by `agentPreset` decides the system prompt and the tools, as if the user had picked the mode. The prompt presets change the system prompt, and the kit decides the Skill catalog and the MCP tools, as their packages describe. The text set by `startText` reaches the model only as part of the message that the user sends.

#### Token effect

None beyond the selected mode, prompt presets, and kit, and the starting text that the user leaves in the message.

#### KV Cache effect

None at the start: every value is settled before the first request of the Session. When the user picks another model in a started Session, the prompt presets of that model's layers replace those of the previous one and the system prompt changes at the next step, as it does for presets that match a model by themselves. A change to the settings that adds or removes a prompt preset for a started Session does the same.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A named model that equals the default counts as unnamed** — when a program creates a Session with exactly the deployment's default model, the layers may replace that model.
- **Every way to create a Session counts** — Sessions created by webhooks, schedules, or messaging connectors start with the layers too, except for the starting text, which this package only publishes in the `sessionDefaults` projection for a client to put into its message box.
- **A turn can start before the first catalog answer** — a program that creates a Session and sends a prompt at once while the provider's model catalog is slow gets the deployment's default model for that Session. The missing answer is logged.
- **A closed blank Session picks its mode without its own model** — when a stored blank Session is reused, a mode set for the model the user had picked in it is applied just after it opens, not before.
- **An open blank Session keeps its Skill and MCP server switches** — a changed switch, group, or layer order reaches new Sessions only, while the kit and the other defaults of a blank Session follow, so such a Session can differ from the preview.
- **Settings and switches are saved one after the other** — they have separate revisions, so the second save can be refused after the first one succeeded.
- **Edits of `.dsh/capabilities.json` outside the app are not announced** — a client reads the preview again to see them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
