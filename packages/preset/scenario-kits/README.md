---
description: "Scenario kits for users and maintainers who start tasks with a ready-made Agent preset, prompt templates, and Skill and MCP server lists for one kind of work."
kind: "package-reference"
---

# @deepseek-ai/dsh-scenario-kits

English | [中文](README.zh.md)

## Summary

`dsh-scenario-kits` stores scenario kits and applies them to Sessions. A kit names an Agent preset, a permission, a model with its reasoning effort, the text a new Session starts with, ordered prompt templates, a Skill list, and an MCP server list for one kind of work, such as Office, Coding · Frontend, or Coding · Backend. Each part is optional. A kit can include several kits in order, and a project can set a default kit. The package owns no capability itself: applying a kit records the kit in the Session log and hands each part to the service that owns it.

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

Mount the row where Agents run and a settings provider is composed; it provides `ctx.scenarioKits`. The `dsh-web-app` bundle mounts it as `scenario-kits` and ships one kit, Office, which uses Agent Mode (`ptc`) and adds the packaged `office` Skill.

### Configure kits

```yaml
- id: scenario-kits
  name: '@deepseek-ai/dsh-scenario-kits'
  config:
    kits:
      coding:
        name: Coding
        icon: code
        agentPreset: ptc
        permission: workspace-write
        model: { provider: deepseek, model: deepseek-v4-pro }
        reasoningEffort: high
        startText: { mode: append, text: 'Fix ' }
        promptTemplates: [house-style]
        skills: { mode: add, items: [git-workflow] }
      coding-frontend:
        name: Coding · Frontend
        includes: [coding]
        skills: { mode: only, items: [react-patterns] }
        mcp: { mode: only, items: [browser] }
    alwaysOn:
      skills: [dsh-doc]
```

| Field | Default | Meaning |
|---|---|---|
| `kits` | `{}` | Every stored kit, keyed by an id that matches `[a-z0-9][a-z0-9-]*`. Volatile: an edit reaches the running store without a remount |
| `projectDefaults` | `{}` | Each project's private default kit, keyed by Workspace id. Volatile, as above |
| `alwaysOn` | `{ skills: [], mcp: [] }` | Skills and MCP servers an `only` list never excludes |
| `maxKits` | `64` | Most kits one deployment stores |
| `maxItems` | `128` | Most entries one kit's template, Skill, or MCP server list holds |
| `maxStartTextLength` | `16384` | Most characters one kit's start text holds |
| `catalogWaitMs` | `100` | Longest wait for a provider's model catalog when a kit's model is checked, in milliseconds |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-scenario-kits) is the exhaustive source for every accepted field.

Each kit has a `name` and optionally a `description`, an `icon` (`layers`, `code`, `globe`, `database`, `terminal`, `mail`, `plan`, or `users`), `includes`, `extends`, `agentPreset`, `permission`, `model`, `reasoningEffort`, `startText`, `promptTemplates`, `skills`, and `mcp`. A `reasoningEffort` without a `model` belongs to the model the Session already has. `startText` is placed in the composer of a new Session by [session defaults](../session-defaults/README.md); without that package it has no effect. The Library page writes kits into the active profile's `cordis.patch.yml` through the settings forms, as prompt presets are stored; a kit a bundle ships cannot be deleted. The Coding examples above are not shipped because their Skills and templates are not part of any bundle: add them on the Library page or in this Config once those Skills and templates exist.

### Choose a list mode

A Skill or MCP server list has a `mode` the author chooses; there is no default.

| Mode | The Session's set |
|---|---|
| `add` | The project's set plus every listed item, including an item the library-wide switch or a project override turns off |
| `only` | The listed items, plus the `alwaysOn` items and the items the project's own files provide (`.dsh/skills`, `.agents/skills`, `.dsh/mcp.json`) where the lower layers include them; every other item is excluded |

Layers apply in this order, each over the previous result: the [capability library](../../workspace/capability-library/README.md)'s library-wide switch, the project override, the kit, and the Session's own temporary prompt-template toggles.

### Combine kits in order

Use `includes: [frontend, backend]` to combine kits. A legacy `extends` names the first parent, before `includes`. Each dependency contributes once, before its dependents. If both parents include `base`, the order is `base`, `frontend`, `backend`, then the current kit. The recorded `chain` lists these ids in reverse, starting with the selected kit.

