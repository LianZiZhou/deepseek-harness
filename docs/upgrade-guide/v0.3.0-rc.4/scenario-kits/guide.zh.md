---
kind: upgrade-guide
description: "场景套装把 Agent 预设、提示词模板以及 Skill 和 MCP 服务器清单打包在一起；Web 配置档挂载它，应用套装的会话会记录新的 `scenario-kit/applied` 事件。"
---

# 场景套装以预设、模板和能力清单开始任务

[English](guide.md) | 中文

## 变更

此前，新任务的 Agent 预设、提示词模板、Skill 和 MCP 服务器需要逐项选择。

现在 Web 配置档以 `scenario-kits` 行挂载 [`@deepseek-ai/dsh-scenario-kits`](../../../../packages/preset/scenario-kits/README.zh.md)，并附带一个“办公”套装。新任务页面提供套装选择器，资源库中新增“场景套装”页面。套装可以继承父套装，每个 Skill 或 MCP 服务器清单为 `only` 或 `add` 之一。项目可以在本配置档或 `<projectRoot>/.dsh/scenario-kit.json` 中设置默认套装。应用了套装的会话会记录 `scenario-kit/applied`（[记录](../../../persistence-changes/2026-12-20-scenario-kit-applied.zh.md)）；早于本版本的构建无法打开这样的会话。能力库新增 `registerSessionLayer` 和 `refreshSession`，即位于项目覆盖之上的一层。

受影响：Web 配置档、应用了套装的会话，以及不通过能力库计算会话 Skill 或 MCP 服务器集合的插件。

## 迁移

1. 无需任何操作：在用户选择套装或设置项目默认值之前，不会应用任何套装。
2. 如需停止提供套装，在配置档补丁中禁用该行：`- id: scenario-kits` 并设置 `disabled: true`。
3. 如需与团队共享项目默认值，在套装选择器中选择 **作为项目默认值共享到 .dsh** 后提交 `.dsh/scenario-kit.json`。
