---
description: "User-owned system-prompt override presets for users and maintainers choosing, authoring, or debugging a session's prompt transforms."
kind: "package-reference"
---

# @deepseek-ai/dsh-prompt-presets

English | [中文](README.zh.md)

## Summary

Customize a session’s system prompt with named presets. Each preset applies ordered rules to prepend or append text, replace the prompt, remove named sections, or rewrite matches. You can change the selection at any time. Presets that match the model and those you enable manually run in global order, after all other contributions and restoration of any `complete: true` section. The resulting prompt goes to the model. Limits apply on save. Rules that cannot run during assembly produce a warning and are skipped without failing the turn.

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

Mount this row wherever agents run and a settings provider is composed; it provides `ctx.promptPresets`, the store every preset is read from and written to. Without a settings provider the row never activates, because a preset store with nowhere to store presets is not a degraded mode worth running.

### Configure the roster

```yaml
- name: '@deepseek-ai/dsh-prompt-presets'
  config:
    default: ''
    presets:
      terse:
        name: Terse
        description: Short answers, no preamble.
        rules:
          - kind: append
            text: Answer in at most three sentences.
```

| Field | Default | Meaning |
|---|---|---|
| `presets` | `{}` | Every stored preset, keyed by id. Volatile: an edit reaches the running store without a remount |
| `default` | `''` | Preset stamped into a blank session; `''` stamps none. Volatile, as above |
| `protectedSections` | `['tools:ptc-only', 'tool:structured_output']` | Sections a `replace` keeps and a `remove` or `rewrite` may not target |
| `maxPresets` | `64` | Most presets one deployment stores |
| `maxRules` | `32` | Most rules one preset carries |
| `maxPatternLength` | `512` | Longest accepted regular-expression source |
| `maxTextBytes` | `16384` | Largest accepted rule text, in UTF-8 bytes. The shipped base bundle raises it to `65536` |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-prompt-presets) is the exhaustive source for every accepted field.

Presets are this entry's own Config, not a separate settings document. The editor writes them into the active profile's `cordis.patch.yml` through the settings forms, and the Loader commits the two volatile fields into the running store without remounting it. A deployment that composes no settings service still reads and applies presets; the roster reports `writable: false` and every write is refused with `prompt-preset/read-only`. Presets a bundle ships cannot be deleted through the store.

A `prompt-presets` section of the removed `$DSH_HOME/settings.yaml` is imported into this entry on the first boot after the upgrade, as every other section is.

### Write a rule stack

Rules apply in array order, and each one sees what the one before it produced — including a section it created.

| Kind | What it does |
|---|---|
| `prepend` | Adds one section ahead of everything, so its text opens the rendered prompt |
| `append` | Adds one section after everything, so its text closes the rendered prompt |
| `insert` | Adds one section directly behind the section `after` names; an anchor nothing carries warns and lands the text at the end |
| `replace` | Makes its text the whole prompt, keeping only protected sections |
| `rewrite` | Replaces all text of the named `section` in place; its ID and position stay the same. Protected sections are not valid targets |
| `remove` | Drops sections by exact name |
| `substitute` | Rewrites matching text; `sections` restricts it, and absent or empty means every section |

A `prepend` or `append` rule may set a whitespace-free `sectionId`. Omit it or leave it empty to use `prompt-preset:<kind>-<index>`. Two enabled creation rules may not claim the same ID. If creation would collide with a section in a task, the rule is skipped with a warning and the existing section is untouched.

Rule text is literal by default. Set `interpolate: true` on a text rule to resolve `{{provider}}`, `{{model}}`, and `{{cwd}}` in it; leaving it off is what keeps a pasted prompt containing braces from failing a turn. `enabled: false` keeps a rule stored without applying it.

### Choose presets for a session

A session runs an ordered stack of presets, recorded in its log as a `prompt-preset/active` event that lists the ids that apply from the next step and the hand-made toggles they were resolved from. `toggle(agent, id, 'on')` adds a preset whatever the model, `toggle(agent, id, 'off')` suppresses one the model matched, `toggle(agent, id, 'auto')` drops that choice, and `resetToggles(agent)` drops every one. `select(agent, id)` makes the session run exactly that preset and ignore model matching until the choice is handed back; `select(agent, null)` runs none. Unlike an agent preset there is no blank-session lock — swapping tools mid-conversation would strand logged tool calls, while the system prompt is a surface node the next step re-renders. A switch never rewrites what the model already saw; it applies from the next turn.

