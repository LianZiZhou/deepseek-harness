---
kind: upgrade-guide
description: "The session skill catalog keeps descriptions within a context-window budget, and later skill changes append a change notice instead of a full replacement catalog."
---

# Skill catalog budget and change notices

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-tool-skill` lists every skill name in the session catalog but keeps descriptions only within a budget of `catalogBudgetRatio` (default `0.02`) of the step model's context window, at most `catalogBudgetMaxTokens` (default `5000`) estimated tokens. When the descriptions do not all fit, the most used skills over `usageWindowDays` (default `30`) keep theirs, and the other names share one line. Use counts come from the capability library while it is mounted, otherwise from the Session's own history.

A later addition, removal, or description change appends a `skill-catalog` message whose source carries `changes` and whose text lists only the differences; a completeness change or compaction still appends a full catalog. Every catalog source's `entries` holds the complete resulting catalog, and a new optional `omitted` field names the entries listed without a description. The context injections plugin gains `skillCatalogDeltaText` for the change notice.

Affected: deployments with many skills or small context windows, and code or tests that read `skill-catalog` message text or expect a full replacement catalog after a change.

## Migration

1. To change the budget, set `catalogBudgetRatio`, `catalogBudgetMaxTokens`, or `usageWindowDays` on the `@deepseek-ai/dsh-tool-skill` row; see the [tool-skill reference](../../../../packages/skill/tool-skill/README.md). With the capability library mounted, keep `usageWindowDays` at most its `usageRetentionDays`, or the first budgeted catalog fails the step.
2. Read the catalog a Session holds from the newest `skill-catalog` source's `entries`, and treat a source with `changes` as a change notice rather than a full list.
3. Start a Session with skills installed, add a skill, and confirm the next request carries a notice beginning with `The available skill catalog changed. Apply these changes`.
