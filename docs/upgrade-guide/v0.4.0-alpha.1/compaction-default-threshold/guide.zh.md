---
kind: upgrade-guide
description: "@deepseek-ai/dsh-compaction-basic 把默认压力阈值的上限设为 256,000 tokens，不再固定预留 65,536 tokens。要保留旧阈值，请设置 thresholdRatio 和 headroomTokens。"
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

[压力触发阈值指南](../compaction-pressure-trigger/guide.zh.md)描述的是官方发行版的另一种公式，默认值为 `0.9` 和 `32768`。本发行版保留上述阈值，该指南不适用。

`precomputeThresholdRatio` 过去是 `W − O` 的一部分。后台摘要现在从阈值的 `min(1, precomputeThresholdRatio / 0.8)` 处开始，例如默认值 `0.7`、阈值 256,000 时从 224,000 tokens 处开始。

`@deepseek-ai/dsh-compaction` 的 `CompactionControl` 接口新增了方法 `balance()`，该包也不再导出 `DEFAULT_HEADROOM_TOKENS`。 使用 `@deepseek-ai/dsh-compaction-insights` 的客户端须处理没有合格值时缺省的 `InsightSizes.roomyTokens`，以及 `SizeAdvice` 的 `vendor` 和 `estimate` 分支。`vendor` 的 `figures.tool` 为 `window` 时，只展示窗口，不应用为阈值。

## 迁移

1. 要保留旧阈值，请在该条目中同时设置两个键，并在设置了其中之一的每个 `modelPolicies` 项中重复它们：

   ```yaml
   - name: '@deepseek-ai/dsh-compaction-basic'
     config:
       thresholdRatio: 0.8
       headroomTokens: 65536
   ```

   只想改变上限时，设置 `thresholdCapTokens`。用户也可以在 **设置 → 上下文压缩** 中为单个模型选择大小。

2. 要保留原后台摘要起点，把 `precomputeThresholdRatio` 设为 `旧值 × 0.8 × (W − O) / T`，其中 `T` 是新阈值。结果须大于 0 且小于 1。若旧起点晚于 `T`，就无法还原，请保留旧阈值或提前开始。

3. 如果用自己的服务注册为 `compactionControl`，请实现 `balance()`。返回 `{ keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true }` 不会改变任何行为。

4. 在 **设置 → 模型** 中选择供应商，查看 **自动压缩**。显示的阈值包含部署策略和个人设置；单次请求的输出预留和不可压缩的固定输入仍可能改变实际触发位置。
