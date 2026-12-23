/** Desktop update channel identifier shared across local settings, coordinator, and IPC. */
import type { DesktopStoredUpdates } from './settings-file.ts'

/** Update channel identifier (`stable`, `develop` or `nightly`). */
export type DesktopUpdateChannel = DesktopStoredUpdates['channel']
