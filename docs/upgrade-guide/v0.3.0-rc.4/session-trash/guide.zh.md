---
kind: upgrade-guide
description: "Session 可以移入回收站并在保留期后清除，SQLite Session 存储升级到 schema 版本 4，Session 持久化 seam 新增回收站方法。"
---

# 已删除的 Session 移入回收站，30 天后清除

[English](guide.md) | 中文

## 变更

此前，DSH 没有任何界面会删除已存储的 Session；移除 Workspace 会保留其 Session，Session 文件会一直保留，直到手动删除。

现在用户可以删除 Session。被删除的 Session 会连同它启动的子代理与旁路 Session 一起移入回收站：它从所有列表、搜索结果与 Workspace 中消失，并在 `@deepseek-ai/dsh-workspace` 插件的 `trashRetentionDays`（默认 `30`）天内保持可恢复。保留期结束后，或用户清除它时，其历史会被删除且无法恢复。Session 附加的文件仍保留在附件存储中，因为其他 Session 可能共享它们。移除 Workspace 时默认保留其 Session，除非请求设置了 `deleteSessions`。

数据保留：

- JSONL 存储把回收站中的 Session 目录移到 `<root>/.trash/`；清除时删除它们。
- 包含此变更的构建打开 SQLite 存储时，会把它升级到 schema 版本 4。较早的构建会拒绝版本 4 的数据库，因此降级需要升级前做好的备份。回收站中的 Session 在清除前仍出现在 `session_heads` 等 SQL 视图中。
- 注册表运行期间，保留期清扫每小时运行一次（`trashSweepIntervalMs`）；`trashRetentionDays: 0` 关闭自动清除。

`SessionPersistence` 新增 `trash`、`restore`、`listTrash` 与 `purge`。未覆盖它们的后端以 `SessionDeletionUnsupportedError` 拒绝。

受影响的是需要更长或更短保留已删除 Session 的用户、备份或检查 Session 存储的操作者，以及 `SessionPersistence` 后端的作者。

## 迁移

1. 要更改保留期，在 `cordis.yml` 或 overlay 中 `@deepseek-ai/dsh-workspace` 行设置 `trashRetentionDays`：

   ```yaml
   - name: '@deepseek-ai/dsh-workspace'
     config:
       trashRetentionDays: 90
   ```

2. 若可能退回较早的构建，请在 SQLite 存储首次以此版本启动之前，停止所有 DSH 进程并备份 `<root>/.segments/`。
3. 在 JSONL 存储的备份中包含 `<root>/.trash/`，使回收站中的 Session 保持可恢复。
4. 在自定义 `SessionPersistence` 后端中，按 [`@deepseek-ai/dsh-session-persistence`](../../../../packages/session/session-persistence/README.zh.md) 中的约定实现四个回收站方法，或保留默认拒绝。
5. 在 Web 界面中确认：从 Workspace 行菜单打开其“所有会话”页面，把一个 Session 移到回收站，再在回收站视图中找到并恢复它。
