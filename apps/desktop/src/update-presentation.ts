/** Semantic content for the Web-localized optional Desktop status indicator. */
import type {
  DesktopUpdateActivity, DesktopUpdateFailureKind, DesktopUpdateItem, DesktopUpdatePreferences, DesktopUpdatePresentation,
  DesktopUpdateState,
} from './ipc.ts'
import type { DesktopMessages } from './locale.ts'

const NETWORK_FAILURE = /\b(?:ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ETIMEDOUT)\b/u

/**
 * Classify one updater failure for both native and Web-localized summaries.
 * @param state Update failure and its operation.
 * @returns Stable presentation kind without raw diagnostics.
 */
function desktopUpdateFailureKind(state: DesktopUpdateState): DesktopUpdateFailureKind {
  if (state.failedOperation === 'configuration') return 'configuration'
  if (state.failedOperation === 'install' && state.preparationFailure !== undefined) return state.preparationFailure
  if (state.failedOperation === 'download' && state.downloadFailure !== undefined) return `download-${state.downloadFailure}`
  const operation = state.failedOperation ?? 'install'
  return NETWORK_FAILURE.test(state.message ?? '') ? `${operation}-network` : operation
}

/**
 * Select user-facing error copy independently of raw updater diagnostics.
 * @param state Update failure and its operation.
 * @param messages Selected shell locale.
 * @returns Localized summary suitable for both a dialog and a tooltip.
 */
export function desktopUpdateErrorSummary(state: DesktopUpdateState, messages: DesktopMessages): string {
  const kind = desktopUpdateFailureKind(state)
  const summaries: Readonly<Record<DesktopUpdateFailureKind, string>> = {
    configuration: messages.updateConfigurationFailed,
    check: messages.updateCheckFailed,
    'check-network': messages.updateCheckNetworkFailed,
    download: messages.updateDownloadFailed,
    'download-space': messages.updateDownloadSpaceFailed,
    'download-permission': messages.updateDownloadPermissionFailed,
    'download-busy': messages.updateDownloadBusyFailed,
    'download-network': messages.updateDownloadNetworkFailed,
    install: messages.updateInstallFailed,
    'install-network': messages.updateInstallNetworkFailed,
    'stop-failed': messages.updateStopFailed,
    'tasks-unavailable': messages.updateTasksUnavailable,
    'fullscreen-timeout': messages.updateFullscreenTimeout,
  }
  return summaries[kind]
}

/** One update kind as the main process knows it. */
export interface DesktopUpdateSource {
  /** Version in use, which this update replaces. */
  readonly current: string
  readonly state: DesktopUpdateState
}

/** Main-process values that make up one presentation. */
export interface DesktopUpdateSources {
  /** Absent when this distribution offers no separate runtime update. */
  readonly runtime?: DesktopUpdateSource
  readonly core: DesktopUpdateSource
  /** Absent when this distribution does not update automatically. */
  readonly preferences?: DesktopUpdatePreferences
  /** Latest inspected activity, presented only while an update waits for the application to become idle. */
  readonly activity?: DesktopUpdateActivity
  readonly configurationError?: DesktopUpdatePresentation['configurationError']
}

function presentItem({ current, state }: DesktopUpdateSource): DesktopUpdateItem {
  return {
    current,
    phase: state.phase,
    ...(state.version === undefined ? {} : { version: state.version }),
    ...(state.percent === undefined ? {} : { percent: Math.floor(state.percent) }),
    ...(state.phase === 'error' ? { failure: desktopUpdateFailureKind(state) } : {}),
  }
}

/**
 * Build the status that every product document receives.
 * @param sources - Current versions, updater states, and settings of this process.
 * @returns Semantic status without localized copy, diagnostics, or installation controls.
 */
export function presentDesktopUpdates(sources: DesktopUpdateSources): DesktopUpdatePresentation {
  const { runtime, core, preferences, activity, configurationError } = sources
  const waiting = core.state.phase === 'waiting' || runtime?.state.phase === 'waiting'
  return {
    ...(runtime === undefined ? {} : { runtime: presentItem(runtime) }),
    core: presentItem(core),
    ...(preferences === undefined ? {} : { preferences }),
    ...(waiting && activity !== undefined ? { activity } : {}),
    ...(configurationError === undefined ? {} : { configurationError }),
  }
}
