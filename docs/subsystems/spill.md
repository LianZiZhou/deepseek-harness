# Spill Storage

English | [中文](spill.zh.md)

The spill storage [capability seam](../glossary.md#capability-seam) persists caller-provided text and returns a model-facing locator with retrieval guidance. Its Service Definition is [dsh-spill](../../packages/spill/spill) (`ctx.spillStore`), and its local Service Provider is [dsh-spill-local](../../packages/spill/spill-local). Consumers include the [tool-result policy](../../packages/spill/spill-policy), [session references](../../packages/context/session-reference/README.md), and [compaction](compaction.md), which saves the text it removes from the conversation. Spill is optional, not part of the [agent-loop spine](core.md); consumers own preview and spill decisions, while storage saves the supplied text verbatim.

Source: [`packages/spill/spill/src/types.ts`](../../packages/spill/spill/src/types.ts)

## The save request

`saveText` is the sole service operation: persist `content` verbatim, return an opaque locator, a backend-supplied retrieval hint, and the exact byte count. The request carries the save-time storage namespace (`owner`), descriptive producer details (`source`, never access control), and a `suggestedName` the backend may use as a naming hint, not a path. A tool source identifies the actual tool call; a session-reference source identifies the captured source session, while its owner is the target session receiving the context. A pruned-result source identifies the tool call whose result was cut, and a compaction-record source identifies the compaction whose replaced messages were saved.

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

A backend may expire old locators after a retention period; the spill seam does not define a cleanup policy. The local backend deletes a Session's files when the Session is purged.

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

## The result

```ts type-equiv
/** A saved spill artifact: its locator, byte length, and backend-specific retrieval guidance. */
interface SpillRef {
  locator: SpillLocator
  bytes: number
  retrievalHint: string
}
```

`SpillLocator` is a [branded](core.md#branded-ids) model-facing handle returned by the backend. The local backend renders it as a filesystem path; a remote or database backend can render a URI, key, or command token. Consumers treat it as opaque and render it with `retrievalHint` instead of assuming `read` is always the right retrieval mechanism.

```ts type-equiv
/**
 * Opaque model-facing handle for one spilled artifact. A local backend may use a
 * filesystem path; a remote or database backend may use a URI or key. Consumers
 * render it with {@link SpillRef.retrievalHint}, but do not parse it.
 */
type SpillLocator = Branded<'SpillLocator'>
```

## The service

`SpillStore` (`ctx.spillStore`, defined in [`packages/spill/spill/src/index.ts`](../../packages/spill/spill/src/index.ts)) is a one-method abstract service: `saveText(input) → Promise<SpillRef>`. It persists the FULL `content` and REJECTS on a real storage failure (permissions, ENOSPC, backend unavailable). The seam owns storage only: no retention policy, no tool-result replacement, no retrieval/search API.

The local backend ([dsh-spill-local](../../packages/spill/spill-local)) writes under `<root>/session-<hash>/<random>-<safeName>` — a configured or lazily-created private (0700) root, a `sha256(sessionId)` session subdir, and an exclusive owner-only (`open(path, 'wx', 0o600)`) write so a planted symlink cannot redirect it. Its `locator` is the local path and its `retrievalHint` tells the model to use `read` or `grep` on that path. The policy consumer ([dsh-spill-policy](../../packages/spill/spill-policy)) replaces an over-`maxInlineTokens` text/image result with ordered head/tail content and a spill address, best-effort: a save failure keeps the original inline result rather than turning a successful call into an `isError`.

## Experimental context-mode

The optional [context-mode bundle](../../packages/experimental/context-mode-bundle/README.md) handles large tool output without this seam. Its service ([dsh-context-mode](../../packages/experimental/context-mode/README.md), `ctx.contextMode`) runs the published `context-mode` package in a Worker; its `tools/post-execute` listener runs inside the tool-result policy, so a `bash`, `pwsh`, `read`, `grep` or `web_fetch` result at or above its `replaceTriggerBytes` is indexed in the package's local store and replaced by a `ctx_search` pointer before spill sees it. The Remote methods `status`, `report` and `purge` serve the bundle's Plugins-page section.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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
