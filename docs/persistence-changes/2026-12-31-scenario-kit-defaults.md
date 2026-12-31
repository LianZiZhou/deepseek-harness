---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-31-scenario-kit-defaults

English | [中文](2026-12-31-scenario-kit-defaults.zh.md)

## Summary

Adds the optional `origin` field to the `scenario-kit/applied` session event, and the optional `permission`, `model`, `reasoningEffort`, and `startText` fields to the kit expansion it records.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Every added property is optional, so an older log stays valid. A record without `origin` reads as a kit the user picked, which is how the build that wrote it treated every record; it also marks that the build turned the kit's prompt templates on as Session toggles, and the next kit switch removes them. An older reader ignores the new fields: it lists a default kit as one the Session chose, and keeps the Skill and MCP server lists, which are unchanged. The permission, model, and effort themselves are recorded by `permission/preset` and `model/selection`. The `scenarioKit` projection moves to state version 2, because its state holds the marker of older records; the view that clients read keeps its fields.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/preset/scenario-kits: every spec passed, including tests/driver.spec.ts (a default and a picked kit record their origin, and a record without `origin` reads as picked and gives up its template toggles at the next switch) and tests/fields.spec.ts (the new expansion fields).

<a id="dev-note"></a>
## Dev Note

None.
