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