A blank session with no stack of its own is stamped when its agent is created, as an ordinary recorded stack: with the presets its model matches, else with its delegating parent's presets for a subagent child, else with the deployment `default`. A top-level session also gets the presets that [another plugin adds](#add-presets-from-another-plugin), such as a scenario kit's. A resumed or forked session therefore rebuilds the presets it actually ran rather than whatever the roster happens to say later. A session an earlier build recorded with a single `prompt-preset/selected` event resumes under that preset; on its next re-resolution the preset counts as chosen by hand unless it was the default or carries automatic selectors.

Any front door that dispatches the command registry — the Web composer and terminal front doors alike — also gets `/prompt-preset` when [`dsh-commands`](../../interaction/commands/README.md) is composed:

| Line | Effect |
|---|---|
| `/prompt-preset` | Reports the session's active presets, its hand-made toggles, the default, and the stored ids. |
| `/prompt-preset <id>` / `/prompt-preset off` | Makes the receiving session run exactly that preset, or none, as `select` does. |
| `/prompt-preset +<id> -<id>…` | Turns presets on or off in the receiving session, in order, as `toggle` does. |
| `/prompt-preset auto` | Drops every hand-made toggle, as `resetToggles` does. |
| `/prompt-preset default <id>` / `/prompt-preset default off` | Changes the default for new sessions through the settings forms; read-only without a settings service. |

Terminal front doors that complete command arguments get Tab completion of these words — preset ids with their descriptions, `off`, `auto`, `default`, and a `+<id>` and `-<id>` toggle per preset — from [`src/completion.ts`](src/completion.ts), which registers with dsh-TUI's optional `tuiCommandTrees` service when one is mounted and reads the live roster on every request.

`off`, `auto`, and `default` are keywords, so a preset stored under one of those ids is reachable only through the Remote API. The command is not `/preset`, because terminal front doors already use that name for agent presets and a registry command would shadow theirs.

### Select by model automatically

A preset may carry `autoSelect`, which names the model ids and the agent scopes that select it without a manual choice:

```yaml
presets:
  reasoner:
    name: Reasoner
    rules:
      - kind: append
        text: Think step by step before answering.
    autoSelect:
      models: ['deepseek-reasoner*']
      scopes: [main, subagent]
```

| Field | Meaning |
|---|---|
| `models` | Patterns compared case-insensitively against the whole model id and against the provider-qualified id `<provider>/<model>`; matching either form selects, so `magpie/*` names every model of one provider and `magpie/kimi/k3.1-pro` one exact route. `*` matches any run of characters; every other character is literal. At least one non-empty pattern, each at most `maxPatternLength` characters |
| `scopes` | `main` for every session that is not a subagent child, `subagent` for a session with `origin: 'subagent'`; list both for every agent. At least one, without repeats |

