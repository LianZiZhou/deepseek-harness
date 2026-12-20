---
description: "The model-facing skill catalog and loader tool for users and maintainers understanding what agents see, or configuring the session skill catalog."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-skill

English | [中文](README.zh.md)

## Summary

Agents can discover and load skills during a session. For every Agent in the scope where the `skill` tool is registered, model-invocable skills or incomplete discovery produce a durable catalog before the first request. The tool loads full instructions; users can invoke user-invocable skills with `/name`. The catalog lists every name and keeps descriptions, ranked by recent use, within a budget of `catalogBudgetRatio` of the context window, at most `catalogBudgetMaxTokens`. Later entry changes append a change notice; completeness changes and compaction append a full replacement catalog. Incomplete discovery publishes confirmed skills with a warning, including when none are confirmed. Configure `catalogDescriptionMaxLength` to cap each description.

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

Skill discovery, catalog updates, and explicit skill invocation use the Session's current working directory, or the checkout of the execution host its calls target, such as after `change_host`: the lookup names that execution host so a provider reads project skills there while installed skills stay on the local host. While the optional `ctx.execHostPolicy` service of the [tool execution hosts plugin](../../experimental/exec-host-policy/README.md) reports that the model can switch hosts, a loaded skill's base directory names its host. While it reports that the model cannot switch hosts, the selected execution host is the agent's only machine: the catalog, the `skill` tool, and `/name` invocation keep only skills whose resources are in a directory on that host or at a URL, or that have no resource base, and the filesystem provider reads that host's home skill roots instead of this machine's.

Mount the plugin alongside the skill registry to give agents a session skill catalog and the `skill` loader tool. It requires `ctx.agents`, `ctx.tools`, and `ctx.skills`.

### When to choose it

Use it when agents should discover and load skills during a session. Skip it when skill loading is handled by another consumer or not needed at all — without it, providers and the registry still work, but nothing renders a catalog or a tool for the model.

### Mount and configure

Load the plugin together with the skill registry and at least one provider. The configuration caps each rendered description, sets the catalog's description budget, and excludes skills.

```yaml
- name: '@deepseek-ai/dsh-skill'
- name: '@deepseek-ai/dsh-skill-filesystem'
- name: '@deepseek-ai/dsh-tool-skill'
```

| Field | Default | Meaning |
|---|---|---|
| `catalogDescriptionMaxLength` | `500` | Maximum normalized description length rendered in the session catalog; minimum 3 |
| `excludedSkills` | `[]` | Exact skill names this tool omits from the session catalog, named loads and user `/name` invocations, in addition to the Skills the [capability library](../../workspace/capability-library/README.md) excludes from the Session's set while it is mounted |
| `catalogBudgetRatio` | `0.02` | Share of the step model's context window that the descriptions of one full catalog or change notice may use, greater than 0 and at most 1 |
| `catalogBudgetMaxTokens` | `5000` | Ceiling of that budget in estimated tokens (4 characters each); the budget itself when the model reports no context window |
| `usageWindowDays` | `30` | Days of recorded `skill` uses that rank which descriptions a budgeted list keeps; with the capability library mounted, at most its `usageRetentionDays` |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-skill) is the exhaustive source for every accepted field.

### What the model gets

- **A session catalog.** For every Agent in the scope where the `skill` tool is registered, when either model-invocable skills exist or discovery is incomplete, the agent receives a durable user-role message before its first request, listing every confirmed skill's name; descriptions are kept in order of recorded use until the budget is spent, and the remaining names share one line; a non-empty catalog tells the model to load a skill with the tool before acting on it, and never to infer instructions from the summary alone.
- **A loader tool.** The model calls `skill` with the exact skill name and receives the full instruction body plus resource guidance in a canonical `<skill_content>` block; the result is retained as ordinary tool history.
- **Explicit user invocation.** A `/name` token in direct user input that names a user-invocable skill injects that skill's instructions into the step, without the model having to load it.
- **Live catalog updates.** Later membership, description, or model-invocability changes append a change notice naming added, changed, and removed skills, with the descriptions of added and changed skills within the budget. A completeness change, or a step after compaction removed the catalog from the context, appends a full replacement catalog.

