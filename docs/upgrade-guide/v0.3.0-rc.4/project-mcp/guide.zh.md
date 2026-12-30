---
kind: upgrade-guide
description: "Web 与 Desktop 的 Session 可以运行项目在 `.dsh/mcp.json` 中定义的 MCP 服务器（需用户信任每个定义），并可从 Claude Code 的 `.mcp.json` 导入。"
---

# 项目可以定义自己的 MCP 服务器

[English](guide.md) | 中文

## 变更

此前，每个 MCP 服务器都来自 MCP 管理器的 `servers`、其服务器行或插件注册，并会到达每个 Session。

[能力库](../../../../packages/workspace/capability-library/README.zh.md#project-mcp-servers)现在读取 `<projectRoot>/.dsh/mcp.json`。其中定义的服务器只有在用户信任其确切定义之后才会启动：项目中顶层 Session 的下一个步骤通过审批提示询问，或由管理视图调用 `trustProjectMcp`。定义变化后需要重新信任。已信任的服务器在项目有活动 Session 时通过 MCP 管理器运行，并在其最后一个 Agent 结束 `projectMcpIdleMs`（默认 10 分钟）之后停止；其他项目的 Session 永远看不到其工具。`importProjectMcp` 从项目的 Claude Code `.mcp.json` 复制 `stdio` 与 `http` 服务器。能力库新增 `projectMcpIdleMs` 与 `projectMcpTrustPrompt` 配置字段，以及 `projectMcp`、`trustProjectMcp`、`revokeProjectMcp` 与 `importProjectMcp` Remote 方法。项目服务器以 `scope: 'project'` 出现在 `list` 中。

MCP 工具搜索只统计、列出和搜索 Agent 的限制所允许的工具，因此能力库对某个 Agent 隐藏的服务器不再出现在其延后工具目录或 `tool_search` 结果中。`ctx.tools.admits(name, agent)` 读取这一判定。

受影响：打开仓库的 Web 与 Desktop profile 用户、提交 `.dsh/mcp.json` 的团队，以及自动应答审批请求的部署。

## 迁移

1. 信任仓库 `.dsh/mcp.json` 中的服务器之前先审阅它：每个 `stdio` 服务器都会在本机的项目根目录或其 `cwd` 中运行其命令。
2. 审批应答方允许所有请求的部署会信任它被问到的每个项目服务器；在 `capability-library` 行上设置 `projectMcpTrustPrompt: false`，即只通过显式的 `trustProjectMcp` 调用授予信任。
3. 把 `${API_TOKEN}` 这类环境变量展开替换为 `${credential:REF}` 模板；其他任何 `${…}` 都会使 `.dsh/mcp.json` 无效，导入也会跳过此类服务器。
4. 确认变更：在 `.dsh/mcp.json` 中添加一个服务器，在该项目中启动 Session 并允许提示：该服务器的工具会到达该 Session，而不会到达其他项目的 Session。
