---
kind: upgrade-guide
description: "一条消息可以引用任意数量的会话；已完成的会话只提供 agent 的最后一条消息，数量过多时只提供标题。"
---

# 不限数量的会话引用

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session-reference` 过去每条消息最多接受三个被引用会话，超出时以 `a message may reference at most 3 sessions` 使该轮失败。现在默认接受任意数量。`maxReferences` 变为可选上限，没有最大值，也没有默认值；导出项 `MAX_REFERENCES` 已移除。

模型可见的快照也有变化。最新一轮已完成的会话只提供 agent 的最后一条消息；仍在运行或被中断的会话仍提供有界的对话内容。一条消息引用的会话超过 `inlineReferenceLimit`（默认 `10`）个时，只列出标题，并建议把已保存的快照委派给 subagent。每个快照条目带有 `included` 字段，取值为 `final-message`、`conversation` 或 `title`。多个来源的自动预算共享上下文窗口的 `totalReferenceContextFraction`（默认 `0.5`）。

`@deepseek-ai/dsh-session-query` 的 `SessionSurfaceSnapshot` 新增必需字段 `latestTurnEnd`，准备阶段通过新方法 `readSurfaces` 读取来源。

受影响的是依赖三个上限的部署、导入 `MAX_REFERENCES` 的代码、读取 `## Referenced sessions` 文本的代码或测试，以及构造 `SessionSurfaceSnapshot` 值或为引用准备替换 `readSurface` 的代码。

## 迁移

1. 要保留上限，在 `@deepseek-ai/dsh-session-reference` 行上设置 `maxReferences`。已配置的 `1` 到 `3` 保持原有含义，因此要取消上限需删除该键；参见[会话引用的用法与配置表](../../../../packages/context/session-reference/README.zh.md#use-this-package)。
2. 把对 `MAX_REFERENCES` 的导入替换为你自己的配置值。
3. 要读取已完成会话的更早消息，使用 `## Reference omissions` 一节给出的完整快照。
4. 为构造的 `SessionSurfaceSnapshot` 值添加 `latestTurnEnd`：最新一轮的结束原因，或 `null`。
5. 在一条消息中引用四个会话，确认该轮正常开始，且快照列出全部四个会话。
