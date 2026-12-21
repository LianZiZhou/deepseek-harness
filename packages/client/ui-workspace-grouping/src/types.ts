/** Workspace grouping configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** One stored Workspace group; the browser brands the identities when it reads them. */
export interface WorkspaceGroupRecord {
  /** Opaque group identity the browser mints. */
  id: string
  /** Non-blank display title. */
  title: string
  /** 仅显式开启时允许组内工作区协作。 */
  collaboration: boolean
  /** Member Workspace ids. */
  workspaceIds: string[]
  /** Member Session ids of Sessions outside every Workspace, in the group's saved order. */
  sessionIds: string[]
}

/** Stored Workspace groups; the browser reads and writes them through the plugin's settings form. */
export interface WorkspaceGroupingConfig {
  /** Groups in display order; each member belongs to at most one group. */
  groups: Volatile<WorkspaceGroupRecord[]>
}
