---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-system-section-additions

[English](2026-12-26-system-section-additions.md) | 中文

## 概述

为系统提示词段记录增加 `extended` 状态。系统消息可以只携带插入某个段的行以及每处插入的行位置，不必携带该段的完整文本。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-system-section-additions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "33b4f0a2748596c3ece08a7f2f445b8619f93081bcf2e391913f3f1dbe997dfa"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "52ae95e9101d01539158ed1ff8be9a0fa1ce0efe5000d990c20cf14f805b7903"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "fb0787ada7bc3e5550f4228c9741edebcd7d8bdfb2401c5b3b2232ddf778df2f"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "914f10884e16cd951249918d0edf8d9c2ead2213dd5008ac11624f2dafdca6b0"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-16-browser-screenshot-css-viewport"
    after: "bc11c85c2c13f700ddfc03c1b1706830618ea3dabbf43bad14ab14bee8278c9f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效，含义不变；`active` 和 `retired` 记录没有变化。此版本的读取方将这些行插入同一段此前的文本，得出完整文本；缺少此前文本时，在下一次请求前重建提示词。较早的读取方只接受 `active` 和 `retired`，因此加载 Session 时，段校验会拒绝整个事件。它们在运行之前就拒绝该 Session；该事件是完整的 JSON，不属于残缺尾部恢复，不会截断任何内容。不含此类记录的日志在较早的版本中照常打开。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/core/system-prompt packages/core/session-store/tests/canonical-envelopes.spec.ts packages/client/ui-conversation/tests/system-prompt.client.spec.ts：全部测试通过。测试覆盖开头、中间和末尾的插入、日志回放、压缩后的重建、缺少此前文本的情况、每条持久化入口上格式错误的插入项，以及对未知段状态的拒绝，较早的读取方正是这样处理 `extended`。

<a id="dev-note"></a>
## 开发备注

无。