### Observable success and failures

Loading a listed skill returns its full instructions; the model sees one canonical shape whether the load came from the tool or from a user's explicit invocation. An invalid name reports `Error: invalid arguments: invalid skill name "<name>"`, an unknown name reports the skill is unknown or no longer available, and a skill disabled for model invocation reports it is not available for model invocation. The catalog is omitted entirely when no catalog was ever published and discovery is complete with no model-invocable skills; after a catalog has been published, removing every skill instead appends a change notice that lists every removed name. Every listed name loads, including one listed without its description. A scope that restricts the `skill` tool, or registers its own `skill`, still receives this plugin's catalog.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the catalog and the invocation boundary are built; the observable behavior is fully covered in [Use this package](#use-this-package) and the Model Experience section below.

### Design concept

The package is built on two ideas. First, the catalog is a durable projection, diffed by a digest over the published entries and completeness rather than the rendered prose, so the `<system-reminder>` framing can never force a republish and consumers never re-parse the `<available_skills>` block. Second, one canonical rendering serves both load paths — the tool result and the user-explicit injection — through `renderSkillContent` shared from `dsh-skill`, so the model sees the same `<skill_content>` shape regardless of who initiated the load.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: tool registration, catalog and gesture pre-step listeners, rendering and digest |
| [`src/budget.ts`](src/budget.ts) | Description budget, ranking, change computation, and catalog and change-notice lines |

### Catalog lifecycle

At each eligible `agent/pre-step` in the scopes that inherit its registration, the plugin snapshots the calling session's skill catalog, filters to model-invocable skills, and compares a digest of the entries and completeness against the newest visible `skill-catalog` message in the session log. Every catalog record stores the complete resulting catalog as `entries`, so the newest visible record is the catalog the model holds while a visible full catalog precedes it. When the digest changed and both observations are complete, it hands the `enter` decision a change notice whose source also records `changes`; otherwise, including when compaction removed the full catalog from the surface, it publishes a full catalog. The description budget is `min(floor(catalogBudgetRatio * contextWindow), catalogBudgetMaxTokens)` for the step's model route, read through the optional `ctx.llm`; it covers the listing lines, not the fixed framing. Descriptions are kept in order of recorded uses over `usageWindowDays`: the capability library's host-wide `skill` call counts while it is mounted, otherwise this Session's own `skill` calls and `/name` invocations. Uses are read only when a list exceeds its budget, and a full list that fits keeps every description, so the rendered text matches the unbudgeted catalog. Source `omitted` names the entries a message listed without a description. An incomplete snapshot publishes its readable entries with a discovery warning and durable `incomplete: true` source metadata, including when no entries remain. Completeness participates in the digest, so recovery clears the warning even when the entries stay the same; incomplete observations are retried rather than cached. The listener runs only for Agents in the scope where the plugin registered its tool, so the plugin works mounted globally or inside one agent's composition; it reads no tool registry, so a scope that restricts or shadows the tool still receives the catalog.

### Invocation boundary

The `/name` gesture listener scans only claimed user messages: a whitespace-bounded token naming a user-invocable skill in the workspace catalog injects the same `<skill_content>` rendering as a `user`-role instructions context appended after every other injection. Unknown names and user-disabled skills stay ordinary prose. This is the only entry point for `disable-model-invocation` skills, which the catalog and the `skill` tool never expose.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the registry vocabulary behind the catalog to the exact tool schema and the design rationale.

- [Skill subsystem reference](../../../docs/subsystems/skills.md) — the registry and provider vocabulary behind the catalog.
- [skill package](../skill/README.md) — the registry and the shared `renderSkillContent` rendering.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-skill) — the exact `skill` schema the model receives.
- [User-explicit skill invocation Agent Note](../../../.agents/notes/archived/feature/2026-08-08-user-explicit-skill-invocation.md) — the `/name` gesture design.

