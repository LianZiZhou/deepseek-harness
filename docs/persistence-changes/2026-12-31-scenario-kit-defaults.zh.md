---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-31-scenario-kit-defaults

[English](2026-12-31-scenario-kit-defaults.md) | 中文

## 概述

为会话事件 `scenario-kit/applied` 增加可选字段 `origin`，并为它记录的套件展开结果增加可选字段 `permission`、`model`、`reasoningEffort` 和 `startText`。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-31-scenario-kit-defaults
baseline: false
changes:
  - root: "event:scenario-kit/applied"
    previous: "2026-12-20-scenario-kit-applied"
    after: "6acc5c5e41ff4f68166a0f676580a43fb692d975b83ab07d30e6c071b2c4c4f4"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增的属性都是可选的，旧日志仍然有效。没有 `origin` 的记录按用户选择的套件读取，写下它的版本对所有记录都是这样处理的；它还表示那个版本把套件的提示词模板记录成了会话里手动打开的模板，下一次换套件时移除这些开关。旧版读取者忽略新字段：它把默认套件当作会话选择的套件，并保持没有变化的技能和 MCP 服务器列表。权限、模型和推理强度本身由 `permission/preset` 和 `model/selection` 记录。`scenarioKit` 投影的状态版本升为 2，因为状态里多了旧记录的标记；客户端读到的视图字段不变。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/preset/scenario-kits：全部通过，包括 tests/driver.spec.ts（默认套件和用户选择的套件记录各自的来源；没有 `origin` 的记录按用户选择读取，并在下一次换套件时移除它的模板开关）和 tests/fields.spec.ts（展开结果的新字段）。

<a id="dev-note"></a>
## 开发备注

无。