Prompt templates, Skills, and MCP servers each retain the first occurrence of every id or name. The last explicit Agent preset, permission, and model in expansion order win, and so does the last reasoning effort, except that a kit which sets a model without an effort drops an inherited effort. Start texts are joined in expansion order; a kit whose `startText` uses `replace` drops the texts before it. For each list, a kit can explicitly choose `only` or `add` without replacing inherited items. If its direct parents supply different modes, including inherited modes, the kit must choose one.

Self-references, repeated direct references, missing kits, cycles, and unresolved list modes fail validation before saving or applying. Errors identify the affected path.

### Apply a kit

`apply(agent, kit)` applies a kit to the receiving Session, and `apply(agent, null)` clears it. The Session records a `scenario-kit/applied` event with the kit id and its expansion, so a resumed or forked Session keeps the lists it ran under even after the stored kit changes. Then:

- A blank Session is composed under the kit's Agent preset through `agentPresets.select`; a Session that has started keeps its preset, and the result reports `locked`.
- A blank Session also takes the kit's permission, model, and reasoning effort. A started Session keeps its own, and the result reports `locked` for each one that differs. A model or effort that the provider's catalog does not offer, and a permission preset that refuses the change, report `unavailable` and leave the Session's value; the other parts still apply. A catalog that does not answer within `catalogWaitMs` does not hold the model back.
- The kit's prompt templates join the Session's stack beside the templates that match its model, and the previous kit's templates leave it. They reach [prompt presets](../prompt-presets/README.md) through a session defaults source, so they are not hand-made toggles: turning one off by hand works, and clearing the kit keeps every toggle the user made. The stack applies in the global template order.
- The Skill and MCP server lists become the Session's layer in the capability library, which recomputes the Session's set. A started Session's model receives one notice that names the listed items whose availability changed.

A subagent child uses its delegating parent's Skill and MCP server lists when it records no kit of its own; it takes no other part of the kit.

The event also records its `origin`: `user` for `apply`, `default` for a default kit. `chosen` in the Session state and in the `scenarioKit` projection is true only after a choice in the Session, including the choice of no kit; default kits leave such a Session alone.

### Set a project default

`setProjectDefault({ workspaceId, kit, layer })` sets or clears a project's default kit. The `private` layer is this profile's `projectDefaults`; the `shared` layer is `<projectRoot>/.dsh/scenario-kit.json`, which a team can commit; a private default wins. A new blank top-level Session of the project that recorded no kit choice starts with the default, including its permission, model, and reasoning effort. The shared file has this form:

```json
{
  "version": 1,
  "default": "coding-frontend"
}
```

A shared file that is not JSON or fails this form fails loud with `scenario-kit/invalid-shared-default`, naming the file.

A kit that only the shared file selects gives no permission: the file comes with the repository, so opening a project cannot change what its Sessions may do. The Session records the expansion without a permission. Applying the same kit by hand does set its permission.

While [session defaults](../session-defaults/README.md) runs, it decides the default kit of every new Session from its layers, and each project's private default is stored and read there. This package then hands over through `driveDefaults(driver)` and applies no default itself; when that plugin stops, it takes the choice back.

### Missing referents

A kit names Agent presets, permission presets, prompt templates, Skills, and MCP servers that other services supply. The roster flags each missing one on its kit (`missing`), the store logs every kit with missing referents once the application has started, and `apply` refuses such a kit with `scenario-kit/missing-referent` before recording anything. A project default naming such a kit is not applied and logs a warning. Previews also distinguish items switched off in the library (`disabled`) and project MCP definitions that need trust (`untrusted`). A model that the provider's catalog does not offer is listed separately (`unavailable`); a catalog that has not answered lists nothing. None of these three grants trust or prevents kit selection.

### Export and import

`exportYaml(kits)` renders a YAML document whose `kits` mapping holds the named kits and their ancestors; an empty list exports every kit. `importYaml({ yaml, replace })` stores the document's kits in one write and reports the imported kits, the kits it skipped with the reason, and the imported kits whose referents this deployment lacks. A kit is skipped when its fields are invalid, its id belongs to a shipped kit, it is already stored and `replace` is off, or its references or list modes fail the same checks as a save. When replacing stored kits, a validation error prevents the batch from overwriting any stored document.

### Remote API

