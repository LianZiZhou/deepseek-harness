---
kind: upgrade-guide
description: "MCP 服务器默认使用 `toolLoading: auto`，MCP 管理器在其工具超出新的 `toolSearch` 预算时，把它们延后到 `tool_search` 之后。"
---

# MCP 管理器的服务器使用自动工具搜索

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-mcp-client` 行和 `@deepseek-ai/dsh-mcp-manager` 服务器条目上的 `toolLoading` 接受 `auto` 并以其为默认值；此前默认值是 `eager`。使用 `auto` 的普通 `dsh-mcp-client` 行仍像以前一样注册工具。

MCP 管理器新增默认启用的 `toolSearch` 配置。当其 `auto` 服务器的工具超过 64 个或估算的 27,500 个定义 token 时，每个 Agent 的工具列表改为只声明一个 `tool_search` 工具，系统提示词按服务器列出这些工具。Agent 的 MCP 工具列表也会保持固定，直到其上下文被压缩：服务器撤回的工具仍保持声明，调用它会以 `MCP_TOOL_UNAVAILABLE` 失败，并由一个 `MCP tool changes` 系统提示词段落报告差异。`McpClientHost` 接受可选的第二个参数 `{ toolSearch }`。

受影响的是包含许多受管 MCP 服务器的 Web、Desktop 和 SDK profile，读取 `toolLoading` 值的插件，以及穷举处理 `McpToolError` 错误码的代码。

## 迁移

1. 要让所有受管工具保留在工具列表中，在 `mcp-manager` 行上设置 `toolSearch.enabled: false`，或在必须保持内联的服务器条目上设置 `toolLoading: eager`。
2. 要调整预算，在 `mcp-manager` 行上设置 `toolSearch.maxInlineTools`、`toolSearch.maxInlineToolTokens`、`toolSearch.catalogMaxTokens`、`toolSearch.pageSize` 或 `toolSearch.loadLimit`；参见 [MCP 管理器参考](../../../../packages/mcp/mcp-manager/README.zh.md)。
3. 在对 `McpToolErrorCode` 做 switch 的代码中处理 `MCP_TOOL_UNAVAILABLE`，在读取 `toolLoading` 的代码中接受 `auto`。
4. 带着受管服务器启动 `dsh`，确认工具列表包含它们的工具或 `tool_search`。
