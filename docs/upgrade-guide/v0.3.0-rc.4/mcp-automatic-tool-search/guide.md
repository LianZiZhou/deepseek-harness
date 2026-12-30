---
kind: upgrade-guide
description: "MCP servers default to `toolLoading: auto`, and the MCP manager defers their tools behind `tool_search` when they exceed its new `toolSearch` budget."
---

# MCP manager servers use automatic tool search

English | [中文](guide.zh.md)

## Change

`toolLoading` on `@deepseek-ai/dsh-mcp-client` rows and on `@deepseek-ai/dsh-mcp-manager` server entries accepts `auto` and defaults to it; the earlier default was `eager`. A plain `dsh-mcp-client` row with `auto` registers its tools as before.

The MCP manager gains a `toolSearch` configuration, enabled by default. When the tools of its `auto` servers exceed 64 tools or an estimated 27,500 definition tokens, every Agent's tool list declares one `tool_search` tool instead of those tools, and the system prompt lists them by server. An Agent's MCP tool list also stays fixed until its context is compacted: a tool that a server withdraws stays declared and its calls fail with `MCP_TOOL_UNAVAILABLE`, and a `MCP tool changes` system prompt section reports the difference. `McpClientHost` accepts an optional second argument, `{ toolSearch }`.

Affected: Web, Desktop, and SDK profiles with many managed MCP servers, plugins that read `toolLoading` values, and code that handles `McpToolError` codes exhaustively.

## Migration

1. To keep every managed tool in the tool list, set `toolSearch.enabled: false` on the `mcp-manager` row, or set `toolLoading: eager` on the server entries that must stay inline.
2. To tune the budget, set `toolSearch.maxInlineTools`, `toolSearch.maxInlineToolTokens`, `toolSearch.catalogMaxTokens`, `toolSearch.pageSize`, or `toolSearch.loadLimit` on the `mcp-manager` row; see the [MCP manager reference](../../../../packages/mcp/mcp-manager/README.md).
3. Handle `MCP_TOOL_UNAVAILABLE` wherever code switches over `McpToolErrorCode`, and accept `auto` wherever code reads `toolLoading`.
4. Start `dsh` with the managed servers and confirm that the tool list contains either their tools or `tool_search`.
