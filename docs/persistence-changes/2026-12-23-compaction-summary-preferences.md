---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-23-compaction-summary-preferences

English | [中文](2026-12-23-compaction-summary-preferences.zh.md)

## Summary

Adds optional `instruction`, `contextTokens`, and `reasoningEffort` to `compaction/summary`: the complete summarization directive when it differs from the shipped one, the estimated size of the next model request before and after the replacement, and the reasoning effort the user chose for summaries. Also records the `message-edit` message source that the fork's sent-message editing already writes: a notice with `summary`, `messageId`, and the revised `text`.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-compaction-summary-preferences
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-20-skill-catalog-budget"
    after: "06eb32ba1bba3a35464bcb46b68da31be0f77eb212c24e3e85bcf99560d86794"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-12-13-compaction-summary-request-omissions"
    after: "662ccdaf4a609cc6c4808176e29c55c32345e8f79b73dd785cbeabd5bb460c4a"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-20-skill-catalog-budget"
    after: "d860280d7cc913b8fe9df36d5068b722fd00265ff4a4fa166ec6e8b76987dff0"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-20-skill-catalog-budget"
    after: "6113b6319df41498abc1938aabb7c0819b61b2cf61777e37afbf411c6391afdf"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-20-skill-catalog-budget"
    after: "f4962dc862ad5bacaa818be2e67fe59e9540e9548fbadd1132fb65264eaca58d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: all three properties are absent in every record written before this change. Absent `instruction` means the shipped directive, absent `reasoningEffort` means the adapter's default, and absent `contextTokens` means the sizes were not recorded. No reader derives messages, prices, or the surface from them; `shadowedRange`, `shadowedSeqs`, and the adjacent replacement keep their meaning, so an older reader that ignores the new properties replays the same surface. The `message-edit` source is a new variant of an open source union: its message carries the complete model-visible text, so a reader that does not know the kind replays the same request and shows the generic notice row.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/compaction/{compaction,compaction-basic,command-compact,compaction-image-offload,compaction-tool-result-pruner}: 27 files, 580 tests passed, including cases that assert the logged properties. The compaction and model-switch snapshot scenarios differ from their expected sessions only by the added `contextTokens`.

<a id="dev-note"></a>
## Dev Note

None.
