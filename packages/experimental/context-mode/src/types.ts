/**
 * Values the context-mode Remote and its Worker exchange: workspace totals, reports, and the DSH tools whose results
 * context-mode may store.
 * @module @deepseek-ai/dsh-context-mode/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'contextMode/unavailable': { readonly reason: string }
    'contextMode/unknown-workspace': { readonly directory: string }
    /** The shared database cannot be deleted now. */
    'contextMode/shared-in-use': { readonly key: string; readonly reason: SharedDeleteBlock }
  }
}

/** One DSH tool whose result context-mode may store and replace with a search pointer. */
export type InterceptedTool = 'bash' | 'pwsh' | 'read' | 'grep' | 'web_fetch'

/** What the Host has stored for one working directory since its store was created. */
export interface WorkspaceTotals {
  /** Absolute working directory whose Sessions produced the results. */
  readonly directory: string
  /** Tool results replaced by a search pointer. */
  readonly replaced: number
  /** UTF-8 bytes of the replaced results. */
  readonly originalBytes: number
  /** UTF-8 bytes of the pointers the model received instead. */
  readonly pointerBytes: number
  /** 最近一次处理工具结果或调用上游工具的时间（Unix 毫秒）。 */
  readonly updatedAt: number
  /** 本次插件运行出现过失败时提供；不存储原始错误或工具参数。 */
  readonly health?: {
    /** 处理请求失败次数，预检和结果处理分开计数。 */
    readonly failures: number
    /** 最后一次失败的时间（Unix 毫秒）。 */
    readonly lastFailureAt: number
    readonly reason: 'index' | 'processing'
    /** 最近一条成功的工具统计时间（Unix 毫秒），可早于本次启动。 */
    readonly lastSuccessAt?: number
  }
  /** 已处理的宿主工具结果和显式工具调用数；缺少历史计数时省略。 */
  readonly calls?: number
  /** 按 UTC 自然日记录的增量。没有记录的日期不补零。 */
  readonly days?: readonly {
    readonly date: string
    readonly calls?: number
    readonly replaced: number
    readonly originalBytes: number
    readonly pointerBytes: number
  }[]
  /** 当前独立索引的来源数；无法验证索引时省略。 */
  readonly sources?: number
  /** 当前独立索引的分块数；无法验证索引时省略。 */
  readonly chunks?: number
  /** 无法确认存储归属或没有可清理的独立索引时为真。 */
  readonly purgeBlocked?: boolean
  /** 仅此项目的目录或索引读取失败时提供原因。 */
  readonly indexError?: string
  /** 累计值包含只读的旧版记录；查询和清理不访问旧版索引。 */
  readonly legacy?: boolean
}

/** The engine and every working directory it has stored results for. */
export interface ContextModeStatus {
  /** Version of the context-mode package the Worker runs. */
  readonly version: string
  /** Directory holding context-mode's stores. */
  readonly storageDir: string
  /** Per-directory totals, newest first. */
  readonly workspaces: readonly WorkspaceTotals[]
}

/** Which upstream report to produce for one working directory. */
export type ContextModeReportKind = 'stats' | 'doctor'

/** A report or purge request for one working directory the status lists. */
export interface WorkspaceRequest {
  /** A directory from {@link ContextModeStatus.workspaces}. */
  readonly directory: string
}

/** A report request for one working directory. */
export interface ReportRequest extends WorkspaceRequest {
  /** Report to produce. */
  readonly kind: ContextModeReportKind
}

/** How a document that differs in both stores is settled: the user chooses, or the model does in its next Session. */
export type SyncConflictPolicy = 'ask' | 'agent'

/** Why a shared database cannot be deleted: a project still synchronizes with it, or another program has it open. */
export type SharedDeleteBlock = 'syncing' | 'open'

/** Why the two stores of one project were not merged. Each reason leaves both stores unchanged. */
export type SyncFailure =
  /** The two stores have different schema versions; the sync never migrates another program's store. */
  | 'version'
  /** Another program held a write lock for the whole wait. */
  | 'busy'
  /** The store could not be opened or read. */
  | 'unreadable'

