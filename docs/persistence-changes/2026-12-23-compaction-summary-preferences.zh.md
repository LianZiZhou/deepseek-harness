---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-23-compaction-summary-preferences

[English](2026-12-23-compaction-summary-preferences.md) | 中文

## 概述

为 `compaction/summary` 增加可选的 `instruction`、`contextTokens` 与 `reasoningEffort`：与随附指令不同时的完整摘要指令、替换前后下一次模型请求的估算大小，以及用户为摘要选择的推理强度。同时记录 fork 的已发送消息编辑功能已在写入的 `message-edit` 消息来源：带有 `summary`、`messageId` 与修订后 `text` 的通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-compaction-summary-preferences
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-20-skill-catalog-budget"
    after: "06eb32ba1bba3a35464bcb46b68da31be0f77eb212c24e3e85bcf99560d86794"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-12-13-compaction-summary-request-omissions"
    after: "662ccdaf4a609cc6c4808176e29c55c32345e8f79b73dd785cbeabd5bb460c4a"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-20-skill-catalog-budget"
    after: "d860280d7cc913b8fe9df36d5068b722fd00265ff4a4fa166ec6e8b76987dff0"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-20-skill-catalog-budget"
    after: "6113b6319df41498abc1938aabb7c0819b61b2cf61777e37afbf411c6391afdf"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-20-skill-catalog-budget"
    after: "f4962dc862ad5bacaa818be2e67fe59e9540e9548fbadd1132fb65264eaca58d"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效：此变更之前写入的所有记录都没有这三个属性。缺少 `instruction` 表示使用随附指令，缺少 `reasoningEffort` 表示使用适配器默认值，缺少 `contextTokens` 表示没有记录大小。没有读取方从中派生消息、价格或表层；`shadowedRange`、`shadowedSeqs` 与相邻的替换含义不变，因此忽略新属性的旧读取方会回放出相同的表层。`message-edit` 来源是开放来源联合类型的新变体：其消息携带完整的模型可见文本，因此不认识该类型的读取方会回放出相同的请求，并显示通用通知行。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/compaction/{compaction,compaction-basic,command-compact,compaction-image-offload,compaction-tool-result-pruner}：27 个文件、580 个测试通过，包括断言已记录属性的用例。压缩与模型切换的快照场景与预期会话的差异只有新增的 `contextTokens`。

<a id="dev-note"></a>
## 开发备注

无。
