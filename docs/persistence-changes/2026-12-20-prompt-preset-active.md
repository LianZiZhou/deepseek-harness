---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-20-prompt-preset-active

English | [中文](2026-12-20-prompt-preset-active.zh.md)

## Summary

Adds the `prompt-preset/active` session event, which records the ordered prompt templates a session runs and the hand-made toggles they were resolved from.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-20-prompt-preset-active
baseline: false
changes:
  - root: "event:prompt-preset/active"
    previous: null
    after: "b20854c87edc166849aa093ece6d88b6509d712395dc8ab616352b029949ad54"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Additive vocabulary at the current writer version: the event is a new root with no predecessor, and `prompt-preset/selected` keeps its shape. A newer reader folds an old `prompt-preset/selected` record as a one-element template stack whose toggles are unknown, and resolves those toggles the way the earlier build re-selected, so old sessions resume under the preset they ran. This build no longer writes `prompt-preset/selected`. An older reader meets an unrecognized required type in a log this build wrote and refuses to reconstruct it, which is the repository's standing behavior for a new in-repo event type. The `promptPreset` projection now also folds the new event, so its state version moved from 1 to 2 and old checkpoints rebuild by full replay. Nothing model-visible is lost if the record is skipped, because the rendered prompt is separately durable as `system/message` text.

<a id="verification"></a>
## Verification

node_modules/.bin/vitest run packages/preset/prompt-presets: every spec passed, including tests/session.spec.ts (both projections fold old and new records) and tests/stack.spec.ts (an earlier build's record resumes, keeps a hand-chosen preset, and re-resolves a model-chosen one).

<a id="dev-note"></a>
## Dev Note

None.