Every preset that matches applies, in the global order described in [Stack several presets](#stack-several-presets). A committed `model/selection` re-resolves the session's stack with its toggles kept; with nothing matched or turned on, the default applies. A changed stack is recorded as an ordinary `prompt-preset/active` event and applies from the next step. An edit to the roster and an update of the model catalog re-resolve every live session the same way.

<a id="stack-several-presets"></a>

### Stack several presets

Four optional fields decide how a preset joins a stack:

```yaml
presets:
  claude-house-style:
    name: Claude house style
    order: 10
    match:
      - family: claude
        version: '>=5'
      - vendor: anthropic
        scopes: [subagent]
    rules:
      - kind: append
        text: Prefer short paragraphs.
```

| Field | Meaning |
|---|---|
| `enabled` | `false` keeps the preset stored while no session runs it, automatically or by hand; absent means enabled |
| `order` | Whole number; presets apply in ascending order, absent reads as `0`, and a tie goes to the id that sorts first. `reorder(ids)` writes every listed preset's position in one write |
| `exclusive` | `true` makes the preset run alone when it applies; among several, the first in order wins |
| `match` | Selectors, any one of which applies the preset automatically. Each selector's fields must all hold: `vendor` (models.dev canonical id prefix, such as `anthropic`), `family` (a models.dev family or one of its `-`-separated prefixes, so `claude` covers `claude-haiku`), `version` (`5` matches 5 and 5.x; space-separated comparisons such as `>=5 <6` must all hold), `model` (an `autoSelect` pattern), and `scopes` (absent or empty means every agent). A selector with no model field matches every model in its scopes |

`autoSelect` stays valid and reads as one `model` selector per pattern, scoped as `autoSelect` is. A session's stack is the enabled presets that match plus those toggled on, minus those toggled off, in order; an exclusive preset among them runs alone; with none, the enabled `default` applies unless it is toggled off. Each preset applies over the previous one's result. With two or more in the stack, a preset's generated section names carry its id, as `prompt-preset:<id>:<kind>-<index>`, and its warnings name it; a `replace` rule that discards sections an earlier preset created warns `earlier-templates-replaced`. Anchor a rule to another preset's section through that section's explicit `sectionId`, which never changes.

`vendor`, `family`, and `version` are read from the [models.dev model catalog](../../llm/model-catalog-models-dev/README.md) through the optional `ctx.modelCatalog` service, which maps the session's provider and model to a catalog entry. This package makes no network request of its own. Where the catalog is not mounted, or does not know a route, selectors that name those fields match nothing; a deployment without a catalog whose enabled presets use them logs one warning. Catalog absence is a deployment fact rather than a misconfiguration of the preset, so the preset still loads and its `model` selectors still apply.

The [Library page](../../client/ui-prompt-preset/README.md) shows the model patterns one per line, offers the Host model catalog grouped by provider with a refresh action, where a provider checkbox toggles `<provider>/*` and a model checkbox toggles `<provider>/<model>`, shows a checkbox for each scope, and names a preset's models in its row.

<a id="add-presets-from-another-plugin"></a>

### Add presets from another plugin

[Session defaults](../session-defaults/README.md) and [scenario kits](../scenario-kits/README.md) add presets to a session through `registerDefaultsSource(source)`, which returns a function that removes the source. The source is a synchronous function of the session and its model. It runs each time the stack of a top-level session is resolved, and returns one of:

| Result | Effect |
|---|---|
| `{ mode: 'append', templates }` | The named presets join the presets that match the model or, when none matches, the `default` |
| `{ mode: 'replace', templates }` | The named presets take the place of the matching presets and the `default` |
| `undefined` | Nothing is added |
| `'pending'` | The session keeps its recorded stack until the source has a result |

Whenever the result for a live session changes, including after `'pending'`, the source calls `refreshSession(session)`, which resolves the stack again and records it when it differs. Results of several sources are joined, and one `replace` makes the joined result replace. Ids that are not stored or not enabled are ignored.

Hand-made choices come last: a preset toggled off does not run even when a source adds it, and `select` ignores every source. The added presets are not recorded as toggles, so a session follows its sources when they add others. Removing a source changes no session by itself.

`explainNewSession({ route, defaults, drafts })` returns the stack a new top-level session would run, why each preset runs or was dropped, and which of the added ids are unusable. It reads and writes no session.

### Preview before committing

`previewStack(agent, stack, signal)` previews an ordered list of preset documents, or the session's own stack with `null`, and attributes each created section with `fromTemplate` and `fromRule`. `preview(agent, document, signal)` returns the untransformed and candidate prompts using the finalizer the task would actually run. It includes variable expansion ranges, the rule that created each new section, and the IDs available before each applied or disabled rule. Previewing neither selects a preset nor records a model message.

### What a rule cannot do

Writes fail loud: an unusable pattern, a flag outside `gimsu`, a bound exceeded, a removal naming a protected section, or a default naming an absent preset all reject with `prompt-preset/invalid`. Assembly is contained: a rule that still cannot run is skipped with a warning, the rest apply, and a preset whose result could not render is dropped for that assembly alone.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Two decisions carry the package. The transform is registered through `ctx.systemPrompt.finalize()` rather than as a `system-prompt/assemble` listener, because a listener is neither last by contract nor able to outrank a registered `complete: true` section — the shipped `minimal` agent preset has one. And the preset a session runs is read from its durable `promptPreset` projection on every assembly rather than cached per agent, so resume and fork need no seeding code and the log is the only source.

One registration covers every session: the override is global and unscoped, and per-session behavior comes from reading each assembly's own agent. That also covers agents created before this row loaded.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service entry: `Config` with its two volatile fields, the final override, blank-session stamping, the `@Remote` face, the `/prompt-preset` command |
| [`src/completion.ts`](src/completion.ts) | `/prompt-preset` argument completion for terminal front doors, typed structurally against dsh-TUI's `tuiCommandTrees` |
| [`src/rules.ts`](src/rules.ts) | The rule vocabulary, `applyRules` for one preset, and `applyTemplates` for a stack; pure transforms over assembled sections |
| [`src/auto-select.ts`](src/auto-select.ts) | Model-pattern, selector, and version matching, `resolveTemplateStack`, and `explainTemplateStack`, which also gives the reasons; shared with the editor |
| [`src/defaults-sources.ts`](src/defaults-sources.ts) | The registered sources of added presets and how their results are joined |
| [`src/schema.ts`](src/schema.ts) | Runtime schemas plus the bounds and protections a schema cannot express |
| [`src/session.ts`](src/session.ts) | The `prompt-preset/active` event, the earlier `prompt-preset/selected` event it reads, and the `promptTemplates` and `promptPreset` projections |
| [`src/types.ts`](src/types.ts) | Client-safe wire payloads, failure codes, and declaration merges |
| — | No runtime invariant companion is published: the diagnostics companion reports faults loudly, and this package's one cross-check is deliberately warn-only (see [The committed-prompt check](#the-committed-prompt-check)). |

### The committed-prompt check

The registry publishes the preset's ordered sections as a complete prompt. Changing the preset republishes every section, and switching to the default prompt restores the registered sections.

The store compares the committed complete prompt's attributed text with the digests of the prompts it produced for that Session. It excludes supersession notices and skips ordinary section updates. A mismatch logs one warning per Session and the turn continues. Checking a complete prompt clears the digest set. Previews do not record digests.

### The render probe

`substitute` is the one rule that can produce text the registry cannot render: it can inject `{{` into a section that does interpolate. The override therefore renders its own result before returning it and, on a throw, returns the untransformed assembly with a `render-failed` warning. A stored document must never be able to make a session unrunnable.

### Why warnings are codes

Apply-time and preview warnings travel as a discriminant plus the rule or section that located it, never as a sentence. Product copy is locale-owned, so the client renders the wording; `detail` carries only non-localizable engine text, such as a regular-expression compiler message.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the package-level contract is not enough.

- [System-prompt subsystem](../../../docs/subsystems/system-prompt.md) — the assembly this package overrides, and the `PromptFinalizer` seam it occupies.
- [agent-preset-registry package](../agent-preset-registry/README.md) — the other per-session choice, and why that one locks after the first turn.
- [persona package](../persona/README.md) — the composition-authored persona a preset can override.
- [Final override Agent Note](../../../.agents/notes/implemented/architecture/2026-09-18-prompt-final-override.md) — why one contribution may have the last word.
- [Prompt-presets Agent Note](../../../.agents/notes/implemented/architecture/2026-09-19-user-owned-prompt-presets.md) — why a rule stack, why selection is free, and why writes fail loud while assembly does not.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-prompt-presets) — every accepted field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### The prompt transform

