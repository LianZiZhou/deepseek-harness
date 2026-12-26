---
kind: upgrade-guide
description: "系统消息可以只携带段中新增的行，读取方必须将其与此前文本合并。"
---

# 系统提示词段的新增行

[English](guide.md) | 中文

## 变更

会话进行中，如果某个系统提示词段只增加了行，下一个 `system/message` 事件只携带这些行，不再携带整个段。对应的 `source.sections` 条目为 `state: 'extended'`，并带有 `additions` 列表；每一项包含 `line`（此前文本中位于插入位置之前的行数）和 `contentIndex`（插入行所在的块）。空列表只更新 `order`。只增加内容的完整提示词也这样发送：消息带有 `complete: true`，但没有 `reset`。删除、改写或移动任何文本时，仍然发送整个段或整份完整提示词。

受影响的是从 Session 日志或 SDK 事件读取 `source.sections` 的代码，以及文本必须整体阅读的段。较早的版本会拒绝打开包含此类条目的 Session，日志保持不变。兼容性说明见[持久化记录](../../../persistence-changes/2026-12-26-system-section-additions.zh.md)。

## 迁移

1. 在按 `section.state` 分支的代码中处理 `extended`。将该段此前的文本和各插入项（`text` 从对应的 `contentIndex` 读取）传给 `@deepseek-ai/dsh-llm/message` 的 `extendSectionText`，或自行插入这些行。
2. 不要把每条带有 `complete: true` 的消息都当作整份提示词；请检查 `reset`。
3. 如果模型在每次变化后都必须整体阅读某个段，请在 `ctx.systemPrompt.section()` 中设置 `replacement: ''`。
4. 验证方法：在会话进行中给某个段追加一行，确认读取方得到此前文本加上新行。
