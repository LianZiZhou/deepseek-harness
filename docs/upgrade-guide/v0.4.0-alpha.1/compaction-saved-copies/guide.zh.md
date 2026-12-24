---
kind: upgrade-guide
description: "压缩会保存它替换掉的消息，基础组合把保存的文本放在 DSH home 中且不设天数限制；`ToolResultPruner.pruneSession` 返回 promise；修剪器的 `wireCut` 设置不再起作用。"
---

# 压缩会保存它移除的内容

[English](guide.md) | 中文

## 变更

压缩现在把它替换掉的消息写入一个纯文本文件，检查点写明这个文件。中段被截去的较旧工具结果也会写明保存其完整文本的文件。更早的版本两者都不保存。

随附的基础组合把这些文件，以及它原本就会保存的超大工具结果，放在 `<DSH_HOME>/spill` 中，只在所属会话被永久删除时删除。此前，保存的文本位于操作系统临时目录下的私有目录，超过 30 天后在某次启动时删除。所有使用随附 profile 的人都受影响：对话文本在磁盘上保留得更久（只有当前用户可读），目录大小随压缩次数增长。单独使用 `@deepseek-ai/dsh-spill-local` 包时，默认值不变。

`@deepseek-ai/dsh-compaction-basic` 的 `includeFailedToolCalls` 现在默认为 `true`，因此检查点中的近期对话包含失败的工具调用。检查点还会重复用户较早的消息，最多 `userMessageTokens`。

`@deepseek-ai/dsh-compaction-tool-result-pruner` 的 `pruneSession(session)` 返回 promise，保持最新的 12 个结果和所有未读结果完整，并保存它截去的文本。`wireCut` 设置仍可加载，但没有作用：请求不会在空闲一段时间后省略较旧的工具结果，设为 `true` 会记录一条警告。

## 迁移

1. 如需恢复按天数删除保存的文本，在你的 `cordis.yml` 或 patch 中加入以下设置。此后检查点可能指向已不存在的文件：

   ```yaml
   - id: spill-local
     config:
       root: !!js dshHomePath('spill')
       cleanupPeriodDays: 30
   ```

2. 如需不写对话副本，在 `@deepseek-ai/dsh-compaction-basic` 上设置 `saveRecord: false`。只要加载了溢出存储后端，被截去的工具结果就会保存。
3. 如需在近期对话中略去失败的工具调用，在同一插件上设置 `includeFailedToolCalls: false`。如需不重复较早的用户消息，设置 `userMessageTokens: 0`。
4. 从修剪器的配置中删除 `wireCut`。
5. 在插件中，把 `ctx.toolResultPruner.pruneSession(session)` 改为 `await ctx.toolResultPruner.pruneSession(session)`。如需像以前一样截短最新的和未读的结果，传入 `{ includeRecent: true }`。
6. 在一个会话中运行 `/compact`。检查点包含 `<user-messages>` 和 `<DSH_HOME>/spill` 下某个文件的路径，日志中没有关于 `wireCut` 的警告。
