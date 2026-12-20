---
kind: upgrade-guide
description: "Web and Desktop Sessions can run MCP servers that a project defines in `.dsh/mcp.json`, after the user trusts each definition, and can import them from a Claude Code `.mcp.json`."
---

# Projects can define their own MCP servers

English | [中文](guide.zh.md)

## Change

Before, every MCP server came from the MCP manager's `servers`, its server rows, or plugin registrations, and reached every Session.

The [capability library](../../../../packages/workspace/capability-library/README.md#project-mcp-servers) now reads `<projectRoot>/.dsh/mcp.json`. A server defined there starts only after the user trusts its exact definition: the next step of a top-level Session in the project asks through the approval prompt, or a management view calls `trustProjectMcp`. A changed definition needs trust again. A trusted server runs through the MCP manager while the project has an active Session and stops `projectMcpIdleMs` (default 10 minutes) after its last Agent ends; Sessions of other projects never see its tools. `importProjectMcp` copies `stdio` and `http` servers from the project's Claude Code `.mcp.json`. The library gains the `projectMcpIdleMs` and `projectMcpTrustPrompt` configuration fields and the `projectMcp`, `trustProjectMcp`, `revokeProjectMcp`, and `importProjectMcp` Remote methods. Project servers appear in `list` with `scope: 'project'`.

The MCP tool search counts, lists, and searches only the tools an Agent's restrictions admit, so a server the capability library hides from an Agent no longer appears in its deferred-tool catalog or `tool_search` results. `ctx.tools.admits(name, agent)` reads that decision.

Affected: users of the Web and Desktop profiles who open repositories, teams that commit `.dsh/mcp.json`, and deployments that answer approval requests automatically.

## Migration

1. Review a repository's `.dsh/mcp.json` before trusting its servers: each `stdio` server runs its command on this machine in the project root or its `cwd`.
2. A deployment whose approval answerer allows every request trusts every project server it is asked about; set `projectMcpTrustPrompt: false` on the `capability-library` row to leave trust to an explicit `trustProjectMcp` call.
3. Replace environment variable expansion such as `${API_TOKEN}` with `${credential:REF}` templates; any other `${…}` makes `.dsh/mcp.json` invalid, and an import skips such servers.
4. Confirm the change by adding a server to `.dsh/mcp.json`, starting a Session in the project, and allowing the prompt: the server's tools reach that Session and not a Session of another project.
