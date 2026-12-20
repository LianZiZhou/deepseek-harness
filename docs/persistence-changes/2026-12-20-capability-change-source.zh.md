---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-20-capability-change-source

[English](2026-12-20-capability-change-source.md) | 中文

## 概述

新增 capability-change、truncation-recovery、team-gate-feedback 与 subagent-settle-gate 消息生产者种类，以及子代理描述符工具过滤从 ToolRestriction 继承的可选 denyPrefixes 字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-capability-change-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "dd547438fb1845b3c5a3c02349a29966717ba6e88eecd2673214f7dc08522832"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "3ba8c876dbdf3ae45e0fe32b18af613152a9f8ce0895dcadb292a1909ccb9620"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "e00bcc947a976217c0cea0fcc9fcabd93eb64753be9ee1bdaad81e8209b26e6d"
    decision: same-version
  - root: "event:subagent/descriptor"
    previous: "2026-09-11-initial"
    after: "182c9a309f65c48646cd507dcfbb73af51b0f931c0c27ec33bf086cd0b2d2520"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "ce504ac396563076f37c94854c8564fc0cd26fbdcb8adf21ac488d1161a80ae4"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

仍为 Session 格式 V4。这四个生产者种类是用户与开发者消息中新的非空来源种类，也可能出现在排队的 inbox 与标题请求消息中；已发布的 V4 读取方保留未知的直接来源种类及其字段，并正常推导模型历史，当前读取方保留所有既有种类、字段与判别符。这些种类都不使用已退役的 plugin 包装。描述符字段只是类型上的放宽：新的子代理描述符中没有任何生产者写入 toolFilter，已发布与当前的描述符读取方都会把携带 denyPrefixes 的持久化 toolFilter 作为未知字段拒绝，而不会以更宽的工具集恢复。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts packages/session/session-format-v3-to-v4/tests/sources.spec.ts（39 个测试通过）；node_modules/.bin/vitest run packages/subagent/subagent/tests/service.spec.ts -t 'malformed persisted descriptor'（24 个测试通过，包括拒绝 denyPrefixes）；node_modules/.bin/vitest run packages/workspace/capability-library（27 个测试通过，包括 capability-change 通知）。

<a id="dev-note"></a>
## 开发备注

无。
