---
kind: upgrade-guide
description: "提示词预设现在会叠加：每个匹配的预设都按全局顺序生效，会话以新的 `prompt-preset/active` 事件记录预设栈。"
---

# 提示词预设改为叠加而非只选一个

[English](guide.md) | 中文

## 变更

此前，一个会话最多运行一个提示词预设。多个预设的 `autoSelect` 模式同时匹配其模型时，字面字符最多的模式胜出，会话日志以 `prompt-preset/selected` 记录该选择。

现在每个匹配的已启用预设都会生效，按 `order` 升序、再按 id 排列，每个预设都在前一个的结果上应用；标记为 `exclusive` 的预设单独运行。预设还接受 `enabled`、`order`、`exclusive`，以及按厂商、家族、版本或模型匹配的 `match` 选择器（[README](../../../../packages/preset/prompt-presets/README.zh.md#stack-several-presets)）。会话以 `prompt-preset/active` 记录其预设栈（[记录](../../../persistence-changes/2026-12-20-prompt-preset-active.zh.md)）；早于本构建的版本无法打开本构建写入的会话。`/prompt-preset <id>` 与 `select(agent, id)` 让会话只运行该预设，直到 `/prompt-preset auto` 或 `resetToggles(agent)`。有两个或更多预设生效时，生成的小节名变为 `prompt-preset:<id>:<kind>-<index>`。在 Web 任务切换器中，选择一个预设会为该任务开启或关闭它，而不再让它成为唯一的预设；「不使用预设」仍一个也不运行，「交给模型决定」会清除该任务自己的选择。

受影响者：预设的 `autoSelect` 模式相互重叠的 profile、锚定到另一个预设生成的 `prompt-preset:<kind>-<index>` 名称的规则，以及只读取 `promptPreset` projection 或 `prompt-preset/selected` 事件的客户端。

## 迁移

1. 在 profile 补丁的 `prompt-presets` 条目中找出 `autoSelect.models` 模式相互重叠的预设。若要保留原来只选一个的行为，给应当胜出的预设设置 `exclusive: true`，并赋予它最小的 `order`。
2. 若 `insert`、`rewrite`、`remove` 或 `substitute` 的目标指向另一个预设生成的小节，改为在该预设的 `prepend` 或 `append` 规则上设置显式 `sectionId` 并引用它。
3. 需要显示生效预设的客户端读取 `promptTemplates` projection 或 `prompt-preset/active` Cordis 事件；`promptPreset` 与 `prompt-preset/selected` 仍携带第一个预设。
4. 在会话中运行 `/prompt-preset` 确认：它按生效顺序报告 `active <ids>`。
