---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-system-section-additions

English | [中文](2026-12-26-system-section-additions.zh.md)

## Summary

Adds the `extended` state to system-prompt section records. A system message can carry only the lines inserted into a section, with the line position of each insertion, instead of the section's whole text.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing records remain valid and keep their meaning; `active` and `retired` records are unchanged. Readers of this version derive the complete text by inserting the lines into the earlier text of the same section, and rebuild the prompt before the next request when that text is missing. Older readers accept only `active` and `retired`, so their section validation rejects the whole event when they load the Session. They refuse it before running, and because the event is complete JSON this is not torn-tail recovery and truncates nothing. A log without such records opens in older versions as before.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/core/system-prompt packages/core/session-store/tests/canonical-envelopes.spec.ts packages/client/ui-conversation/tests/system-prompt.client.spec.ts: all tests passed. They cover insertion at the beginning, middle, and end, replay of the log, a rebuild after compaction, missing earlier text, malformed insertions on every persisted entry path, and rejection of an unknown section state, which is how older readers treat `extended`.

<a id="dev-note"></a>
## Dev Note

None.
