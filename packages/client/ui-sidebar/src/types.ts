/** Sidebar configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Stored arrangement of the global panel entries; the browser receives it through its synced Config. */
export interface SidebarConfig {
  /** Panel ids in the user's order; an empty list keeps the registration order. */
  panelOrder: Volatile<string[]>
  /** Ids of panels whose sidebar row is hidden. */
  hiddenPanels: Volatile<string[]>
  /** Whether the More entry shows after the panel rows. */
  showMore: Volatile<boolean>
}
