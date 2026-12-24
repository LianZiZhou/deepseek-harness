---
kind: upgrade-guide
description: "Compaction saves the messages it replaces and the base keeps saved text in the DSH home without an age limit, `ToolResultPruner.pruneSession` returns a promise, and the pruner setting `wireCut` has no effect."
---

# Compaction saves what it removes

English | [中文](guide.zh.md)

## Change

A compaction now writes the messages it replaces to one plain-text file, and its checkpoint names that file. Older tool results that are cut in the middle name a file with their complete text. Earlier releases saved neither.

The shipped base stores these files, and the oversized tool results it already saved, in `<DSH_HOME>/spill`, and deletes them only when their Session is purged. Before, saved text went to a private directory under the operating system's temporary directory and was deleted at a start more than 30 days later. Everyone who uses a shipped profile is affected: conversation text stays on disk longer, readable by the current user only, and the directory grows with the number of compactions. The `@deepseek-ai/dsh-spill-local` package alone keeps its former defaults.

In `@deepseek-ai/dsh-compaction-basic`, `includeFailedToolCalls` now defaults to `true`, so the recent dialogue in a checkpoint includes failed tool calls. A checkpoint also repeats the user's earlier messages, up to `userMessageTokens`.

In `@deepseek-ai/dsh-compaction-tool-result-pruner`, `pruneSession(session)` returns a promise, leaves the 12 newest results and every unread result whole, and saves the text it cuts. The setting `wireCut` still loads but has no effect: requests no longer omit old tool results after an idle period, and `true` logs a warning.

## Migration

1. To delete saved text by age again, add the setting to your `cordis.yml` or patch. A checkpoint can then name a file that no longer exists:

   ```yaml
   - id: spill-local
     config:
       root: !!js dshHomePath('spill')
       cleanupPeriodDays: 30
   ```

2. To write no conversation copies, set `saveRecord: false` on `@deepseek-ai/dsh-compaction-basic`. Cut tool results are saved whenever a spill backend is loaded.
3. To leave failed tool calls out of the recent dialogue, set `includeFailedToolCalls: false` on the same plugin. To repeat no earlier user messages, set `userMessageTokens: 0`.
4. Delete `wireCut` from the pruner's configuration.
5. In plugins, replace `ctx.toolResultPruner.pruneSession(session)` with `await ctx.toolResultPruner.pruneSession(session)`. Pass `{ includeRecent: true }` to cut the newest and unread results as before.
6. Run `/compact` in a Session. The checkpoint contains `<user-messages>` and the path of a file under `<DSH_HOME>/spill`, and the log shows no warning about `wireCut`.
