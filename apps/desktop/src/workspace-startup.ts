/** What a launch needs to show the workspace window before the Host reports settings and account state. */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NativeTheme } from 'electron'

/** Present only while the last launch that chose a window chose the workspace rather than the welcome window. */
export interface WorkspaceStartup {
  /** Theme preference the Host reported at that launch. */
  readonly theme: NativeTheme['themeSource']
}

const file = (userData: string): string => join(userData, 'desktop', 'workspace-startup.json')

/**
 * Read whether this launch may show the workspace window with its loading page at once.
 * @param userData - Electron userData directory.
 * @returns The recorded startup, or undefined when the window must wait for the Host's account state.
 */
export function readWorkspaceStartup(userData: string): WorkspaceStartup | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file(userData), 'utf8'))
    const theme = typeof value === 'object' && value !== null && 'theme' in value ? value.theme : undefined
    if (theme === 'light' || theme === 'dark' || theme === 'system') return { theme }
    throw new Error('expected a theme preference')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('desktop startup: the workspace window waits for the Host because the last startup could not be read', error)
    }
    return undefined
  }
}

/**
 * Record which window the next launch may show first; a write failure only delays that window.
 * @param userData - Electron userData directory.
 * @param startup - Workspace startup to repeat, or undefined after the welcome window was chosen.
 */
export function writeWorkspaceStartup(userData: string, startup: WorkspaceStartup | undefined): void {
  try {
    if (startup === undefined) {
      rmSync(file(userData), { force: true })
      return
    }
    mkdirSync(join(userData, 'desktop'), { recursive: true, mode: 0o700 })
    writeFileSync(file(userData), `${JSON.stringify({ theme: startup.theme })}\n`, { mode: 0o600 })
  } catch (error) {
    console.warn('desktop startup: the first window of the next launch could not be recorded', error)
  }
}
