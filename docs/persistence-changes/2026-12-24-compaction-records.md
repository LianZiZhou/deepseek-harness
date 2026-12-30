---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-24-compaction-records

English | [中文](2026-12-24-compaction-records.zh.md)

## Summary

Adds an optional `records` list to `compaction/summary`: the saved copies of the replaced messages that the checkpoint names, oldest part first, each with its locator, byte length, and retrieval guidance.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-24-compaction-records
baseline: false
changes:
  - root: "event:compaction/summary"
    previous: "2026-12-23-compaction-summary-preferences"
    after: "9747b8adb3c1d1554a67552687d3045a224d97371ae3f0c114aecd1447d778cb"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. An absent value means that no copy was saved: the version that wrote the event did not save copies, no spill backend was loaded, saving was disabled, or it failed. Only `dsh-compaction-basic` reads the field, when a later compaction replaces that checkpoint and its own checkpoint names the earlier copies again. Older readers keep the field as opaque data and then name no earlier copies; the messages themselves stay in the Session log.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/compaction packages/spill: all tests passed. They include a compaction whose `compaction/summary` event and checkpoint name the saved copy, a second compaction that names the copies of both, and compactions without a spill store and after a failed write, whose events hold no `records`.

<a id="dev-note"></a>
## Dev Note

None.