-----

<a id="model-experience"></a>
## Model Experience

### Session catalog

#### What the model sees

For every Agent that inherits this plugin's `skill` registration, including one that restricts or shadows the tool, if either model-invocable skills exist or discovery is incomplete, the agent receives the catalog template below as a durable user-role message before the first request, with one described line per sorted skill whose description fits the budget and, when some do not fit, the name-only line below naming the rest. Later membership, description, or model-invocability changes append the change notice template below; completeness changes and the first step after compaction removed the catalog append a replacement using the same `<available_skills>` envelope, and an empty replacement carries an explicit instruction not to use older names. The template's closing sentence is the rule against double-loading: the user-explicit gesture boundary (the pre-step listener below) injects the same `renderSkillContent` output (shared from `@deepseek-ai/dsh-skill`) inline, and the catalog tells the model to follow that block instead of re-loading the skill through the tool; the replacement-catalog template carries the same anti-double-loading rule in both arms, including the emptied catalog.

##### Incomplete discovery notice

```markdown
Some skills could not be checked. Only confirmed skills are listed; a lower-priority definition of the same name may be selected when a preferred source is unavailable. Discovery will be retried on the next request.
```

##### Initial empty incomplete catalog

```markdown
No skills could be confirmed in this discovery attempt.
Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.
```

##### Empty incomplete replacement

```markdown
No skills could be confirmed in this discovery attempt. Do not use names from earlier skill catalogs.
```

##### Name-only line

```markdown
- Listed by name only to fit the catalog budget; call the `skill` tool with one of these names to read its instructions: `<name>`, `<name>`
```

##### Change notice template

```markdown
<system-reminder>
The available skill catalog changed. Apply these changes to the latest available-skills list in this session:

<skill_catalog_changes>
<change-lines>
</skill_catalog_changes>

Use only names that remain available. A skill listed without a description can still be loaded with the `skill` tool by its exact name. If the user names an available skill, or the task clearly matches its description, call the `skill` tool with the exact name before acting.
A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.
</system-reminder>
```

##### Change lines

A notice's change lines hold only the groups that changed; an added or changed skill whose description does not fit the budget appears as its name alone.

```markdown
Added:
- `<name>`: <normalized-and-capped-description>
- `<name>`
Description changed:
- `<name>`: <normalized-and-capped-description>
Removed, no longer available: `<name>`, `<name>`
```

##### Skill catalog template

```markdown
<system-reminder>
A skill is a reusable set of task-specific instructions. The following skills are available in this session:

<available_skills>
- `<name>`: <normalized-and-capped-description>
</available_skills>

If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.
A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.
</system-reminder>
```

#### Token effect

The listing lines of a catalog stay within the description budget, `min(2% of the context window, 5,000)` estimated tokens by default, plus a few tokens per name that the budget cannot exclude; no initial catalog tokens are sent when discovery is complete and empty; an Agent whose scope restricts or shadows the tool still receives the catalog. Each entry change adds one retained change notice sized by the changed entries; a completeness change or compaction adds one full catalog; incomplete discovery adds a warning.

#### KV Cache effect

The initial durable catalog is appended after the existing reusable prefix. Dynamic changes append change notices after that catalog without resending it, so earlier reusable tokens stay byte-identical while each notice and later turns form a new suffix. Rankings and the budget are read only when a full catalog or notice is built, so neither changes text already sent. A new or resumed instance with a changed digest may affect cache reuse from the newly appended catalog position.

### Tool schema

#### What the model sees

The model sees the generated [`skill` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-skill).

#### Token effect

Fixed schema cost per request where the tool is visible.

#### KV Cache effect

Prefix-stable while the tool definition and visibility are unchanged. Shadowing, restrictions, or plugin lifecycle changes may invalidate reuse from this schema.

### Tool result

#### What the model sees

