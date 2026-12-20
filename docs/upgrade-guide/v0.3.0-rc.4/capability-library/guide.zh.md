---
kind: upgrade-guide
description: "Web 与 Desktop 的 Session 从能力库获取 Skill 和 MCP 工具，用户可以全局及按项目开关它们，这可能会在项目中写入 `.dsh/capabilities.json`。"
---

# Skill 和 MCP 服务器可以全局及按项目开关

[English](guide.md) | 中文

## 变更

此前，每个发现到的 Skill 和每个已连接 MCP 服务器的工具都会到达每个 Session，只有 skill 工具 `excludedSkills` 中列出的 Skill 除外。

Web 与 Desktop profile 现在把[能力库](../../../../packages/workspace/capability-library/README.zh.md)作为 `dsh-web-app` 的 `capability-library` 行挂载。每个 Skill 和 MCP 服务器都有一个库级开关，每个 Workspace 可以在存放于 DSH 主目录的私有层，或位于 `<projectRoot>/.dsh/capabilities.json` 的共享层中覆盖它。Session 会排除各层关闭的项：skill 工具省略该 Skill，每个 Agent 的工具列表省略该服务器的 `mcp__<serverName>__` 工具。在有人关闭某项之前，每个 Session 看到的 Skill 和工具与之前相同。

侧栏面板行在**插件**与**自动化任务**之间新增**资源库**入口；其页面用于列出、筛选并批量开关这些项，也可打开提示词模板与场景套件的设置页。其**删除**通过新的 `capabilityLibrary.removeSkills` 方法，从磁盘删除用户安装的技能和项目技能的文件夹；内置技能和插件提供的技能保留。该页面通过能力库自己的发现列出用户、项目和预设的技能，由该行的 `skillDiscovery` 配置；Agent 目录不变。

已配置 MCP 服务器的库级开关就是其管理器条目的 `enabled`，通过 Settings 写入，因此关闭它会停止连接；其他服务器保留仅隐藏其工具的能力库开关。`ctx.mcpManager.settingsNamespace()` 返回管理器的 Settings 命名空间。

**MCP 服务器**页面通过新的 `capabilityLibrary.configuredMcp`、`saveMcpServer` 和 `removeMcpServer` 方法添加、编辑和删除已配置的服务器，并管理项目 `.dsh/mcp.json` 中服务器的信任。服务器表单的草稿模型从 `@deepseek-ai/dsh-client-ui-connectors/src/server-form.ts` 移到 `@deepseek-ai/dsh-mcp-manager/server-form`。

技能页面的**检查更新**运行 `git ls-remote`，会联系每个干净的用户安装 Skill 检出的 git 主机；**更新**快进该检出；两者使用新方法 `checkSkillUpdates` 和 `updateSkills`。

`ctx.tools.restrict()` 接受 `denyPrefixes`，空过滤器的错误信息会提到该字段。`ctx.mcpManager.entry(name)` 读取一个服务器条目。

受影响的是 Web 与 Desktop profile 的用户、仓库中可能出现 `.dsh/capabilities.json` 的团队，以及自行组合行的 profile。

## 迁移

1. 部署需要对所有用户隐藏的 Skill，继续使用 `excludedSkills`；用户自己的选择使用能力库。
2. 团队需要共享项目覆盖时提交 `.dsh/capabilities.json`；否则把它加入 `.gitignore` 并改用私有层。
3. 不需要能力库的 profile 在其 `cordis.patch.yml` 中禁用该行：

   ```yaml
   - id: capability-library
     disabled: true
   ```

4. 如果曾用本版本较早的构建在能力库中关闭已配置的 MCP 服务器，请重新关闭它们：能力库现在忽略那些已存储的开关，改为读取每个条目的 `enabled`。
5. 通过 `setProjectOverride` 为某个项目关闭一个 MCP 服务器，再在该项目中启动 Session 来确认变更：该 Session 中没有该服务器的工具，而另一个项目的 Session 中仍有。
