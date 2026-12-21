---
kind: upgrade-guide
description: "Context mode separates working directories, upgrades its local statistics database and restricts code execution to approved project files."
---

# Rebuild context-mode indexes by project

English | [中文](guide.zh.md)

## Change

The previous index could span several linked Git worktrees. Each working directory now owns a separate index. The old files stay on disk. New searches do not read them, and project cleanup does not remove them. Previous automatic replacement totals remain visible when the old database identifies their directory. They do not count toward new daily trends.

`ctx_execute` and `ctx_batch` now require a read-only runtime. They do not write files, access the network or run background tasks. Unsupported platforms and languages fail without running the code outside isolation.

## Migration

1. Stop all Hosts using the same `storageDir` and back up that directory before upgrading. First use upgrades `dsh-context-mode.db` to SQLite `user_version` 2. Older Workers cannot use the upgraded database.
2. In **Plugins → Context mode**, check the default and project overrides. Reindex needed files with `ctx_index` in each project. Source files remain unchanged.
3. Check the project with `ctx_search`. For a different workspace, pass its id or root as `workspace`. Outside the current group, approve each request only for the intended target.
4. Use foreground analysis on a supported host. Use the normal shell workflow with its own permissions for operations that require writes.