#### What the model sees

The model receives the assembled prompt after the rules of each preset in the session's stack run in order, preset by preset. With no preset, it receives the original assembly. A missing target or a collision skips the affected operation; if the resulting prompt cannot render, the model receives the untransformed prompt.

#### Token effect

Replaced rather than added: a stack decides the whole prompt, so the cost is its result rather than a delta. It is bounded by the deployment's `maxRules` and `maxTextBytes` per preset for what rules add, times the number of presets in the stack, and a `replace` can make the prompt smaller than it would otherwise be.

#### KV Cache effect

Prefix-stable while the stack and its presets' stored rules all stay put: an unchanged rendering leaves the system node untouched. A selection change, an edit to the selected preset, and a cleared selection each rewrite the rendered prompt, which the loop commits as a `system/message` replacement — invalidating reuse from the first changed token, and starting a new request series. Because a preset can rewrite the opening section, a change is more likely to move the earliest tokens than a contribution that only appends. A model switch, a roster edit, or a catalog update that changes the stack rewrites the prompt at the next step; a model switch does so at the same step the model changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when a prompt preset is a poor fit. They are current package constraints, not a task backlog.

- **A rule anchors to a section, never to an order** — `insert` places text behind a section it names by exact string, so a preset that wants a position rather than a neighbour, or a match on part of a name, has no way to ask for it. There is also no `before`: put the text after the preceding section instead.
- **`remove` matches exact names only** — no prefix or glob, because the preview lists every name and a second pattern grammar would add the regular-expression safety surface again for no new reach.
- **No preview without a live agent** — a preview assembles for the session's own scope, and a scope with no agent leaves `{{model}}` and `{{cwd}}` unregistered, so rendering would throw. The Library page previews against the task the main view shows.
- **No execution budget on a pattern** — length, rule count, and text size are bounded, but Node cannot time out a regular expression, so a pathological pattern hangs the turn of the person who wrote it. That argument holds only while presets stay local to their author; importing or sharing them needs a real budget first.
- **A write pins the whole preset map into the profile** — a Cordis patch replaces a complete entry config, so after the first edit, presets a later bundle version adds do not reach this profile until the entry's override is reset. A bundle preset is still refused for deletion, read from the inherited layer rather than from the live value.
- **A roster in the home patch is edited there; one in a `--patch` overlay is read-only here** — once `$DSH_HOME/cordis.patch.yml` sets this entry, the Library page and `/prompt-preset default` write into that file. A command-line overlay outranks every file the editor writes, so the editor refuses and the store reports `prompt-preset/read-only`, naming the files to edit by hand. Session switching still works. The refusal is recognized from the editor's message, the only signal it gives, and the roster still reports `writable: true` until a write is attempted.
- **Rules reach the prompt, never the tool schemas** — hiding a tool is `ctx.tools.restrict()`, which keeps presentation, lookup, and execution aligned; a preset that removed a tool's guidance section would leave the tool callable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
