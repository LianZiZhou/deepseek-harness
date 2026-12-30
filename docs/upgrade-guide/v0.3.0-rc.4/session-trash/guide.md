---
kind: upgrade-guide
description: "Sessions can be moved to a trash and purged after a retention period, the SQLite Session store upgrades to schema version 4, and the Session persistence seam gains trash methods."
---

# Deleted Sessions move to a trash and are purged after 30 days

English | [中文](guide.zh.md)

## Change

Before, no DSH surface deleted a stored Session; removing a Workspace kept its Sessions, and Session files stayed until removed by hand.

Now a user can delete Sessions. A deleted Session, with the subagent and side Sessions it started, moves to a trash: it leaves every list, search result, and Workspace, and stays restorable for `trashRetentionDays` (default `30`) of the `@deepseek-ai/dsh-workspace` plugin. After that period, or when the user purges it, its history is removed and cannot be recovered. Files the Session attached stay in attachment storage, because other Sessions may share them. Removing a Workspace keeps its Sessions unless the request sets `deleteSessions`.

Data retention:

- JSONL storage moves trashed Session directories to `<root>/.trash/`; purge removes them.
- The SQLite store upgrades to schema version 4 when a build with this change opens it. Earlier builds refuse a version 4 database, so downgrading needs a backup taken before the upgrade. Trashed Sessions stay in SQL views such as `session_heads` until purge.
- The retention sweep runs hourly (`trashSweepIntervalMs`) while the registry runs; `trashRetentionDays: 0` disables automatic purge.

`SessionPersistence` gains `trash`, `restore`, `listTrash`, and `purge`. Backends that do not override them reject with `SessionDeletionUnsupportedError`.

Affected: users who need deleted Sessions kept longer or shorter, operators who back up or inspect Session storage, and authors of `SessionPersistence` backends.

## Migration

1. To change the retention period, set `trashRetentionDays` on the `@deepseek-ai/dsh-workspace` row of `cordis.yml` or an overlay:

   ```yaml
   - name: '@deepseek-ai/dsh-workspace'
     config:
       trashRetentionDays: 90
   ```

2. Before the first start of this release on a SQLite store, back up `<root>/.segments/` with every DSH process stopped if you may return to an earlier build.
3. Include `<root>/.trash/` in backups of JSONL storage to keep trashed Sessions restorable.
4. In a custom `SessionPersistence` backend, implement the four trash methods with the contract in [`@deepseek-ai/dsh-session-persistence`](../../../../packages/session/session-persistence/README.md), or keep the default rejection.
5. Confirm in the Web interface: open a Workspace's All sessions page from its row menu, move a Session to the trash, then find it in the Trash view and restore it.