| Method | Effect |
|---|---|
| `list({ workspaceId? })` | Every kit with its expansion, missing referents, and source, and the project's default |
| `get(kit, workspaceId?)` | One kit row |
| `preview(kit, document, { workspaceId? })` | Check the draft in the same project as the list and the import report, without storing it |
| `save(kit, document, expectedRevision?)` | Create a kit or replace one wholesale |
| `deleteKit(kit)` | Delete a user kit that no other kit references, and the private defaults that name it |
| `setProjectDefault(request)` | Set or clear a project's default in one layer |
| `exportYaml(kits)` / `importYaml(request)` | YAML exchange |
| `sessionState(agent)` / `apply(agent, kit)` | Read or change the receiving Session's kit; `apply` returns the outcome of the Agent preset, permission, model, and reasoning effort |

Writes fail with `scenario-kit/read-only` without a settings service or when a home patch or `--patch` overlay sets this entry, and with `scenario-kit/conflict` when the supplied revision is stale or the settings change between validation and commit.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service entry: Config, default kits, application, the capability-library layer, the `@Remote` face |
| [`src/stored-kits.ts`](src/stored-kits.ts) | Stored kits and private defaults: reads, validation, and writes through the settings service |
| [`src/session-fields.ts`](src/session-fields.ts) | Writes a kit's Agent preset, permission, model, and reasoning effort into a blank Session |
| [`src/referents.ts`](src/referents.ts) | Checks that the names a kit refers to exist, are switched on, and are trusted |
| [`src/project-default.ts`](src/project-default.ts) | The `.dsh/scenario-kit.json` file |
| [`src/driver.ts`](src/driver.ts) | The operations exchanged with a plugin that decides default kits |
| [`src/importing.ts`](src/importing.ts) | Which kits of a YAML import are accepted |
| [`src/expand.ts`](src/expand.ts) | Dependency order and list modes shared by validation, preview, and application |
| [`src/schema.ts`](src/schema.ts) | Runtime schema and the checks it cannot express |
| [`src/session.ts`](src/session.ts) | The `scenario-kit/applied` event and the `scenarioKit` projection |
| [`src/yaml.ts`](src/yaml.ts) | The YAML exchange document |
| [`src/types.ts`](src/types.ts) | Client-safe payloads, failure codes, and declaration merges |

### Ordering

Applications to one Session run one at a time. The event is appended before the parts are handed on, so the capability-library layer, which reads the `scenarioKit` projection, sees the new lists when the library recomputes the Session. A project default is applied from `agent/created` in the same per-Session queue. When another plugin drives default kits, `apply` runs inside that plugin's queue for the Session, so a kit the user picks and a default recomputed at the same moment cannot interleave.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Prompt presets](../prompt-presets/README.md) — the templates a kit adds.
- [Session defaults](../session-defaults/README.md) — default kits per model, provider, Workspace, and Workspace group, and the preview of a new Session.
- [Agent preset registry](../agent-preset-registry/README.md) — why the preset part applies only to blank Sessions.
- [Capability library](../../workspace/capability-library/README.md) — the Session layer the lists become.
- [Agent-preset UI](../../client/ui-agent-preset/README.md#scenario-kits) — the Web kit picker and the Library's Scenario kits page.

<a id="model-experience"></a>
## Model Experience

### Kit application

#### What the model sees

Nothing from this package directly. The model sees the Agent preset's tools and prompt, the prompt templates' transforms, and the Skill catalog and MCP tools the capability library admits. A kit's start text is a draft in the composer; the model sees it only as part of a message the user sends. Applying a kit to a started Session adds the capability library's notice naming the listed items whose availability changed.

#### Token effect

None of its own; an `only` list usually shrinks the Skill catalog and the MCP tool list.

#### KV Cache effect

Applying a kit to a blank Session changes nothing the model has read. Applying one to a started Session changes the system prompt when it changes the template stack, and the tool list when it changes MCP visibility, so the next request shares no cached prefix past the first changed token.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Template order is global** — a kit's `promptTemplates` list decides which templates it adds, not the order they apply in; the stack applies in the prompt-preset store's global order.
- **Sessions recorded by an earlier build keep its toggles** — an event without `origin` recorded the kit's templates as hand-made toggles, so the next kit change removes them, including one the user had also turned on by hand.
- **A picked kit changes the composer text only through session defaults** — without that package, `startText` is stored and previewed but never filled in.
- **Referents are checked against the Host's lists** — a Skill the Host's Skill registry does not list counts as missing even if a client-side source supplies it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
