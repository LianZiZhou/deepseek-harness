---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-20-scenario-kit-applied

[English](2026-12-20-scenario-kit-applied.md) | 中文

## 概述

新增 `scenario-kit/applied` 会话事件，记录会话运行的场景套装及其应用时的展开结果。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-scenario-kit-applied
baseline: false
changes:
  - root: "event:scenario-kit/applied"
    previous: null
    after: "2693ab7fc84fcd972e1eac220d6037c415cad68383bb3f5b068086eb4b222b60"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

在当前写入版本内新增词汇：该事件是没有前身的新根。从未应用套装的会话没有这类记录，读取为不运行任何套装。记录携带完整展开结果，因此恢复或分叉的会话在已存储的套装被编辑或删除后，仍保留其运行时的 Skill 和 MCP 服务器清单。旧读取方在本构建写入的日志中遇到未识别的必需类型时拒绝重建，这是仓库对新增仓内事件类型的既定行为。新的 `scenarioKit` 投影从状态版本 1 开始。套装应用的 Agent 预设和提示词模板分别由各自的 `agent-preset/selected` 和 `prompt-preset/active` 事件记录。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/preset/scenario-kits：全部用例通过，包括 tests/store.spec.ts（应用、切换和清除套装时各记录一条带展开结果的事件，被拒绝的套装不记录任何内容）。

<a id="dev-note"></a>
## 开发备注

无。
