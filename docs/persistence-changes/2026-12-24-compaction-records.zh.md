---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-24-compaction-records

[English](2026-12-24-compaction-records.md) | 中文

## 概述

为 `compaction/summary` 新增可选的 `records` 列表：检查点写明的、被替换消息的保存副本，从最旧的部分开始，每项包含定位符、字节数和读取提示。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-24-compaction-records
baseline: false
changes:
  - root: "event:compaction/summary"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "9747b8adb3c1d1554a67552687d3045a224d97371ae3f0c114aecd1447d778cb"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。没有该值表示没有保存副本：写入该事件的版本不保存副本、没有加载溢出存储后端、保存已关闭，或保存失败。只有 `dsh-compaction-basic` 读取该字段：后来的压缩替换该检查点时，新的检查点会再次写明较早的副本。旧版读取方把该字段作为不透明数据保留，之后的检查点不再写明较早的副本；消息本身仍在会话日志中。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/compaction packages/spill：全部通过。其中包括：压缩后 `compaction/summary` 事件与检查点写明保存的副本；第二次压缩写明两次的副本；没有溢出存储或写入失败时，事件不含 `records`。

<a id="dev-note"></a>
## 开发备注

无。
