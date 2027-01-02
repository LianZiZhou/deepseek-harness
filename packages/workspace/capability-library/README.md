---
description: "Install, update, and switch Skills and MCP servers, globally or per project, for users who decide which capabilities a Session gets and maintainers who build management views on the library."
kind: "package-reference"
---

# @deepseek-ai/dsh-capability-library

English | [中文](README.zh.md)

## Summary

The capability library manages the Skills and MCP servers your Sessions can use. Switch each one for all projects, for a workspace group, or per project in a private layer or in the committable `.dsh/capabilities.json`. Install and update Skills from git repositories, folders, and the skills.sh catalog, and copy Skills and MCP servers of other local agents. A Session keeps the set it starts with until you apply a change immediately. A project can define its own MCP servers in `.dsh/mcp.json`; each starts only after you trust its exact definition. `ctx.capabilityLibrary` lists every item with its origin and call counts.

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

Mount the library once per Host, beside the storage domain facility. The Web and Desktop profiles mount it as the `capability-library` row of [`dsh-web-app`](../../bundle/web-app/README.md). It reads the optional [Workspace registry](../workspace/README.md) and its [groups](../../client/ui-workspace-grouping/README.md), [Skill registry](../../skill/skill/README.md), [MCP manager](../../mcp/mcp-manager/README.md), [approval service](../../interaction/user-approval/README.md), tool service, and Agent registry when they are mounted; without the Workspace registry every Session uses the library-wide switches alone. While the Skill registry is mounted, the library also mounts its own [filesystem Skill discovery](#skill-discovery-for-listings), so listings include user, custom, and project Skills where agent presets own Agent discovery.

### When to choose it

Choose it when users switch Skills or MCP servers on and off globally or per project. Keep [`excludedSkills`](../../skill/tool-skill/README.md#use-this-package) for a deployment that hides Skills from every user.

### Mount and configure

```yaml
- id: capability-library
  name: '@deepseek-ai/dsh-capability-library'
  config:
    usageRetentionDays: 30
    projectMcpIdleMs: 600000
    projectMcpTrustPrompt: true
    skillDiscovery:
      enabled: true
      customSkillDirs: []
      watch: true
    skillUpdates:
      timeoutMs: 30000
      concurrency: 4
      autoHours: 12
    skillInstall:
      defaultTarget: user-agents
    discover:
      enabled: true
      remoteIcons: true
    agentFolders:
      enabled: true
```

| Field | Default | Meaning |
|---|---|---|
| `usageRetentionDays` | `30` | Days of daily call counts kept in DSH home; older days are deleted when the library opens, and call-count requests may sum at most this many days |
| `projectMcpIdleMs` | `600000` | Milliseconds a project's MCP servers keep running after the project's last Agent ends; `0` stops them at once |
| `projectMcpTrustPrompt` | `true` | Ask through the approval service whether to trust each new or changed project MCP server; `false` leaves trust to the `trustProjectMcp` method |
| `skillDiscovery.enabled` | `true` | Mount the library's own filesystem Skill discovery for listings; turn it off where a Host `skill-filesystem` row already discovers Skills |
| `skillDiscovery.customSkillDirs` | `[]` | Skill roots scanned after the project roots and before the user roots |
| `skillDiscovery.bundledSkillDir` | `$DSH_BUNDLED_SKILL_DIR` | Root of Skills that ship with DSH, listed as bundled; the Web profile names the Skills directory of `dsh-agent-preset` |
| `skillDiscovery.dshHome` / `skillDiscovery.agentsHome` | `$DSH_HOME` or `~/.dsh` / `$DSH_AGENTS_HOME` or `~/.agents` | Homes whose `skills` directories are scanned |
| `skillDiscovery.watch` | `true` | Watch the roots so a listing shows added and deleted Skills without a restart |
| `skillUpdates.timeoutMs` | `30000` | Milliseconds each git command of a Skill update check or update may run, from 1000 to 600000; a command that runs longer is killed and its Skill reports `failed` |
| `skillUpdates.concurrency` | `4` | Skills and repositories checked or updated at once, from 1 to 16 |
| `skillUpdates.autoHours` | `12` | Hours between unattended updates while the user has them switched on, from 1 to 720 |
| `skillInstall.defaultTarget` | `user-agents` | Folder an installation writes to unless the user picks another: `user-agents` is `~/.agents/skills`, `user-dsh` is `~/.dsh/skills` |
| `skillInstall.timeoutMs` | `120000` | Milliseconds each git command of an installation may run, the download included |
| `skillInstall.maxBytes` / `skillInstall.maxFiles` / `skillInstall.maxSkills` | 64 MiB / `5000` / `1000` | Most bytes and files one Skill folder may hold, and most Skills one source lists |
| `skillInstall.probeTtlMs` | `1800000` | Milliseconds a read source and its temporary files are kept after their last use |
| `discover.enabled` | `true` | Answer catalog requests; `false` refuses them with `capability-library/discover-disabled`, and the Host contacts no catalog |
| `discover.skillsUrl` / `discover.registryUrl` | `https://www.skills.sh` / `https://registry.modelcontextprotocol.io` | Origins of the Skill catalog and the MCP registry |
| `discover.timeoutMs` / `discover.cacheMs` | `60000` / `21600000` | Milliseconds one catalog request may take, and how long the list of popular Skills is used before it is read again |
| `discover.remoteIcons` | `true` | Let views load repository avatars and catalog icons from their public hosts |
| `agentFolders.enabled` / `agentFolders.home` | `true` / the user's home | Look for Skills and MCP servers of other agents below this directory |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-capability-library) is the exhaustive source for every accepted field.

<a id="skill-discovery-for-listings"></a>
### Skill discovery for listings

In the Web and Desktop profiles each agent preset mounts its own [`skill-filesystem`](../../skill/skill-filesystem/README.md) and the Host row is disabled, so the Host Skill registry alone reports only runtime Skills. The library therefore mounts one more `skill-filesystem` provider, named `capability-library`, in a registry scope of its own and lists Skills from the registry's global layer merged with that scope. It scans the roots and ranks that the presets scan: `<projectRoot>/.dsh/skills` and `<projectRoot>/.agents/skills` of the listed Workspace, `customSkillDirs`, `~/.dsh/skills`, `~/.agents/skills`, and `bundledSkillDir`. No Agent's scope chain includes the library's scope, so Agent catalogs keep exactly the Skills their presets discover, and the skill tool still filters those catalogs by each Session's set. A Skill a preset adds from a root that `skillDiscovery` does not name appears only after its name is stored, with `present: false`.

A discovered Skill is already available by name. `list` shows the winning source in `skill.origin`, the local `skill.directory` when known, and other same-name paths or providers in `skill.conflicts`. A management view can preview these fields and `scope` before enabling a selection. The library uses a discovered directory in place; only [an installation](#installing-skills) copies one. Manage [prompt presets](../../preset/prompt-presets/README.md) and [scenario kits](../../preset/scenario-kits/README.md) separately. Kits reference Skill names and MCP server names, not their files.

`setSkillSwitch` changes one layer for the selected names. Pass the displayed `workspaceId` and a `directories` map from each local Skill name to its previewed directory when changing switches, removing Skills, or checking and installing updates. The Host resolves the paths again. A missing, ambiguous, or replaced source cannot redirect a file operation. A global switch applies by name across projects; a private or shared switch affects only its project. The result counts writes to that layer, not changes to the effective switch.

Only an independent directory under a user or project Skill root can be recycled. A linked directory or instruction file, a directory containing another Skill, or a name with conflicting sources is not removable. Recycling moves the entire directory into `skill-trash` beside its `skills` root, clears the library-wide switch, and keeps project overrides. Restoring uses the original location and refuses both an occupied path and a same-name Skill in the selected scope. When a move fails, the source stays in place.

For MCP servers, `present` means discovered and `effective` describes the switch layers, not a connection. Only `mcpStatus: connected` confirms a connection. Check `projectMcp` separately for trust, registration, and name conflicts; changing a switch neither grants trust nor reconnects a globally disabled server.

### Layers and precedence

An item is a Skill addressed by its skill name or an MCP server addressed by its `serverName`. The library resolves an item for a Session from the first layer that names it: the project's private override, the project's shared override, the override of the [workspace group](#group-layers) the project belongs to, the library-wide switch; an item no layer names is enabled.

| Layer | Stored in | Keyed by |
|---|---|---|
| Library-wide switch | DSH home, `capability_library` storage domain; for a configured MCP manager server, the entry's `enabled` | item |
| Private project override | DSH home, `capability_library` storage domain | Workspace id, then item |
| Shared project override | `<projectRoot>/.dsh/capabilities.json` | item |
| Group override | DSH home, `capability_library` storage domain | group id, then item |

The project root is the nearest directory at or above the Workspace directory that holds `.git`, the rule project Skill discovery uses, or the Workspace directory itself. A Session belongs to the Workspace with the longest directory that contains its working directory. The shared file has this form; writing the last override away deletes it:

```json
{
  "version": 1,
  "skills": { "pdf": "off" },
  "mcp": { "github": "on" }
}
```

A shared file that is not JSON, fails this form, or names an invalid item fails loud with `capability-library/invalid-shared-layer`, naming the file: listing the project, writing its shared layer, and starting a Session in it all reject until the file is fixed or deleted.

<a id="group-layers"></a>
### Group layers

Groups and their members come from the optional `workspaceGroups` service, which [`ui-workspace-grouping`](../../client/ui-workspace-grouping/README.md) provides. Without it, or for a project in no group, no group layer applies. The layer of a deleted group stays stored and has no effect.

The group layer is below both project layers. A plugin that lets the user rank layers calls `registerLayerOrder(read)`; while `read` answers `group-first`, the group layer is above both project layers. [Session defaults](../../preset/session-defaults/README.md) registers the order the user set there. Only one plugin can register it, and it calls `refreshLayers()` after its answer changes. A group layer grants no trust to a project MCP server and changes neither denied tools nor what a scenario kit lists.

`layers()` reads the group layers and private project layers of every existing group and Workspace with a `revision`. `saveLayers({ expectedRevision, groups, workspaces })` replaces the layers of the ids it names in one storage operation; an empty layer is deleted. A save against another revision rejects with `capability-library/layers-conflict`, an unknown group with `capability-library/unknown-group`, and nothing is written when any part is refused or the storage fails.

A changed group layer, membership, or order reaches new Sessions; an open Session keeps its set until [`refreshSession`](#session-sets) or `applyNow` recomputes it. The project MCP servers of projects with a live Agent start or stop at once.

<a id="mcp-library-wide-switches"></a>
### MCP library-wide switches

A server in the [MCP manager](../../mcp/mcp-manager/README.md)'s `servers` dictionary has one switch: the entry's `enabled`. The library reads it as the server's library-wide switch, and `setGlobalEnabled` writes it through the settings service under the manager's entry id, as a Settings form edit would; listings mark these servers `globalSwitch: 'mcp-manager'`. Switching such a server off stops its connection everywhere, so a project override `on` cannot bring it back; switch it off per project instead. A server a plugin, a server row, or a project registers keeps a switch of the library's own in DSH home, which hides its tools from Sessions while it stays connected. Without a settings service or a manager entry id, a write that names a configured server rejects with `capability-library/mcp-settings-unavailable` before any write.

<a id="configured-mcp-servers"></a>
### Configured MCP servers

`configuredMcp` reads the manager's `servers` dictionary through the settings service with secrets redacted, and reports each server's entry, its `enabled`, whether it comes from an inherited settings layer, and the settings revision. `saveMcpServer` validates a draft of the [MCP manager form model](../../mcp/mcp-manager/README.md#server-form-model) against the other configured and registered names, writes the entry under the reviewed revision, and stores new secret values in the credentials service; `removeMcpServer` deletes an entry the user's own settings define and releases the credentials only it referenced; `removeMcpServers` does the same for several names and reports failures per name. An edit keeps the entry's `enabled`. A revision that moved rejects with `capability-library/mcp-conflict`, an invalid draft with `capability-library/invalid-mcp-server` and its problems, an inherited entry's removal or a refused settings or credentials write with `capability-library/mcp-refused`. Without a settings service or a manager entry id, `configuredMcp` answers `available: false` and the writes reject with `capability-library/mcp-settings-unavailable`.

`readMcpConfig` reads the MCP servers a pasted text defines: JSON with or without comments and outer braces, in the forms Claude Code, VS Code, OpenCode, and Zed use, or Codex TOML. Each server comes with a form draft and the values the user still has to enter, such as `<YOUR_API_KEY>`. `importMcpConfig` saves the named servers. It stores values that look like secrets in the credentials service, replaces environment variables with their current values, and numbers a name that is taken.

`mcpTools` lists the tools a connected server publishes, including tools its [`toolLoading`](../../mcp/mcp-client/README.md#on-demand-tool-loading) keeps out of the tool list, and the tools switched off. `setMcpTools` switches single tools off for new Sessions while the server stays connected; an on-demand server's catalog still lists a switched-off tool, but a call to it is refused, as is a call to a tool loaded from a server that was switched off later. `signInMcpServer` starts the browser sign-in of a server that uses OAuth and returns the page to open. `setItemIcon` stores a PNG, JPEG, WebP, or GIF image that views show for an item.

<a id="installing-skills"></a>
### Installing Skills

`probeSkills` reads the Skills of an address so the user can choose: `owner/repo`, a page on GitHub, GitLab, Gitea, or skills.sh, any git URL, a folder on this computer, or a pasted `npx skills add` command. A repository is fetched at one commit into a temporary folder with the user's git configuration and credential helpers; nothing in it runs. An address that carries a password is refused. `checkProbe` reads the files of chosen Skills and points at lines worth reading first, such as a command that downloads and runs code, reads stored credentials, or hides text from the rendered page. The rules match text on this computer, so a Skill without findings is not certified safe.

`installSkills` copies the chosen Skills into the user's or the project's Skill folder and records the repository, commit, and file digests. Links and Skills nested below another Skill are not copied. A folder that already holds the name is left alone unless `replace` moves it into the recycle folder. `createSkill` writes a new folder with a `SKILL.md`, and `skillDetail` returns the text, files, and findings of a listed Skill.

<a id="catalogs"></a>
### Catalogs

`discoverSkills` lists the most installed Skills on skills.sh or searches the site; `skillSummaries` reads the description each Skill's page carries. The popular list and the descriptions are cached in DSH home, so they open while the site is unreachable. `discoverMcp` lists the featured and popular MCP servers that ship in [`data/`](data/) without a request, and a search also asks the official MCP registry. A server whose start command cannot be worked out is left out. The search text is all these requests send.

### Skills and MCP servers of other agents

`agentSkills` finds Skills in the user folders of other coding agents, such as `~/.claude/skills` or `~/.codex/skills`, and `agentMcp` reads their user-wide MCP configuration files. Both only read. Skills found this way install like those of a repository, and `importAgentMcp` copies servers into the configured ones under the same rules as a pasted text. A server-sent events server is listed as `unsupported`.

<a id="skill-updates-from-git"></a>
### Skill updates from git

`checkSkillUpdates` reports whether installed Skills have an update. Two kinds qualify: Skills copied from a repository by the library or by the `skills` command line tool, whose lock file `~/.agents/.skill-lock.json` is only read, and Skills that are git checkouts.

A copied Skill is compared with the files its repository holds now. `update-available` means they differ, `edited` marks a copy changed since its installation, and `removed` means the repository no longer has the Skill. `updateSkills` replaces the copy and moves the previous folder into the recycle folder; it leaves an edited copy alone unless `replaceEdited` is set. The answer also names Skills that these repositories added since the library last read them.

For a checkout, only a Skill that `list` marks `removable` in `~/.dsh/skills` or `~/.agents/skills`, whose directory is the top level of its git checkout, qualifies; project, custom, bundled, and plugin Skills report `not-updatable`. For a checkout on a branch that tracks a remote branch and has no uncommitted changes, untracked files, or ignored files, the library runs `git ls-remote` against that remote, so a check contacts each qualifying Skill's git host with the user's git configuration and credential helpers; a checkout with local changes reports `local-changes` without contacting it. `update-available` means the remote branch names a commit that `HEAD` does not contain. `updateSkills` checks each named Skill again and fast-forwards only a clean checkout with an update available, with `git pull --ff-only`, so local changes and local commits are never overwritten or merged; a diverged checkout reports `failed`. Git runs without terminal or askpass prompts, under the `skillUpdates` deadline, and git's messages lose URL credentials before they are returned. The library checks when a caller asks. After `setSkillAutoUpdate` switches unattended updates on, it also updates every `skillUpdates.autoHours` while the Host runs, without replacing an edited copy.

<a id="session-sets"></a>
### What changes for a Session

The [skill tool](../../skill/tool-skill/README.md) omits a Skill the Session's set excludes from the catalog, named loads, and `/name` invocations. Each Agent of the Session gets a tool restriction that removes every tool in an excluded server's `mcp__<serverName>__` namespace, including tools the server registers later; the server keeps its one shared connection. A Session's set is fixed when it is first computed, at Agent creation or the first catalog step. A write changes only new Sessions, and the blank ones that [session defaults](../../preset/session-defaults/README.md#know-when-a-value-applies) refreshes, unless it passes `applyNow: true`; then each live Session whose set changes switches at once, its Agents' restrictions are replaced, and its model receives one notice before its next request.

A Session layer sits above the project overrides. `registerSessionLayer(provider)` adds a provider, such as [scenario kits](../../preset/scenario-kits/README.md), that returns one Session's Skill and MCP server lists when its set is computed; the returned disposer removes it. An `add` list includes every listed item; an `only` list includes the listed items, keeps its `keep` items and the items the project's own files provide where the lower layers include them, and excludes every other item, including MCP servers no layer names. `refreshSession(session, notify, stillWanted?)` recomputes a fixed set after its layer changed, replaces its Agents' restrictions, and tells its model which of the `notify` items changed. `previewSession({ workspaceId, layers, changes, order })` answers for a Session that does not exist: every listed item with its state under the given Session layers, the highest layer that decided it (`default`, `project-file`, `library`, `private`, `shared`, `group` with its id, or the index of a Session layer), and in `overridden` the lower layers that gave the opposite result. `changes` takes layers that are not saved yet, checked as `saveLayers` checks them, and `order` replaces the registered order.

The event `capability-library/changed` reports that a switch in any layer, a group, its members, or the order changed; the Host forwards it to clients. Edits of `.dsh/capabilities.json` outside the library are not announced.

<a id="project-mcp-servers"></a>
### Project MCP servers

A project defines its own MCP servers in `<projectRoot>/.dsh/mcp.json`. Its servers use the fields of an [MCP manager](../../mcp/mcp-manager/README.md) entry for their transport: `command`, `args`, `env`, and an optional `cwd` relative to the project root, which is also the default, for `stdio`; `url` and `headers` for `streamable-http`. Values may use `${credential:REF}` templates; any other `${…}` makes the file invalid.

```json
{
  "version": 1,
  "servers": {
    "repo-db": { "transport": "stdio", "command": "node", "args": ["tools/db-server.js"], "env": { "DB_TOKEN": "${credential:REPO_DB_TOKEN}" } },
    "docs": { "transport": "streamable-http", "url": "https://docs.example.com/mcp" }
  }
}
```

A server from a repository runs commands on this machine, so the library starts none until the user trusts it. Trust is granted to the SHA-256 digest of one server's definition in one Workspace and stored in DSH home; a definition that changes is `changed` and needs trust again, and a revoked server is `untrusted`. With `projectMcpTrustPrompt`, the next step of a top-level Session in the project asks through the [approval service](../../interaction/user-approval/README.md) about each server without a grant for its current definition, naming the file and the command line or endpoint; allowing grants trust, and the library does not ask again in this process about a definition the user rejected or no answerer could decide. Without an approval answerer, trust comes only from `trustProjectMcp`, which a management view calls with the digest the user reviewed; a digest that no longer matches the file rejects with `capability-library/stale-project-mcp`.

A trusted server registers with the MCP manager under its name while the project has a live Agent and its capability set includes it, and unregisters `projectMcpIdleMs` after the project's last Agent ends, when its grant is revoked, or when its definition changes. Agents of Sessions outside the project never see its tools: their restrictions deny the server's namespace before it registers. A server whose name a global server or another project's running server holds does not start and lists its `conflict`. In `list`, project servers appear with `scope: 'project'` and follow the same layers as every other MCP server. A file that is not JSON, fails this form, or names an invalid server rejects `list` and `projectMcp` with `capability-library/invalid-project-mcp`, naming the file, and starts none of the project's servers.

`importProjectMcp` copies servers from the project's Claude Code `.mcp.json` into `.dsh/mcp.json`: `stdio` and `http` servers convert, while `sse` servers, values that use environment variable expansion, and names `.dsh/mcp.json` already defines are skipped with their reason. Imported servers start untrusted.

### Service API

| Method | Remote | Effect |
|---|---|---|
| `list({ workspaceId?, days? })` | yes | Every Skill the registry and the library's own discovery report for the project's directory, every MCP manager server, and every item only stored settings name, with origin, scope, `bundled`, `removable`, `present`, library-wide switch, overrides by layer, effective state, call counts, and icon; also the project's group, the install folders, and whether unattended updates are on |
| `setGlobalEnabled({ items, enabled, applyNow? })` | yes | Set the library-wide switch of several items; configured MCP servers through their manager entry |
| `setProjectOverride({ workspaceId, items, value, layer, applyNow? })` | yes | Write `on`, `off`, or `inherit` for several items in the `private` or `shared` layer of one project |
| `layers()` | yes | The stored [group and private project layers](#group-layers) with their revision |
| `saveLayers({ expectedRevision, groups?, workspaces? })` | yes | Replace the layers of several groups and Workspaces at once, or write nothing |
| `setSkillSwitch({ names, change, workspaceId?, directories?, applyNow? })` | yes | Set the global, private, or shared switch and report changed and skipped names with reasons |
| `removeSkills({ names, workspaceId?, directories? })` | yes | Recycle removable Skill directories and report failures per name |
| `listSkillTrash({ workspaceId? })` | yes | List recycled Skills in user roots and the selected project with their original directories and removal times |
| `restoreSkills({ ids, workspaceId? })` | yes | Restore selected records without overwriting an existing directory or a same-name Skill |
| `callCounts({ days? })` | yes | Calls per item over the last `days` UTC days, today included; default 7 |
| `usage()` | yes | Calls per item in each of the last 24 hours and up to 30 days, and enabled configured servers known for 30 days without a call |
| `configuredMcp()` | yes | Configured MCP servers with redacted entries, `enabled`, `inherited`, `removable`, and the settings revision |
| `saveMcpServer({ draft, revision, mode })` | yes | Add or edit one configured server from a form draft, storing its secrets in the credentials service |
| `removeMcpServer({ name, revision })`, `removeMcpServers({ names, revision })` | yes | Delete configured servers the user's settings define and release their credentials |
| `readMcpConfig({ text })`, `importMcpConfig({ text, names, revision })` | yes | Read the servers a pasted text defines; add the named ones |
| `agentMcp()`, `importAgentMcp({ servers, revision })` | yes | List and copy MCP servers of other agents on this computer |
| `mcpTools({ server })`, `setMcpTools({ server, tools, enabled })` | yes | List one server's tools; switch single tools for new Sessions |
| `signInMcpServer({ name })` | yes | Start a server's browser sign-in and return its page |
| `setItemIcon({ kind, name, image })` | yes | Set the image of an item, or restore the default with `null` |
| `probeSkills({ address, workspaceId? })`, `checkProbe({ id, paths })` | yes | [Read the Skills of a source](#installing-skills); check the files of chosen ones |
| `installSkills({ id, paths, target, workspaceId?, replace? })` | yes | Copy Skills of a read source into a Skill folder; report failures per name |
| `createSkill({ name, description, instructions, target, workspaceId? })` | yes | Write a new Skill folder |
| `skillDetail({ name, workspaceId?, directories? })` | yes | The text, files, and findings of one listed Skill |
| `agentSkills()` | yes | Skills of other agents on this computer, as a source `installSkills` accepts |
| `discoverSkills({ query })`, `skillSummaries({ ids })`, `discoverMcp({ query })` | yes | Search the [catalogs](#catalogs); an empty query lists popular entries |
| `checkSkillUpdates({ names?, workspaceId?, directories? })` | yes | The [update state](#skill-updates-from-git) of each named or every installed Skill, and Skills their repositories added |
| `updateSkills({ names, workspaceId?, directories?, replaceEdited? })` | yes | Update copies and clean checkouts with an update available; returns updated names and the others with their state |
| `setSkillAutoUpdate({ enabled })` | yes | Switch unattended updates; switching them on starts one |
| `projectMcp({ workspaceId })` | yes | The project's `.dsh/mcp.json` servers with definition, digest, trust, running state, and conflict, and the `.mcp.json` names an import can add |
| `trustProjectMcp({ workspaceId, servers })` | yes | Trust each named server at the digest the user reviewed, then start those the project's Sessions can use |
| `revokeProjectMcp({ workspaceId, names })` | yes | Withdraw trust and stop the servers |
| `importProjectMcp({ workspaceId, names? })` | yes | Copy servers from `.mcp.json` into `.dsh/mcp.json`; returns imported and skipped names with reasons |
| `effective(session)` | no | The Session's fixed set; `enabled({ kind, name })` answers per item |
| `registerSessionLayer(provider)` | no | Add a Session layer provider; returns its disposer |
| `refreshSession(session, notify, stillWanted?)` | no | Recompute one Session's fixed set and notify its model about the named items that changed; `stillWanted` returning `false` once the new set is ready keeps the earlier one |
| `previewSession(request)` | no | List every item with its state, deciding layer, and overridden layers for a hypothetical Session |
| `registerLayerOrder(read)`, `refreshLayers()` | no | Supply the position of the group layer and return the disposer; reread it with the groups |

Origins group items by where they come from: a copied Skill reports the repository it was installed from; another Skill directory reports its enclosing `node_modules` package, else its enclosing repository and `origin` remote URL, else the directory; an MCP server reports the npm package an `npx`, `pnpx`, `bunx`, `pnpm dlx`, or `npm exec` launcher runs, else its executable, or the origin of its endpoint URL. Invalid names reject with `capability-library/invalid-name`, unknown Workspaces with `capability-library/unknown-workspace`, and a day count outside 1 to `usageRetentionDays` with `capability-library/invalid-days`, all before any write.

### Call counts

A call is one execution of a `skill` tool that names a Skill, or of a tool in a known MCP server's namespace; the longest matching `serverName` owns a tool. Counts are kept per UTC day, and per hour for the last day, in DSH home and are never sent anywhere.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service: layer reads and writes, Session sets, Agent restrictions, the change notice, and call counting |
| [`src/layers.ts`](src/layers.ts) | Resolves an item from the stored layers and the Session layers |
| [`src/types.ts`](src/types.ts) | Request, view, and error vocabulary shared with Client programs |
| [`src/spec.ts`](src/spec.ts) | Storage domain and shared file schemas |
| [`src/shared-layer.ts`](src/shared-layer.ts) | Project root lookup and the atomic shared file write |
| [`src/sources.ts`](src/sources.ts) | Origin derivation for Skill directories and MCP entries |
| [`src/project-mcp.ts`](src/project-mcp.ts) | `.dsh/mcp.json` reading, definition digests, `.mcp.json` conversion, and manager entries of project servers |
| [`src/configured-mcp.ts`](src/configured-mcp.ts) | Reads, saves, and removes the MCP manager's configured servers through the settings and credentials services |
| [`src/mcp-endpoint.ts`](src/mcp-endpoint.ts) | Compares what MCP entries run or reach and masks secrets in the displayed line |
| [`src/agent-mcp.ts`](src/agent-mcp.ts) | Reads MCP servers from other agents' files and pasted text |
| [`src/agent-skills.ts`](src/agent-skills.ts) | Finds Skills in the user folders of other agents |
| [`src/mcp-catalog.ts`](src/mcp-catalog.ts), [`src/mcp-launch.ts`](src/mcp-launch.ts) | Shipped and registry MCP servers, and the command that starts each package |
| [`src/skill-catalog.ts`](src/skill-catalog.ts) | The skills.sh lists, search, and descriptions with their cache |
| [`src/skill-address.ts`](src/skill-address.ts), [`src/skill-repository.ts`](src/skill-repository.ts) | Parses an address; fetches one commit and finds its Skills |
| [`src/skill-installer.ts`](src/skill-installer.ts) | Probes, installation records, and updates of copied Skills |
| [`src/skill-files.ts`](src/skill-files.ts), [`src/skill-check.ts`](src/skill-check.ts) | Lists and digests a Skill's files; finds lines worth reading |
| [`src/skill-lock.ts`](src/skill-lock.ts) | Reads the lock file of the `skills` command line tool |
| [`src/usage.ts`](src/usage.ts) | Hour and day series of call counts |
| [`src/skill-updates.ts`](src/skill-updates.ts) | Git update checks and fast-forward updates of Skill checkouts |
| [`src/skill-management.ts`](src/skill-management.ts) | Resolves the selected Skill source and checks that its directory contains no other Skills |
| [`src/skill-trash.ts`](src/skill-trash.ts) | Moves independent Skill directories and restores them by record id |
| [`src/locales.ts`](src/locales.ts) | Localized text of the project MCP trust question |

### Library Skill discovery

The library registers a private `FileSystemSkillProvider` while the Skill registry is present. Management reads merge its ranked candidates with the global registry snapshot before discarding duplicate names. File operations scan again rather than relying on the registry cache.

### Writes and Session sets

Layer writes run on one serialized tail, so a read-modify-write of the shared file or a domain record never interleaves with another write. The shared file is written to a temporary sibling and renamed. Each Session's set is a copy of the layers taken at first use and held until the last Agent of the Session is disposed; an `applyNow` write recomputes the sets of matching live Sessions, records only the requested items whose answer changed, and replaces each Agent's restriction scope. Restrictions use the tool service's `denyPrefixes`, so a server's later tools are covered without enumerating them.

### Project server lifecycle

Project server reconciliation runs on its own serialized tail. Each pass rereads the project's file, layers, grants, and live Sessions' sets; it unregisters the servers no longer wanted, and before registering a server it records the server's name and refreshes every Agent's restriction, so Agents of other projects deny the name before the server's first tool exists. Agent creation, the end of the idle period, trust writes, MCP override writes, and changed groups or layer order start a pass. The trust question is asked from `agent/pre-step` after the step is admitted, and its approval audit events are written to that Session's log.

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

### Project MCP server tools

#### What the model sees

A trusted project server's tools reach the Agents of the project's Sessions like any manager server's tools, including through [automatic tool search](../../mcp/mcp-client/README.md#automatic-tool-search); Agents of other Sessions never see them. The trust question goes to the user through the approval service and is not model context.

#### Token effect

A started server adds its tool declarations or catalog lines; untrusted servers add nothing.

#### KV Cache effect

A server that starts or stops mid-Session changes the tool list or appends a tool search change report, as any MCP server does.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A hidden MCP server stays connected** — a project override `off` and the library's own switch of a registered server hide tools per Agent; only a configured server's library-wide switch stops its connection.
- **Switches stored for configured servers are ignored** — earlier builds of this release stored every MCP switch in DSH home; for a configured server the manager entry's `enabled` replaces that value, and the next write of the server deletes it.
- **Prefix ambiguity across server names** — excluding server `a` also hides the tools of an enabled server whose name begins with `a__`.
- **Sets are recomputed after a restart** — a resumed Session takes its set from the layers current when it next starts, and the skill catalog then appends a replacement if its Skills changed.
- **User `/name` invocations are not counted** — only tool executions add to call counts.
- **Project MCP files are reread, not watched** — an edit to `.dsh/mcp.json` takes effect at the next Agent creation, trust write, or override write of the project.
- **One running server per name** — two projects that both define a server with one name cannot run it at once; the second lists `conflict: 'project'` until the first stops.
- **`saveLayers` needs batch writes** — it rejects with `batch-unsupported` over a storage backend that cannot write several records in one operation; the JSON and SQLite backends can.
- **Trust is per Workspace** — another Workspace over the same repository asks again.
- **Skills inside a larger checkout are not updated** — a Skill that is a subdirectory of a checkout the user cloned reports `not-checkout`; update it with git, or install it from its repository.
- **The Skill catalog has no published list interface** — the popular list is read from the skills.sh page, so a change of that page leaves the cached list, or none, until the reader is adapted; search uses the site's interface.
- **Single tools are switched per server for all projects** — a project override applies to the whole server.
- **Origins are local** — a Skill on another execution host reports its provider instead of a repository or package.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
