---
kind: upgrade-guide
description: "项目的私有默认场景套装从 `scenario-kits` 条目移到 `session-defaults` 条目，套装的提示词模板不再记录为手动开关。"
---

# 默认场景套装成为新会话默认值

[English](guide.md) | 中文

## 变更

**项目私有默认套装的保存位置。** 之前保存在配置档补丁中 `scenario-kits` 条目的 `projectDefaults.<workspaceId>`。现在保存在 `session-defaults` 条目的 `workspaces.<workspaceId>.kit`，与模型、供应商、工作区分组和全部会话的默认套装放在一起。现有的 `projectDefaults` 仍然生效。第一次保存新会话默认值或项目默认套装时，它们会移过去。没有装配 `session-defaults` 时，继续使用 `projectDefaults`。共享文件 `.dsh/scenario-kit.json` 的位置和格式不变。

**套装的提示词模板如何进入会话。** 之前应用套装会像用户手动操作一样打开它的模板，因此模板出现在 `promptTemplates` 投影和 `prompt-preset/active` 事件的 `manual.on` 中。现在模板只加入 `active` 列表。手动关闭其中一个仍然有效。升级之前记录的会话保留这些开关，直到下一次更换套装。

**哪些会话算作选择过套装。** 之前默认套装也会使 `scenarioKit` 投影中的 `chosen` 变为 true。现在只有在会话中选择过之后它才为 true，`scenario-kit/applied` 事件带有 `origin`（`user` 或 `default`；[记录](../../../persistence-changes/2026-12-31-scenario-kit-defaults.zh.md)）。

受影响的有：手工编辑 `projectDefaults` 的用户，读取 `manual.on` 或 `chosen` 的客户端和插件，以及打开同一配置档的更早版本，因为它们找不到已经移走的默认值。

## 迁移

1. 要移动手写的默认套装，把它写进配置档补丁的 `session-defaults` 条目，并从 `scenario-kits` 中删除：

   ```yaml
   - id: session-defaults
     config:
       workspaces:
         <workspaceId>: { kit: office }
   ```

2. 在插件或客户端中，从 `active` 读取会话运行的预设，不要从 `manual.on` 读取。会话的套装从 `kit` 读取，与 `chosen` 的值无关。
3. 用 `promptPresets.toggle` 打开模板来充当默认值的插件，可以改为登记一个来源：[`registerDefaultsSource`](../../../../packages/preset/prompt-presets/README.zh.md#add-presets-from-another-plugin)。
4. 要回到更早的版本，先把 `workspaces.<workspaceId>.kit` 复制回 `scenario-kits` 条目的 `projectDefaults.<workspaceId>`。
5. 检查方法：在该项目中创建一个会话，套装选择器显示默认套装。
