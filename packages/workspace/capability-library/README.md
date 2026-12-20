---
description: "Skill and MCP server switches with per-project overrides for users and maintainers who decide which capabilities a Session gets, or who build management views on the library."
kind: "package-reference"
---

# @deepseek-ai/dsh-capability-library

English | [中文](README.zh.md)

## Summary

The capability library decides which Skills and MCP servers each Session can use. Every item has one library-wide switch, and every project can override it with on, off, or inherit. A project override lives privately in DSH home or in the project's committable `.dsh/capabilities.json`; the private one wins. A Session takes its set from the Workspace that contains its working directory when it first needs it, and keeps that set until a write applies a change immediately, which also tells its model. `ctx.capabilityLibrary` lists items with their origin, project state, and recent call counts for management views.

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

Mount the library once per Host, beside the storage domain facility. The Web and Desktop profiles mount it as the `capability-library` row of [`dsh-web-app`](../../bundle/web-app/README.md). It reads the optional [Workspace registry](../workspace/README.md), [Skill registry](../../skill/skill/README.md), [MCP manager](../../mcp/mcp-manager/README.md), tool service, and Agent registry when they are mounted; without the Workspace registry every Session uses the library-wide switches alone.

### When to choose it

Choose it when users switch Skills or MCP servers on and off globally or per project. Keep [`excludedSkills`](../../skill/tool-skill/README.md#use-this-package) for a deployment that hides Skills from every user, and an MCP entry's `enabled` for a server that must not connect at all.

### Mount and configure

```yaml
- id: capability-library
  name: '@deepseek-ai/dsh-capability-library'
  config:
    usageRetentionDays: 30
```

| Field | Default | Meaning |
|---|---|---|
| `usageRetentionDays` | `30` | Days of daily call counts kept in DSH home; older days are deleted when the library opens, and call-count requests may sum at most this many days |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-capability-library) is the exhaustive source for every accepted field.

### Layers and precedence

An item is a Skill addressed by its skill name or an MCP server addressed by its `serverName`. The library resolves an item for a Session from the first layer that names it: the project's private override, the project's shared override, the library-wide switch; an item no layer names is enabled.

| Layer | Stored in | Keyed by |
|---|---|---|
| Library-wide switch | DSH home, `capability_library` storage domain | item |
| Private project override | DSH home, `capability_library` storage domain | Workspace id, then item |
| Shared project override | `<projectRoot>/.dsh/capabilities.json` | item |

The project root is the nearest directory at or above the Workspace directory that holds `.git`, the rule project Skill discovery uses, or the Workspace directory itself. A Session belongs to the Workspace with the longest directory that contains its working directory. The shared file has this form; writing the last override away deletes it:

```json
{
  "version": 1,
  "skills": { "pdf": "off" },
  "mcp": { "github": "on" }
}
```

A shared file that is not JSON, fails this form, or names an invalid item fails loud with `capability-library/invalid-shared-layer`, naming the file: listing the project, writing its shared layer, and starting a Session in it all reject until the file is fixed or deleted.

### What changes for a Session

The [skill tool](../../skill/tool-skill/README.md) omits a Skill the Session's set excludes from the catalog, named loads, and `/name` invocations. Each Agent of the Session gets a tool restriction that removes every tool in an excluded server's `mcp__<serverName>__` namespace, including tools the server registers later; the server keeps its one shared connection. A Session's set is fixed when it is first computed, at Agent creation or the first catalog step. A write changes only new Sessions unless it passes `applyNow: true`; then each live Session whose set changes switches at once, its Agents' restrictions are replaced, and its model receives one notice before its next request.

### Service API

| Method | Remote | Effect |
|---|---|---|
| `list({ workspaceId?, days? })` | yes | Every Skill the registry reports for the project's directory, every MCP manager server, and every item only stored settings name, with origin, scope, `bundled`, `present`, library-wide switch, overrides by layer, effective state, and call counts |
| `setGlobalEnabled({ items, enabled, applyNow? })` | yes | Set the library-wide switch of several items |
| `setProjectOverride({ workspaceId, items, value, layer, applyNow? })` | yes | Write `on`, `off`, or `inherit` for several items in the `private` or `shared` layer of one project |
| `callCounts({ days? })` | yes | Calls per item over the last `days` UTC days, today included; default 7 |
| `effective(session)` | no | The Session's fixed set; `enabled({ kind, name })` answers per item |

