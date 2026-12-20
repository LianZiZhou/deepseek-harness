---
kind: upgrade-guide
description: "Web and Desktop Sessions get their Skills and MCP tools from a capability library that users can switch globally and per project, which may write `.dsh/capabilities.json` in a project."
---

# Skills and MCP servers can be switched globally and per project

English | [中文](guide.zh.md)

## Change

Before, every discovered Skill and every connected MCP server's tools reached every Session, except Skills named in the skill tool's `excludedSkills`.

The Web and Desktop profiles now mount the [capability library](../../../../packages/workspace/capability-library/README.md) as the `capability-library` row of `dsh-web-app`. Each Skill and MCP server has a library-wide switch, and each Workspace can override it in a private layer stored in DSH home or in a shared layer at `<projectRoot>/.dsh/capabilities.json`. A Session excludes an item that the layers switch off: the skill tool omits the Skill, and each Agent's tool list omits the server's `mcp__<serverName>__` tools. Until someone switches an item off, every Session sees the same Skills and tools as before.

A **Library** entry joins the sidebar panel row between **Plugins** and **Automation tasks**; its page lists, filters, and bulk-switches these items and also opens the prompt template and scenario kit settings pages. Its **Remove** deletes user-installed and project Skill folders from disk through the new `capabilityLibrary.removeSkills` method; bundled and plugin-provided Skills stay. The page lists user, project, and preset Skills through a discovery of its own that the row's `skillDiscovery` configures; Agent catalogs do not change.

A configured MCP server's library-wide switch is its manager entry's `enabled`, written through Settings, so switching it off stops the connection; other servers keep a library switch that only hides their tools. `ctx.mcpManager.settingsNamespace()` returns the manager's Settings namespace.

The **MCP servers** page adds, edits, and removes configured servers through the new `capabilityLibrary.configuredMcp`, `saveMcpServer`, and `removeMcpServer` methods and manages trust of a project's `.dsh/mcp.json` servers. The server form's draft model moved from `@deepseek-ai/dsh-client-ui-connectors/src/server-form.ts` to `@deepseek-ai/dsh-mcp-manager/server-form`.

The Skills page's **Check for updates** runs `git ls-remote`, contacting the git host of each clean user-installed Skill checkout, and **Update** fast-forwards it; both use new methods, `checkSkillUpdates` and `updateSkills`.

`ctx.tools.restrict()` accepts `denyPrefixes`, which its empty-filter error names. `ctx.mcpManager.entry(name)` reads one server entry.

Affected: users of the Web and Desktop profiles, teams whose repositories may now contain `.dsh/capabilities.json`, and profiles that compose their own rows.

## Migration

1. Keep `excludedSkills` for Skills a deployment hides from every user; use the library for choices users make.
2. Commit `.dsh/capabilities.json` when a team should share its project overrides, or add it to `.gitignore` and use the private layer instead.
3. A profile that does not want the library disables the row in its `cordis.patch.yml`:

   ```yaml
   - id: capability-library
     disabled: true
   ```

4. Switch configured MCP servers off again if you switched them off in the library with an earlier build of this release: the library now ignores those stored switches and reads each entry's `enabled`.
5. Confirm the change by switching an MCP server off for a project with `setProjectOverride` and starting a Session there: the server's tools are absent from that Session and present in a Session of another project.
