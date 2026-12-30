---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-20-capability-change-source

English | [中文](2026-12-20-capability-change-source.zh.md)

## Summary

Adds the capability-change, truncation-recovery, team-gate-feedback, and subagent-settle-gate message producer kinds, and the optional denyPrefixes field that subagent descriptor tool filters inherit from ToolRestriction.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

This remains Session format V4. The four producer kinds are new nonempty source kinds in user and developer messages, which may also occur in queued inbox and title-request messages; released V4 readers retain unknown direct source kinds with their fields and derive model history normally, and current readers keep every existing kind, field, and discriminator. None of the kinds uses the retired plugin wrapper. The descriptor field is a type-only widening: no producer writes toolFilter in new subagent descriptors, and both released and current descriptor readers refuse a persisted toolFilter that carries denyPrefixes as an unknown field instead of resuming with a wider tool set.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/session/session-format-v3-to-v4/tests/message-sources.spec.ts packages/session/session-format-v3-to-v4/tests/sources.spec.ts (39 tests passed); node_modules/.bin/vitest run packages/subagent/subagent/tests/service.spec.ts -t 'malformed persisted descriptor' (24 tests passed, including the denyPrefixes refusal); node_modules/.bin/vitest run packages/workspace/capability-library (27 tests passed, including the capability-change notice).

<a id="dev-note"></a>
## Dev Note

None.
