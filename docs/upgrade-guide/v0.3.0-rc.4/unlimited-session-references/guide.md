---
kind: upgrade-guide
description: "A message may reference any number of sessions; completed sessions contribute only the agent's last message, and long lists contribute only titles."
---

# Unlimited session references

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-session-reference` accepted at most three referenced sessions per message and failed the turn with `a message may reference at most 3 sessions`. It now accepts any number by default. `maxReferences` is an optional limit without a ceiling or a default, and the `MAX_REFERENCES` export is removed.

The model-visible snapshot changes as well. A session whose newest turn completed contributes only the agent's last message; a running or interrupted session still contributes its bounded conversation. A message that cites more than `inlineReferenceLimit` (default `10`) sessions lists only their titles and recommends delegating the saved snapshots to subagents. Each snapshot entry carries an `included` field with `final-message`, `conversation`, or `title`. Automatic budgets of several sources share `totalReferenceContextFraction` (default `0.5`) of the context window.

`SessionSurfaceSnapshot` in `@deepseek-ai/dsh-session-query` has a new required field `latestTurnEnd`, and preparation reads sources through the new `readSurfaces` method.

Affected: deployments that relied on the limit of three, code that imports `MAX_REFERENCES`, code or tests that read the `## Referenced sessions` text, and code that constructs `SessionSurfaceSnapshot` values or replaces `readSurface` for reference preparation.

## Migration

1. To keep a limit, set `maxReferences` on the `@deepseek-ai/dsh-session-reference` row. A configured value from `1` to `3` keeps its meaning, so remove the key to lift the limit; see the [session-reference configuration table under Use this package](../../../../packages/context/session-reference/README.md#use-this-package).
2. Replace imports of `MAX_REFERENCES` with your own configured value.
3. To read a completed session's earlier messages, use the full snapshot named in the `## Reference omissions` section.
4. Add `latestTurnEnd` to constructed `SessionSurfaceSnapshot` values: the newest turn's end reason, or `null`.
5. Reference four sessions in one message and confirm that the turn starts and the snapshot lists all four.
