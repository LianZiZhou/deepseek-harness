---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-20-skill-catalog-budget

[English](2026-12-20-skill-catalog-budget.md) | 中文

## 概述

为 `skill-catalog` 消息来源新增可选字段 `omitted` 与 `changes`，分别记录因目录预算只列名称的技能，以及变更通知中新增、移除和描述变化的技能。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-skill-catalog-budget
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-20-capability-change-source"
    after: "c8877cb42fa6b2674729e4423a3d8e57d73fc695c49a2a57fb4d4384b66c8de6"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-20-capability-change-source"
    after: "2faecdc7e32f10a41764d975cd8c10a791f1b58f0afd6ea4cf56621c6bf67316"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-20-capability-change-source"
    after: "09f57fafaa4b94aaf06c1adcdf9b889a0be1f20cecdab5ccfbb770da8d441f06"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-20-capability-change-source"
    after: "14003ea40404c7ac6d45cfcbfa4eb1a04fd9282faeaea83c68baf0407975afe2"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

两个字段都是当前写入版本下对已有来源变体的可选新增。`entries` 仍保存完整的结果目录，因此忽略新字段的旧读取器算出相同的目录摘要，并继续重建日志。新读取器把不含这两个字段的记录视为列出全部描述的完整目录。

<a id="verification"></a>
## 验证

`vitest run packages/skill/tool-skill` 覆盖带预算的目录、变更通知和压缩后的重建；记录后 `persistence-changes --check` 与历史一致。

<a id="dev-note"></a>
## 开发备注

无。
