# spill 存储

[English](spill.md) | 中文

spill 存储[能力 seam](../glossary.zh.md#capability-seam)持久保存调用方提供的文本，并返回面向模型的定位符与检索指引。其 Service Definition 是 [dsh-spill](../../packages/spill/spill)（`ctx.spillStore`），本地 Service Provider 是 [dsh-spill-local](../../packages/spill/spill-local)。消费方包括[工具结果策略](../../packages/spill/spill-policy)、[会话引用](../../packages/context/session-reference/README.zh.md)与[压缩](compaction.zh.md)，后者保存它从对话中移除的文本。spill 是可选能力，不属于[智能体循环主干](core.zh.md)；预览与 spill 决策由消费方负责，存储则原样保存所提供的文本。

源码：[`packages/spill/spill/src/types.ts`](../../packages/spill/spill/src/types.ts)

## 保存请求

`saveText` 是唯一的服务操作：原样持久保存 `content`，并返回不透明的定位符、后端提供的检索提示和精确字节数。请求携带保存时的存储命名空间（`owner`）、描述性的生产者来源信息（`source`，绝非访问控制）以及后端可用作命名提示而非路径的 `suggestedName`。工具来源标识实际工具调用；会话引用来源标识被捕获的源会话，而其归属是接收上下文的目标会话。裁剪结果来源标识结果被截短的工具调用，压缩记录来源标识保存了其所替换消息的那次压缩。

```ts type-equiv
/** One request to persist text to a spill artifact. */
interface SaveTextSpill {
  owner: SpillOwner
  source: SpillSource
  /**
   * A caller-suggested base name (e.g. `web_fetch.txt`). The backend sanitizes
   * it to a single safe path segment before use — it is a hint, never a path.
   */
  suggestedName: string
  /** The full text to persist (UTF-8). */
  content: string
}
```

```ts type-equiv
/**
 * Save-time storage namespace for a spilled artifact. The session id lets a
 * backend group storage under the producing session, but the returned
 * {@link SpillLocator} is the model-facing handle. Forked sessions inherit
 * locators already present in the seeded log; those artifacts are not copied or
 * re-owned, and spills produced after the fork use the child session id.
 */
interface SpillOwner {
  sessionId: SessionId
}
```

后端可以在保留期之后使旧定位符失效；spill seam 不定义清理策略。本地后端在会话被永久删除时删除该会话的文件。

```ts type-equiv
/**
 * Producer of a spilled artifact. Tool results and their pruned originals carry the
 * model-issued call id; session references identify the captured source session, and
 * compaction records the compaction that replaced the recorded messages. Descriptive
 * source description only, never access control.
 */
type SpillSource = {
  kind: 'tool'
  /** The tool whose result was spilled (e.g. `web_fetch`). */
  toolName: string
  /** The model-issued call id the result belongs to. */
  callId: ToolCallId
  /** A short human label for the artifact (e.g. `result`). */
  label: string
} | {
  kind: 'session-reference'
  /** Session whose projected conversation was captured. */
  sessionId: SessionId
  /** Host-provided label for the referenced session. */
  label: string
} | {
  kind: 'pruned-result'
  /** The model-issued call id whose result was cut. */
  callId: ToolCallId
} | {
  kind: 'compaction-record'
  /** Compaction whose replaced messages the artifact records. */
  compactionId: string
}
```

## 结果

```ts type-equiv
/** A saved spill artifact: its locator, byte length, and backend-specific retrieval guidance. */
interface SpillRef {
  locator: SpillLocator
  bytes: number
  retrievalHint: string
}
```

`SpillLocator` 是后端返回的[品牌化](core.zh.md#branded-ids)面向模型句柄。本地后端将它渲染为文件系统路径；远程或数据库后端可以渲染 URI、键或命令 token。消费方将它视为不透明值，并使用 `retrievalHint` 渲染，而不是假定 `read` 始终是正确的检索机制。

```ts type-equiv
/**
 * Opaque model-facing handle for one spilled artifact. A local backend may use a
 * filesystem path; a remote or database backend may use a URI or key. Consumers
 * render it with {@link SpillRef.retrievalHint}, but do not parse it.
 */
type SpillLocator = Branded<'SpillLocator'>
```

## 服务

`SpillStore`（`ctx.spillStore`，定义于 [`packages/spill/spill/src/index.ts`](../../packages/spill/spill/src/index.ts)）是只有一个方法的抽象服务：`saveText(input) → Promise<SpillRef>`。它持久保存完整的 `content`，并在实际存储失败（权限、ENOSPC、后端不可用）时拒绝。该 seam 只负责存储：不负责保留策略、工具结果替换或检索／搜索 API。

本地后端（[dsh-spill-local](../../packages/spill/spill-local)）写入 `<root>/session-<hash>/<random>-<safeName>`：根目录是已配置或延迟创建的私有（0700）目录，会话子目录采用 `sha256(sessionId)`，并通过排他且仅所有者可访问的写入（`open(path, 'wx', 0o600)`）防止预先植入的符号链接重定向写入。其 `locator` 是本地路径，`retrievalHint` 则告知模型在该路径上使用 `read` 或 `grep`。策略消费方（[dsh-spill-policy](../../packages/spill/spill-policy)）会把超过 `maxInlineTokens` 的图文结果替换为按原顺序保留的首尾内容和 spill 地址；该过程尽力而为：保存失败时保留原始内联结果，而不会把成功的调用变成 `isError`。

## 实验性 context-mode

可选的 [context-mode Bundle](../../packages/experimental/context-mode-bundle/README.zh.md) 不经过此 seam 处理大段工具输出。它的服务（[dsh-context-mode](../../packages/experimental/context-mode/README.zh.md)，`ctx.contextMode`）在 Worker 中运行已发布的 `context-mode` 包；其 `tools/post-execute` 监听器运行在工具结果策略之内，所以达到 `replaceTriggerBytes` 的 `bash`、`pwsh`、`read`、`grep` 或 `web_fetch` 结果会在 spill 看到之前被写入该包的本地索引，并替换为一个 `ctx_search` 指针。Remote 方法 `status`、`report` 和 `purge` 为该 Bundle 的插件页区块提供数据。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcontextmode--contextmodeservice"></a>

### `ctx.contextMode` — `ContextModeService`

Stores large tool results through context-mode and serves the Plugins page.

```ts cordis-catalog
/**
 * Report the engine version and what it stored per working directory.
 * @param signal - Client cancellation.
 * @returns the status the Plugins page shows.
 */
@Remote async status(signal: AbortSignal): Promise<ContextModeStatus>

/**
 * Produce context-mode's statistics or diagnostics for one working directory.
 * @param request - a directory the status lists and the report kind.
 * @param signal - Client cancellation.
 * @returns the report text as context-mode writes it.
 */
@Remote async report(request: ReportRequest, signal: AbortSignal): Promise<string>

/**
 * Delete everything stored for one working directory.
 * @param request - a directory the status lists.
 * @param signal - Client cancellation.
 * @returns context-mode's confirmation text.
 */
@Remote async purge(request: WorkspaceRequest, signal: AbortSignal): Promise<string>

/**
 * 列出共享目录中的数据库和每个项目的同步状态。
 * @param signal - 客户端取消信号。
 * @returns 设置页的同步概览。
 */
@Remote async syncOverview(signal: AbortSignal): Promise<SyncOverview>

/**
 * 立即同步一个目录。合并失败写入返回的状态。
 * @param request - 已开启同步的目录。
 * @param signal - 客户端取消信号；已开始的合并会继续完成。
 * @returns 同步后的状态。
 */
@Remote async syncNow(request: WorkspaceRequest, signal: AbortSignal): Promise<SyncDirectory>

/**
 * 读取等待选择的冲突。
 * @param request - 已开启同步的目录。
 * @param signal - 客户端取消信号。
 * @returns 两侧正文仍不相同的文档。
 */
@Remote async syncConflicts(request: WorkspaceRequest, signal: AbortSignal): Promise<readonly SyncConflict[]>

/**
 * 按选择处理冲突，再合并其余改动。
 * @param request - 目录和每个冲突保留的一侧。
 * @param signal - 客户端取消信号。
 * @returns 处理后的状态。
 */
@Remote async resolveConflicts(request: ResolveRequest, signal: AbortSignal): Promise<SyncDirectory>

/**
 * 永久删除一个共享数据库。仍有目录同步或其他程序正在使用时拒绝。
 * @param request - 概览中列出的数据库。
 * @param signal - 客户端取消信号。
 */
@Remote async deleteSharedDatabase(request: SharedDatabaseRequest, signal: AbortSignal): Promise<void>

/**
 * 判断打开目录时是否提示开启同步。
 * @param request - 会话的本地工作目录。
 * @param signal - 客户端取消信号。
 * @returns 此目录启用了 context-mode、未开启同步、共享目录中已有它的记录且提示未处理时，为显示和对应的数据库；否则不显示。
 */
@Remote async syncOffer(request: WorkspaceRequest, signal: AbortSignal): Promise<SyncOffer>

/**
 * 记录用户已处理提示，此目录不再显示。
 * @param request - 提示所属的目录。
 * @param signal - 客户端取消信号。
 */
@Remote async answerSyncOffer(request: WorkspaceRequest, signal: AbortSignal): Promise<void>
```

Source: [`packages/experimental/context-mode/src/index.ts`](../../packages/experimental/context-mode/src/index.ts)

<a id="ctxspillstore--spillstore-abstract-seam"></a>

### `ctx.spillStore` — `SpillStore` (abstract seam)

Abstract spill storage service. Subclass, implement saveText, and load the subclass as a plugin — it registers as `ctx.spillStore` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior).

Semantics every implementation must honor:

- saveText persists the FULL `content` verbatim and returns an opaque locator, exact byte length, and model-facing retrieval guidance.
- Storage is scoped by the request's SaveTextSpill.owner session; the backend chooses a private (not world-readable) location and a collision-free name derived from — never equal to — the caller's `suggestedName`.
- `saveText` REJECTS on a real storage failure (permissions, ENOSPC, backend unavailable); the caller decides how to degrade (the spill policy treats a rejection as best-effort and keeps the inline result).

```ts cordis-catalog
/**
 * Persist `input.content` to a session-scoped spill artifact.
 * @param input - the owner, caller-supplied source fields, suggested name, and full text to save.
 * @returns the saved artifact's {@link SpillRef}; rejects on a storage failure.
 */
abstract saveText(input: SaveTextSpill): Promise<SpillRef>
```

Source: [`packages/spill/spill/src/index.ts`](../../packages/spill/spill/src/index.ts)
<!-- END GENERATED cordis-surface -->