Origins group items by where they come from: a Skill directory reports its enclosing `node_modules` package, else its enclosing repository and `origin` remote URL, else the directory; an MCP server reports the npm package an `npx`, `pnpx`, `bunx`, `pnpm dlx`, or `npm exec` launcher runs, else its executable, or the origin of its endpoint URL. Invalid names reject with `capability-library/invalid-name`, unknown Workspaces with `capability-library/unknown-workspace`, and a day count outside 1 to `usageRetentionDays` with `capability-library/invalid-days`, all before any write.

### Call counts

A call is one execution of a `skill` tool that names a Skill, or of a tool in a known MCP server's namespace; the longest matching `serverName` owns a tool. Counts are kept per UTC day in DSH home and are never sent anywhere.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service: layer reads and writes, Session sets, Agent restrictions, the change notice, and call counting |
| [`src/types.ts`](src/types.ts) | Request, view, and error vocabulary shared with Client programs |
| [`src/spec.ts`](src/spec.ts) | Storage domain and shared file schemas |
| [`src/shared-layer.ts`](src/shared-layer.ts) | Project root lookup and the atomic shared file write |
| [`src/sources.ts`](src/sources.ts) | Origin derivation for Skill directories and MCP entries |

### Writes and Session sets

Layer writes run on one serialized tail, so a read-modify-write of the shared file or a domain record never interleaves with another write. The shared file is written to a temporary sibling and renamed. Each Session's set is a copy of the layers taken at first use and held until the last Agent of the Session is disposed; an `applyNow` write recomputes the sets of matching live Sessions, records only the requested items whose answer changed, and replaces each Agent's restriction scope. Restrictions use the tool service's `denyPrefixes`, so a server's later tools are covered without enumerating them.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Tool restrictions](../../../docs/subsystems/tools.md) — the per-Agent filter the library installs for excluded MCP servers.
- [Workspace subsystem](../../../docs/subsystems/workspace.md) — the projects whose ids key the private layer.
- [Domain storage](../../storage/storage-domain/README.md) — the private layer's durable storage.

-----

<a id="model-experience"></a>
## Model Experience

### Immediately applied change notice

#### What the model sees

After a write with `applyNow: true` changes a live Session's set, the next request of that Session carries one durable user-role message with source kind `capability-change` and form `notice`, listing the changed items in request order; the `Now available` and `No longer available` lines appear only when they list an item.

##### Change notice template

```markdown
<system-reminder>
The user changed which skills and MCP servers this session can use.
Now available: MCP server `<serverName>`, skill `<name>`.
No longer available: MCP server `<serverName>`, skill `<name>`.
Tools of an MCP server that is no longer available cannot be called. Use only skills in the latest skill catalog.
</system-reminder>
```

#### Token effect

One short retained message per applied change and Session, proportional to the number of changed items; no tokens without `applyNow`.

#### KV Cache effect

Append-only: the notice follows the reusable prefix. The tool declarations the restriction removes or restores change the tool list from the next request on, which can invalidate reuse from the tool schema position.

### Skill catalog and MCP tools

#### What the model sees

The [skill tool](../../skill/tool-skill/README.md#model-experience) catalog lists only Skills in the Session's set, and the tool list holds only the MCP tool declarations the Agent's restriction leaves visible.

#### Token effect

Excluding items reduces catalog and tool-schema tokens; the library adds none of its own outside the notice.

#### KV Cache effect

A Session's set is fixed, so its catalog and tool list stay prefix-stable until an `applyNow` write changes it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A hidden MCP server stays connected** — the library hides tools per Agent; an MCP entry's `enabled: false` is still the switch that stops a connection.
- **Prefix ambiguity across server names** — excluding server `a` also hides the tools of an enabled server whose name begins with `a__`.
- **Sets are recomputed after a restart** — a resumed Session takes its set from the layers current when it next starts, and the skill catalog then appends a replacement if its Skills changed.
- **User `/name` invocations are not counted** — only tool executions add to call counts.
- **Origins are local** — a Skill on another execution host reports its provider instead of a repository or package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
