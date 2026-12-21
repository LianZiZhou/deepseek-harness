---
kind: upgrade-guide
description: "The Web bundle no longer inserts the perf-snapshot row, so a launch overlay alone cannot turn on performance snapshots."
---

# Select the performance snapshots bundle

English | [中文](guide.zh.md)

## Change

The Web bundle included a disabled `perf-snapshot` row. The installation now ships `@deepseek-ai/dsh-perf-snapshot` as an optional bundle with the same row id. New profiles leave it off.

## Migration

1. Start the profile normally. For a Web profile with a literal `disabled: false` override in its own `cordis.patch.yml`, startup selects the bundle in `package.json` and removes the redundant switch. It retains sampling settings. A final `disabled: true` leaves the bundle off.
2. If you enabled the old row through a shared patch, a `--patch` overlay or an expression, select **Plugins → More → Performance snapshots** in each affected profile. The overlay can then override the row.
3. Verify that `/perf-snapshot` is available only in profiles where you want sampling.