A successful call uses the result template and the provider-managed, directory, URL, or opaque resource guidance below. While the model can switch hosts, the first line of the directory guidance ends with `on host "<host>"`, and the result value's `resourceBase.host` holds that host name.

##### Skill result template

```markdown
<skill_content name="<escaped-name>">
<skill_resources>
<resource-guidance>
</skill_resources>

<skill_instructions>
<provider-owned-instruction-body>
</skill_instructions>
</skill_content>
```

##### Provider-managed resource guidance

```markdown
Resources for this skill are managed by provider "<provider>".
Load referenced resources only as needed.
```

##### Directory resource guidance

```markdown
Base directory for this skill: <path>
Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.
```

##### URL resource guidance

```markdown
Base URL for this skill: <url>
Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.
```

##### Opaque resource guidance

```markdown
Resources for this skill: <description>
Load referenced resources only as needed.
```

#### Token effect

Loaded instructions are data-dependent tool-result tokens, resent on later steps until compaction; no duplicate `agent.inject()` copy is made.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

Invalid or stale selections return exactly `Error: invalid arguments: invalid skill name "<name>"` as `ToolArgsError` with `INVALID_ARGS`, or `Error: skill "<name>" is unknown or no longer available` and `Error: skill "<name>" is not available for model invocation` as `SkillError` with `SKILL_NOT_FOUND` and `SKILL_NOT_MODEL_INVOCABLE`. Provider-thrown lookup text is data-dependent and receives the same `Error: <message>` wrapper.

#### Token effect

Only a failing call adds these retained tokens.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### User-explicit invocation injection

#### What the model sees

A whitespace-bounded `/name` token anywhere in a claimed user message, naming a user-invocable skill in the workspace catalog, injects that skill's full `<skill_content>` rendering (the exact result-template shape above) as a `user`-role instructions context appended after every other injection of that step — background first, the material to act on last. Only direct user input is scanned, the check runs on the loaded definition, and unknown or user-disabled names stay ordinary prose. This is the sole entry point for `disable-model-invocation` skills, which the catalog and the `skill` tool never expose; the catalog's closing sentence tells the model to follow the injected block instead of re-loading it.

#### Token effect

Each gesture adds one rendered skill body to that turn as injected context — the same size as the tool result for the same skill, paid deterministically at the user's request instead of at the model's discretion. Repeated gestures for one skill within one step inject once.

#### KV Cache effect

Append-only; the injection lands after the reusable request prefix inside the step's message batch and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the catalog or the loader is a poor fit. They are current package constraints, not a task backlog.

- **The catalog omits `whenToUse`, source, and provider metadata** — routing is based only on name and a capped description; `whenToUse` remains provider metadata and is not rendered by the loaded wrapper either.
- **Loaded instruction bodies have no size cap** — a provider can return a skill large enough to consume substantial next-step context; only catalog descriptions are truncated.
- **Resources are guidance, not attachments** — the tool reports a base directory/URL/opaque hint but neither enumerates nor fetches referenced files for the model.
- **Loading is one-shot text** — there is no partial, streaming, or cached-content handle when a remote provider is slow or a skill body is large.
- **Change notices accumulate until compaction** — each notice stays in context, and the model must combine the catalog with every later notice; only compaction or a completeness change sends one full catalog again.
- **Ranking without the capability library sees one Session** — without it, the first catalog of a new Session has no recorded uses and keeps descriptions in catalog order.
- **The catalog follows the registration, not the tool the model can call** — an Agent whose scope restricts `skill`, or registers a different `skill`, still receives this plugin's catalog, so its summaries can point at a tool the Agent cannot call or that another plugin answers.
- **A skill of this machine can hide one of the selected host** — the host filter runs after the registry resolves duplicate names, so while a selected execution host is the agent's only machine, a winning same-name skill of this machine, such as one registered in a preset scope, hides both. Project skills outrank the other skill sources within one layer.
- **Bodies are not versioned** — body-only edits do not change the catalog digest or notify the model; a later tool call reads the current provider content while earlier tool results remain historical facts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