/** Synchronization state of one project directory. */
export interface SyncDirectory {
  /** Absolute working directory. */
  readonly directory: string
  /** Whether this directory synchronizes, after its own setting and the default are applied. */
  readonly enabled: boolean
  /** Whether a sync is running now. */
  readonly running: boolean
  /** Key of its database under the shared directory; absent until the project has one of its own. */
  readonly databaseKey?: string
  /** Last successful sync (Unix milliseconds). */
  readonly lastSyncAt?: number
  /** Sources and journal records the last successful sync copied from the shared database. */
  readonly received: number
  /** Sources and journal records the last successful sync copied to the shared database. */
  readonly sent: number
  /** Documents that wait for a choice. */
  readonly conflicts: number
  /** Present when the latest attempt failed; a later success removes it. */
  readonly failure?: { readonly reason: SyncFailure; readonly at: number; readonly message: string }
}

/** One database under the shared directory. A Git repository has one database for all of its worktrees. */
export interface SharedDatabase {
  /** Directory name under `projects`. */
  readonly key: string
  /** Size on disk in bytes, with its write-ahead log. */
  readonly bytes: number
  /** Last change of the database files (Unix milliseconds). */
  readonly updatedAt: number
  /** Present when the database can be read. */
  readonly contents?: {
    readonly schemaVersion: number
    readonly sources: number
    /** Journal records: prompts, edits, commands and errors. */
    readonly events: number
    /** Programs that wrote to it, as context-mode names them, such as `claude-code` or `codex`. */
    readonly agents: readonly string[]
    /** Worktrees with stored records, the most recently used first. */
    readonly worktrees: readonly { readonly path: string; readonly exists: boolean; readonly sources: number; readonly events: number }[]
  }
  /** Why `contents` is missing. */
  readonly error?: string
  /** Present while the database cannot be deleted. */
  readonly deleteBlocked?: SharedDeleteBlock
}

/** Everything the shared-database list shows. */
export interface SyncOverview {
  /** The directory other programs store in, normally `~/.context-mode`. */
  readonly sharedDir: string
  /** Whether that directory exists on this machine. */
  readonly detected: boolean
  /** Schema version the bundled engine writes. */
  readonly schemaVersion: number
  /** Most recently changed first. */
  readonly databases: readonly SharedDatabase[]
  /** Every directory context-mode knows, including those without a shared database. */
  readonly directories: readonly SyncDirectory[]
}

/** One side of a conflict. */
export interface SyncConflictSide {
  /** UTF-8 bytes of the whole text. */
  readonly bytes: number
  /** When this text was indexed (Unix milliseconds). */
  readonly createdAt: number
  /** Program that indexed it. */
  readonly agent: string
  /** The text, cut at 64 KiB. */
  readonly text: string
  /** Whether `text` is shorter than the whole text. */
  readonly truncated: boolean
}

/** A file or web page whose stored text changed on both sides since the last sync. Both texts stay until it is settled. */
export interface SyncConflict {
  /** Stable while neither text changes. */
  readonly id: string
  readonly kind: 'path' | 'url'
  /** The file path or the URL. */
  readonly label: string
  readonly detectedAt: number
  /** The text in DSH's store. */
  readonly dsh: SyncConflictSide
  /** The text in the shared database. */
  readonly shared: SyncConflictSide
}

/** The text to keep for one conflict; the other store receives it in place of its own. */
export interface SyncResolution {
  /** An id from {@link SyncConflict.id}; an id that no longer matches is skipped. */
  readonly id: string
  readonly keep: 'dsh' | 'shared'
}

/** Choices for conflicts of one directory. */
export interface ResolveRequest extends WorkspaceRequest {
  readonly resolutions: readonly SyncResolution[]
}

/** A request naming one shared database. */
export interface SharedDatabaseRequest {
  /** {@link SharedDatabase.key}. */
  readonly key: string
}

/** Whether to offer synchronization when a directory is opened. */
export type SyncOffer = {
  /** True while context-mode is on here, synchronization is off, and the offer was not answered. */
  readonly show: true
  /** {@link SharedDatabase.key} of the database that holds records of this directory's worktree. */
  readonly databaseKey: string
} | {
  readonly show: false
}
