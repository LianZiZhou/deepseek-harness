# Agent Note: Context-mode data is merged between stores, not shared

Status: implemented

English | [中文](2027-01-02-context-mode-store-sync.zh.md)

## Problem

Claude Code, Codex and other programs keep one context-mode database per Git repository in `~/.context-mode`. DSH keeps one per working directory and refuses a store that holds another worktree's records. Neither side can search what the other indexed.

## Decision

[`dsh-context-mode`](../../../../packages/experimental/context-mode/README.md) merges the records of a project's current worktree in both directions. It does so before an Agent receives its first message and when the user asks. The user turns this on for each project; it is off by default because it makes DSH prompts and commands readable by other programs.

A ledger in its own SQLite file records which rows both stores have held. A row later missing from one store was deleted there: DSH neither restores it nor deletes the other copy. Each document also has the last text both stores shared, so a change on one side replaces the other, while changes on both sides become a conflict. DSH keeps both texts until the user, or the model when the user delegated the choice, selects one.

DSH never changes the schema of a database that another program may use. If the schema versions differ, it copies nothing and reports the difference.

## Alternatives considered

**Use `~/.context-mode` as the DSH store.** One search could then return text from another worktree without the approval DSH requires, and a purge in DSH could remove another program's records. Another program could also upgrade the schema beyond the version DSH can open.

**Resolve every conflict by time.** The newer text is not always the wanted one, for example when two branches index the same path. The older text would be lost without notice.

**Propagate deletions.** A purge in one program would silently remove history from all others.

**Add the ledger to `dsh-context-mode.db`.** That requires a new schema version, which an older DSH cannot open.

## Consequences

Text exists twice on disk. Deleting something everywhere requires deleting it in both stores. A failed or slow sync never prevents a Session from starting, so its first searches can miss recent records from other programs.

Copying depends on upstream's private table layout. A context-mode update that changes its schema version stops the sync until `SYNC_SCHEMA_VERSION` and the copy statements are reviewed.
