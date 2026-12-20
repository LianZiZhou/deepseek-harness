---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-20-prompt-preset-active

[English](2026-12-20-prompt-preset-active.md) | 中文

## 概述

新增 `prompt-preset/active` 会话事件，记录会话按顺序运行的提示词模板，以及解析这些模板所依据的手动开关。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-prompt-preset-active
baseline: false
changes:
  - root: "event:prompt-preset/active"
    previous: null
    after: "b20854c87edc166849aa093ece6d88b6509d712395dc8ab616352b029949ad54"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

在当前写入版本内新增词汇：该事件是没有前身的新根，`prompt-preset/selected` 的结构不变。新读取方把旧的 `prompt-preset/selected` 记录折叠为只含一个模板、开关未知的模板栈，并按早期构建重新选择的方式推断这些开关，因此旧会话恢复时仍运行原来的预设。本构建不再写入 `prompt-preset/selected`。旧读取方在本构建写入的日志中遇到未识别的必需类型时拒绝重建，这是仓库对新增仓内事件类型的既定行为。`promptPreset` 投影现在也折叠新事件，因此其状态版本由 1 升为 2，旧检查点通过完整重放重建。即使跳过该记录也不会丢失模型可见内容，因为渲染后的提示词另以 `system/message` 文本持久保存。

<a id="verification"></a>
## 验证

node_modules/.bin/vitest run packages/preset/prompt-presets：全部用例通过，包括 tests/session.spec.ts（两个投影都能折叠新旧记录）和 tests/stack.spec.ts（早期构建的记录可以恢复，保留手动选择的预设，并重新解析由模型选择的预设）。

<a id="dev-note"></a>
## 开发备注

无。
