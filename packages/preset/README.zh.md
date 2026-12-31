---
description: "本组通过普通 Cordis 声明定义 Agent 能力，并管理会话选择和运行时代际。Host 共享 Agent loop；各 Agent 使用自己选定代际的工具、提示词和技能。"
kind: "package-group"
---

# packages/preset

[English](README.md) | 中文

## 概述

本组通过普通 Cordis 声明定义 Agent 能力，并管理会话选择和运行时代际。Host 共享 Agent loop；各 Agent 使用自己选定代际的工具、提示词和技能。`prompt-presets` 在此之上提供用户自有的、对组装后系统提示词的有序变换，按会话选择并可随时切换。`scenario-kits` 为某类工作打包预设、模板以及 Skill 和 MCP 服务器清单。`session-defaults` 分层设置新会话开始时的模式、权限、模型和起始文本。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发笔记](#dev-note)

<a id="packages"></a>
## 包

| Package | Role | ctx key |
|---|---|---|
| [agent-preset-registry](agent-preset-registry/README.zh.md) | 选择、代际保留和 profile 编辑 | `ctx.agentPresets` |
| [agent-preset](agent-preset/README.zh.md) | 声明式子插件和元数据 | — |
| [persona](persona/README.zh.md) | 可组装的 Agent 人设 | — |
| [prompt-presets](prompt-presets/README.zh.md) | 用户自有的系统提示词变换，按会话生效 | `ctx.promptPresets` |
| [scenario-kits](scenario-kits/README.zh.md) | 任务开始时使用的 Agent 预设、提示词模板以及 Skill 和 MCP 服务器清单 | `ctx.scenarioKits` |
| [session-defaults](session-defaults/README.zh.md) | 新会话分层设置的模式、权限、模型、推理强度和起始文本 | `ctx.sessionDefaults` |

<a id="related-documentation"></a>
## 相关文档

- [Scope](../../docs/subsystems/scope.zh.md)
- [Cordis](../../docs/cordis-primer.zh.md)
- [提示词预设](../../docs/subsystems/prompt-presets.zh.md)

<a id="dev-note"></a>
## 开发笔记

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
