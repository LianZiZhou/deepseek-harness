---
description: "Layered defaults for new Sessions: session mode, permission, model, reasoning effort, and starting text, for users who preset the message box and for maintainers who follow what a blank Session received."
kind: "package-reference"
---

# @deepseek-ai/dsh-session-defaults

English | [中文](README.zh.md)

## Summary

`dsh-session-defaults` decides what a new Session starts with: its session mode, permission preset, model, reasoning effort, and the text already in the message box. A user fills in any of these in five layers: for every Session, a workspace group, a workspace, a provider, or a model. The deployment's own defaults form a sixth layer. The order of the layers decides which value wins, and the user can change that order. A Session follows the layers until its first turn starts; a value that the user changes in the Session stays as it is.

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
      agentPreset: standard
      startText: { mode: replace, text: Reply in English. }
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

A layer sets any of `agentPreset`, `permission`, `model` (`provider` and `model`), `reasoningEffort`, and `startText`. The provider and model layers cannot set `model`. All fields are volatile. An `order` that omits or repeats a layer keeps the entry from activating; a hand edit that breaks a running entry is logged, and the previous settings stay in use.

<a id="combine-the-layers"></a>
### Combine the layers

Every field takes its value from the highest layer that sets it. `startText` can also be stacked: `append` adds a line below the text of the lower layers, and `replace` drops that text. The model comes from the layers that do not depend on a model; the provider and model layers of the result then join. When the user picks another model in a blank Session, the layers of that model apply.

A client can compute the same result with `planLayers`, `resolveDefaults`, and `conflictsOf` from the browser-safe entry [`./resolve`](src/resolve.ts). The `sessionDefaults` Remote namespace serves `read()` and `save({ settings, expectedRevision })`; the `session-defaults/changed` event tells clients to read again. A save based on an older revision fails with `session-defaults/conflict`, an unusable order with `session-defaults/invalid`, and settings that a `--patch` overlay fixes with `session-defaults/read-only`.

### Know when a value applies

| Situation | Result |
|---|---|
| A top-level Session is created | It starts with the values of the layers. A mode or model named by its creator stays |
| The settings, the ordinary defaults, or the groups change | Every open blank Session follows |
| The user changed a value in the blank Session | That value stays; the others keep following |
| A blank Session opens again after a restart | It is brought up to date, and the user's own changes stay |
| The first turn started | Nothing changes any more |
| A mode, permission, model, or effort is not available | It is skipped and logged once; the other values apply, and it applies as soon as it becomes available |
| A provider's model catalog does not answer within `catalogWaitMs` | The last answer is used. Without one, the Session is created with its other values and keeps its model; the model and effort of the layers apply when the answer arrives, unless the first turn started or the user picked a model |
| The Session belongs to a subagent | The layers do not apply |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The session mode decides which plugins an Agent mounts, so it is chosen before the Agent exists, by answering [`agent-preset/new-session`](../agent-preset-registry/README.md#use-this-package). The permission preset, the model, and the reasoning effort are written on `agent/created`, which the creator awaits, so no turn starts earlier. The only exception is a model catalog that does not answer in time: the catalog can come from the network, so a Session waits for it only up to `catalogWaitMs`, and the read continues in the background. Each value goes through the service that owns it: `agentPresets.select`, `permissionPresets.set`, and the Agent's own model selection. The deployment's default model is never changed.

What a Session received is recorded in the log-only event `session-defaults/applied`; nothing is written when the record would stay the same. A field belongs to the user when its current value differs from the last recorded one, or from the value it was created with when nothing is recorded. The `sessionDefaults` projection folds the record, serves the starting text to clients, and becomes null when the first turn starts.

A Session's workspace is the one that registered it, else the deepest one whose main directory contains the Session's directory, because a new Session is registered only after its creation.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config`, the service, its triggers, and its Remote methods |
| [`src/resolve.ts`](src/resolve.ts) | Which layers take part, the result of each field, and its conflicts |
| [`src/settings.ts`](src/settings.ts) | The default order and the checks of the stored layers |
| [`src/settle.ts`](src/settle.ts) | Whether a field of one Session follows or belongs to the user |
| [`src/bounded-reads.ts`](src/bounded-reads.ts) | Model catalog reads with a longest wait, and the last answer per model |
| [`src/session.ts`](src/session.ts) | The `session-defaults/applied` event and its projection |
| [`src/schema.ts`](src/schema.ts) | Config schemas of the layers |
| [`src/types.ts`](src/types.ts) | Types shared with clients |
| — | No runtime invariant companion is published; the layers are the Loader's Config, and each consumer service validates the value it receives. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Agent preset registry](../agent-preset-registry/README.md) — session modes and the extension point that chooses one.
- [Scenario kits](../scenario-kits/README.md) — sets of a mode, prompt templates, and Skill and MCP server lists that a user picks for one task.

-----

<a id="model-experience"></a>
## Model Experience

### Session start

#### What the model sees

Nothing from this package itself. The mode set by `agentPreset` decides the system prompt and the tools, as if the user had picked the mode. The text set by `startText` reaches the model only as part of the message that the user sends.

#### Token effect

None beyond the selected mode and the starting text that the user leaves in the message.

#### KV Cache effect

None. Every value is settled before the first request of the Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A named model that equals the default counts as unnamed** — when a program creates a Session with exactly the deployment's default model, the layers may replace that model.
- **Every way to create a Session counts** — Sessions created by webhooks, schedules, or messaging connectors start with the layers too, except for the starting text, which this package only publishes in the `sessionDefaults` projection for a client to put into its message box.
- **A turn can start before the first catalog answer** — a program that creates a Session and sends a prompt at once while the provider's model catalog is slow gets the deployment's default model for that Session. The missing answer is logged.
- **A closed blank Session picks its mode without its own model** — when a stored blank Session is reused, a mode set for the model the user had picked in it is applied just after it opens, not before.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
