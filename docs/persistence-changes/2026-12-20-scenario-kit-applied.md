---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-20-scenario-kit-applied

English | [中文](2026-12-20-scenario-kit-applied.zh.md)

## Summary

Adds the `scenario-kit/applied` session event, which records the scenario kit a session runs and the expansion of that kit when it was applied.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-scenario-kit-applied
baseline: false
changes:
  - root: "event:scenario-kit/applied"
    previous: null
    after: "2693ab7fc84fcd972e1eac220d6037c415cad68383bb3f5b068086eb4b222b60"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Additive vocabulary at the current writer version: the event is a new root with no predecessor. A Session that never applied a kit carries no such record and reads as running none. The record carries the whole expansion, so a resumed or forked Session keeps the Skill and MCP server lists it ran under after the stored kit is edited or deleted. An older reader meets an unrecognized required type in a log this build wrote and refuses to reconstruct it, which is the repository's standing behavior for a new in-repo event type. The new `scenarioKit` projection starts at state version 1. The Agent preset and prompt templates a kit applies are recorded separately by their own `agent-preset/selected` and `prompt-preset/active` events.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/preset/scenario-kits: every spec passed, including tests/store.spec.ts (applying, switching, and clearing a kit records one event each with its expansion, and a refused kit records nothing).

<a id="dev-note"></a>
## Dev Note

None.
