---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 最迟在 256,000 tokens 处开始自动压缩，并且默认不再保留 65,536 tokens 的空闲空间；依赖旧阈值的部署需要设置 thresholdRatio 与 headroomTokens。"
---

# `@deepseek-ai/dsh-compaction-basic` 默认在不同的大小处压缩

[English](guide.md) | 中文

## 变更

设 `W` 为上下文窗口、`O` 为请求的输出上限，自动压缩过去默认在 `min(0.8 × W, W − O − 65536)` tokens 处开始。现在在 `min(0.8 × W, 0.9 × (W − O), L, 256000)` 处开始，其中 `L` 是仍能同时容纳一次回复和一次完整摘要请求的最大请求。后三项的最小值不足 40,000 tokens 的模型没有默认阈值。

| `W` | `O` | 旧阈值 | 新阈值 |
|---|---|---|---|
| 1,000,000 | 32,000 | 800,000 | 256,000 |
| 200,000 | 32,000 | 102,464 | 151,200 |
| 128,000 | 8,000 | 54,464 | 90,154 |
| 80,000 | 8,000 | 6,464 | 48,154 |
| 64,000 | 8,000 | 从不 | 从不 |

受影响的是含有 `@deepseek-ai/dsh-compaction-basic` 条目、且该条目或它的 `modelPolicies` 项既没有设置 `thresholdRatio` 也没有设置 `headroomTokens` 的组合。设置了这两个键的地方照旧工作，只是单独设置 `thresholdRatio` 时，保留的是新的空闲空间而不是 65,536 tokens。新键 `thresholdCapTokens` 可以替换 256,000 这一上限；设置了 `thresholdRatio` 或 `headroomTokens` 的地方没有这一上限。

`precomputeThresholdRatio` 过去是 `W − O` 的一部分。后台摘要现在从阈值的 `precomputeThresholdRatio / 0.8` 处开始，例如默认值 `0.7`、阈值 256,000 时从 224,000 tokens 处开始。

`@deepseek-ai/dsh-compaction` 的 `CompactionControl` 接口新增了方法 `balance()`，该包也不再导出 `DEFAULT_HEADROOM_TOKENS`。

## 迁移

1. 要保留旧阈值，请在该条目中同时设置两个键，并在设置了其中之一的每个 `modelPolicies` 项中重复它们：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 65536
   ```

   只想改变上限时，设置 `thresholdCapTokens`。用户也可以在 **设置 → 上下文压缩** 中为单个模型选择大小。

2. 如果该条目设置了 `precomputeThresholdRatio`，把旧值乘以 `0.8 × (W − O) / 阈值`，后台摘要就会在与以前相同的大小处开始。

3. 如果用自己的服务注册为 `compactionControl`，请实现 `balance()`。返回 `{ keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }` 不会改变任何行为。

4. 要确认结果，打开 **设置 → 模型**，选择供应商，在 **自动压缩** 中查看每个模型在多大时压缩。
