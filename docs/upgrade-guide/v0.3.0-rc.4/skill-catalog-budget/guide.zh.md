---
kind: upgrade-guide
description: "会话 skill 目录在上下文窗口预算内保留描述，后续 skill 变化追加变更通知，而不是完整的替换目录。"
---

# Skill 目录预算与变更通知

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-tool-skill` 在会话目录中列出每个 skill 名称，但只在步骤模型上下文窗口的 `catalogBudgetRatio`（默认 `0.02`）预算内保留描述，至多 `catalogBudgetMaxTokens`（默认 `5000`）个估算 token。描述无法全部放下时，`usageWindowDays`（默认 `30`）天内使用最多的 skill 保留描述，其余名称合并为一行。挂载能力库时使用次数来自能力库，否则来自会话自身的历史。

后续新增、移除或描述变化会追加一条 `skill-catalog` 消息，其来源带有 `changes`，文本只列出差异；完整性变化或压缩仍会追加完整目录。每个目录来源的 `entries` 都保存变更后的完整目录，新增的可选字段 `omitted` 列出未附描述的条目。上下文注入插件新增用于变更通知的 `skillCatalogDeltaText`。

受影响的是拥有大量 skill 或上下文窗口较小的部署，以及读取 `skill-catalog` 消息文本或期望变化后出现完整替换目录的代码与测试。

## 迁移

1. 要调整预算，在 `@deepseek-ai/dsh-tool-skill` 行上设置 `catalogBudgetRatio`、`catalogBudgetMaxTokens` 或 `usageWindowDays`；参见 [tool-skill 参考](../../../../packages/skill/tool-skill/README.zh.md)。挂载能力库时，`usageWindowDays` 不得超过其 `usageRetentionDays`，否则首个需要预算的目录会使该步骤失败。
2. 从最新 `skill-catalog` 来源的 `entries` 读取会话持有的目录，并把带 `changes` 的来源视为变更通知而不是完整列表。
3. 在已安装 skill 的情况下启动会话，新增一个 skill，确认下一次请求带有以 `The available skill catalog changed. Apply these changes` 开头的通知。
