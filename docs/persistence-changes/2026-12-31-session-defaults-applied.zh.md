---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-31-session-defaults-applied

[English](2026-12-31-session-defaults-applied.md) | 中文

## 概述

新增会话事件 `session-defaults/applied`，记录分层的会话默认值上次给空白会话的值。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-31-session-defaults-applied
baseline: false
changes:
  - root: "event:session-defaults/applied"
    previous: null
    after: "bb5d8a2f43084a93197920309e4685146397621454276c4c49ce3758a63b1af0"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

在当前写入版本下增加词汇：该事件是没有前身的新根。没有这条记录的会话按各层从未给过值读取，所有旧日志都属于这种情况。每条记录整体替换上一条。值本身由其所有者的事件 `agent-preset/selected`、`permission/preset` 和 `model/selection` 记录；本事件只说明其中哪些来自各层。旧版读取者在本构建写出的日志里遇到不认识的必读类型时拒绝重建，这是仓库对新增内部事件类型的既有行为。新的 `sessionDefaults` 投影从状态版本 1 开始。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/preset/session-defaults：全部通过，包括 tests/apply.spec.ts（创建会话时各值只记录一次，结果不变时不记录，重启后恢复的会话保留用户自己的改动，第一轮开始后投影结束）。

<a id="dev-note"></a>
## 开发备注

无。
