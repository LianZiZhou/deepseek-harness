---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-browser-screenshot-css-viewport

English | [中文](2026-12-16-browser-screenshot-css-viewport.zh.md)

## Summary

An image reference can specify its logical width and height in `coordinateSpace`. When the preview size differs, `requestImageHandleText()` includes a per-axis conversion from preview pixels to logical coordinates.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-browser-screenshot-css-viewport
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "00bde411cf9d127fb802205b5dec24965b77b2b93930514192e5bbb6edec40d5"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-12-23-max-tokens-lowered-cap"
    after: "d21d617b54a3e5e7fa3bfd44b17bdca34e7c39f50204755af55b7e99a471b828"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-23-max-tokens-lowered-cap"
    after: "a45a01321b7adfd7ee48b35a7de5cd6a569b79e0470754f3e86560a0b3dcf3b8"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-12-24-compaction-records"
    after: "1a98437855c36141c362969c9e58c9d266a08c2c716305d714b8c40b8686df7e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "8800179afe2c1a861c080335f71b0b733bdf8a14bad5a2879d0e6616f3a5b95e"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "0d8905f9ce9166c8fa5502012e6a1d989eab74a140ca52153a6deb8ad4b9cb4f"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-10-21-system-section-admissions"
    after: "59f8cd636e82054bd420ffc7c763a3e2211c57eed9cc2c5b45131fc4a15462fc"
    decision: same-version
  - root: "event:team/message/queued"
    previous: "2026-09-16-session-format-v4"
    after: "9119de827b0684d4d6bbc0ca7fcd1f5410fde211b9ddb28bb245694d21729e14"
    decision: same-version
  - root: "event:tool/ptc-dispatch"
    previous: "2026-10-05-ptc-operation-metadata"
    after: "ea9f50a8b7fc4f004c0c0146e62cd3a22a4200664712a41d6f9617af3afc1ec2"
    decision: same-version
  - root: "event:tool/result"
    previous: "2026-09-16-session-format-v4"
    after: "17192b50dbce4e099357665050a752401e2e8a24524215e39349bab8ac9b5d05"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "2a1bbbc112f3a418b336c3bc101f02d39399b544ca88531acec884c892d4bb8b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers can ignore the optional `coordinateSpace` field and display the same image. New readers omit the conversion notice for references without this field. Image identity and stored bytes are unchanged.

<a id="verification"></a>
## Verification

LLM tests cover smaller, larger and equal-size previews, absent dimensions and two references to the same bytes.

<a id="dev-note"></a>
## Dev Note

None.
