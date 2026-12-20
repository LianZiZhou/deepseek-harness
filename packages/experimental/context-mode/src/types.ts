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
  /** Epoch milliseconds of the latest replacement. */
  readonly updatedAt: number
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
