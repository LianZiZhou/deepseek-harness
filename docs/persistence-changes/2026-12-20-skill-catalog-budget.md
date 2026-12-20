---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-20-skill-catalog-budget

English | [中文](2026-12-20-skill-catalog-budget.zh.md)

## Summary

Adds the optional `omitted` and `changes` fields to the `skill-catalog` message source, which record the skills listed by name only under the catalog budget and the added, removed, and changed skills of a change notice.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Both fields are optional additions to an existing source variant at the current writer version. `entries` still holds the complete resulting catalog, so an older reader that ignores the new fields computes the same catalog digest and keeps reconstructing the log. A newer reader treats a record without them as a full catalog with every description listed.

<a id="verification"></a>
## Verification

`vitest run packages/skill/tool-skill` covers budgeted catalogs, change notices, and the rebuild after compaction; `persistence-changes --check` matches the history after this record.

<a id="dev-note"></a>
## Dev Note

None.
