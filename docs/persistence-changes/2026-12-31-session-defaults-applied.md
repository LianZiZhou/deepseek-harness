---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-31-session-defaults-applied

English | [中文](2026-12-31-session-defaults-applied.zh.md)

## Summary

Adds the `session-defaults/applied` session event, which records the values that the layered session defaults last gave to a blank session.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Additive vocabulary at the current writer version: the event is a new root with no predecessor. A Session without the record reads as one that the layers never gave a value, which is how every older log reads. Each record replaces the previous one as a whole. The values themselves are recorded by the events of their owners, `agent-preset/selected`, `permission/preset`, and `model/selection`; this event only tells which of them came from the layers. An older reader meets an unrecognized required type in a log this build wrote and refuses to reconstruct it, which is the repository's standing behavior for a new in-repo event type. The new `sessionDefaults` projection starts at state version 1.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/preset/session-defaults: every spec passed, including tests/apply.spec.ts (creating a session records its values once, an unchanged result records nothing, a session resumed after a restart keeps the user's own changes, and the first turn ends the projection).

<a id="dev-note"></a>
## Dev Note

None.
