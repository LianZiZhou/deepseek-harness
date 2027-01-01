/** Electron shell: desktop project ownership, custom protocol, windows, and lifecycle. */

import { installFileActions } from './file-actions.ts'
import { configurationFailure, channelSaveFailure, configurationMessage } from './update-configuration.ts'
import type { DesktopChannelState, DesktopChannelChangeResult, DesktopUpdateChannel } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import {
  DEFAULT_DESKTOP_UPDATE_PREFERENCES, DesktopUpdateSettings, type DesktopUpdateConfigVersion, type DesktopUpdatePreferencesResult,
} from './update-settings.ts'
import { isDesktopUpdateChannel, isDesktopUpdateKind, parseDesktopUpdatePreferences } from './settings-file.ts'
import type { ProductEventMap, ProductEvent } from '@deepseek-ai/dsh-client-product-analytics/types'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
import { access, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { adoptMovedAppImage, installLinuxAppImageEntry } from './linux-appimage-entry.ts'
import { fileURLToPath } from 'node:url'
import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron'
import { resolveDesktopPaths } from './paths.ts'
import { DesktopProjectManager } from './project-manager.ts'
import { createDesktopSharedTextures } from './shared-texture/main.ts'
import { createRendererProfileChannel, profileRenderer } from './renderer-profile.ts'
import type { DesktopHostActivity } from '@deepseek-ai/dsh-desktop-host/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { DesktopHostKeepers } from './host-keepers.ts'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError, probeDesktopHost } from './host-process.ts'
import { compatibleDesktopHandoff, desktopHandoffFormats, type DesktopHandoffFormats } from './host-handoff.ts'
import { collectExitedKeeperRuntimes, materializeKeeperRuntime, type KeeperRuntime } from './keeper-runtime.ts'
import { DesktopPlatformView, PLATFORM_IPC, platformBounds } from './platform-view.ts'
import { installDesktopFileDrag } from './file-drag.ts'
import { installDesktopDirectoryPicker } from './directory-picker.ts'
import { installationDirectoryEnvironment } from './installation-directory.ts'
import { otherInstallationUsers, type InstallationQueryRuntime } from './installer-busy.ts'
import { installMicrophonePermissions } from './microphone-permissions.ts'
import { DesktopBackendController } from './backend-controller.ts'
import {
  DESKTOP_IPC, SCHEME, assertDesktopSender,
  type DesktopUpdateActivity, type DesktopUpdateKind, type DesktopUpdatePreferences, type DesktopUpdatePresentation,
  type DesktopUpdateState,
} from './ipc.ts'
import { readDeviceInfo } from './device-info.ts'
import {
  desktopRestartConfirmation, desktopUpdateReadyConfirmation, desktopUpdateWarning, formatDesktopMessage, resolveDesktopLocale,
  resolveDesktopStartupLocale,
} from './locale.ts'
import type { DesktopMessages } from './locale.ts'
import { claimDesktopSingleInstance } from './single-instance.ts'
import { DesktopUpdateCoordinator, type DesktopRestartRequest } from './update-coordinator.ts'
import { DesktopUpdateIdle, desktopActiveWork, hasDesktopActivity, interruptedActivity, resolveDesktopHoldConfig } from './update-idle.ts'
import { DesktopRuntimeUpdates, deliversDesktopRuntime, parseDesktopRuntimeOffer, type DesktopActiveRuntime } from './runtime-update.ts'
import { prepareDesktopUpdateWindow } from './update-window.ts'
import { DesktopCommandManager } from './command-management.ts'
import { serveWebDocument, forwardWebRequest, removeLegacyHostCookies } from './web-document.ts'
import { CREDENTIALS_RESET_ARGUMENT, DesktopFatalRecovery, relaunchArguments } from './fatal-recovery.ts'
import { pruneCrashReports, RendererConsoleTail, writeCrashReport, type CrashReportSource } from './crash-report.ts'
import { OperationJournal } from './operation-journal.ts'
import { runOperationReportJob, type OperationReportJobResult } from './operation-report-job.ts'
import { openWelcomeWindow } from './welcome-window.ts'
import { appPopupResponse, confineAppPopup } from './app-popup.ts'
import { WELCOME_IPC, needsWelcome, type WelcomeNotice } from './welcome-api.ts'
import { connectDesktopWelcome, type DesktopWelcomeBackend } from './welcome-backend.ts'
import { DesktopUpdateJournal } from './update-journal.ts'
import { DesktopUpdatePreparationError } from './update-error.ts'
import { DesktopUpdateSchedule, resolveDesktopUpdateScheduleConfig } from './update-schedule.ts'
import { desktopUpdateErrorSummary, presentDesktopUpdates } from './update-presentation.ts'
import { desktopErrorState } from './startup-error.ts'
import { resetCredentialsDocument } from '@deepseek-ai/dsh-credentials-local/document-recovery'
import { readDesktopLoginShellEnvironment, resolveDesktopLoginShellConfig } from './login-shell-environment.ts'
import { DesktopMandatoryUpdatePolicy, resolveDesktopPolicyConfig, type DesktopPolicyState } from './mandatory-update-policy.ts'
import { desktopClientMetadata, desktopClientVersion } from './client-metadata.ts'
import { DesktopMandatoryUpdateWindow } from './mandatory-update-window.ts'
import { DesktopPolicyTestAuth } from './policy-test-auth.ts'
import { readDesktopSettings } from './settings.ts'
import { readDesktopLocaleCache, writeDesktopLocaleCache } from './locale-cache.ts'
import { DesktopStartupBundles } from './startup-bundles.ts'
import { readWorkspaceStartup, writeWorkspaceStartup } from './workspace-startup.ts'
import { DesktopUpdateDialog, type UpdateDialogOptions } from './update-dialog.ts'
import { readDesktopRuntime } from './runtime-tree.ts'
import { DesktopBrowserGuests } from './browser-guests.ts'
import { installDesktopShortcuts } from './keyboard.ts'
import { DesktopUpdateOverlays } from './update-overlay.ts'
import { DesktopQuitConfirmation } from './quit-confirmation.ts'
import { hasLinuxTrayHost, hasLinuxTrayItem } from './linux-tray.ts'
import { DesktopTray } from './tray.ts'
import { DesktopBackgroundNotice } from './background-notice.ts'

let appImageWork = Promise.resolve()
let canMoveImage = (): boolean => true

function appImageDataHome(): string {
  const data = process.env.XDG_DATA_HOME
  return data && isAbsolute(data) ? data : join(app.getPath('home'), '.local', 'share')
}

/** Delay before storing changed plugin scripts, so the copy does not compete with the page's first requests. */
const STARTUP_BUNDLES_SAVE_DELAY_MS = 3_000
let focusPrimaryWindow = (_secondLaunch?: boolean): void => {}
let stopForRecovery = async (): Promise<void> => { await stopOperationReports() }
let shuttingDown = false
/**
 * Set by quit entries that must not ask: crash recovery exit and restart, and the
 * development restart command. The installer handoff has its own before-quit branch.
 */
let skipQuitConfirmation = false
let windowsLanguage: string | undefined = readDesktopLocaleCache(app.getPath('userData'))
/**
 * Whether the backend has reached ready: false until the first ready, back to
 * false when a restart returns it to starting, frozen during shutdown so a
 * failure while tearing down a ready backend still reads as `running`.
 */
let backendReady = false
/** Error-level console output of the primary window, attached to crash reports. */
const rendererConsole = new RendererConsoleTail()

// Platform-conventional logs directory (macOS ~/Library/Logs/<name>, otherwise under userData);
// set before ready so the first fatal report already resolves under it.
app.setAppLogsPath()

if (process.platform === 'linux' && app.isPackaged) {
  app.on('browser-window-created', (_event, window) => {
    window.setIcon(join(process.resourcesPath, 'icon.png'))
  })
}

function currentDesktopLocale(): ReturnType<typeof resolveDesktopLocale> {
  return resolveDesktopLocale(windowsLanguage ?? app.getLocale())
}
/** Quit without the task confirmation; the caller has already decided the application must stop. */
function quitWithoutConfirmation(): void {
  skipQuitConfirmation = true
  app.quit()
}
const recovery = new DesktopFatalRecovery({
  messages: () => currentDesktopLocale().messages,
  show: options => dialog.showMessageBox(options),
  stop: () => { shuttingDown = true; return stopForRecovery() },
  disablePlugins: async () => {
    const manager = new DesktopProjectManager(resolveDesktopPaths(), runtimeResources())
    const backupPath = await manager.disableAllPlugins()
    console.info('Desktop profile recovery completed:', { profilePatchBackup: backupPath ?? null, homePatch: 'unchanged' })
  },
  exit: () => { quitWithoutConfirmation() },
  restart: (notice) => {
    app.relaunch({ args: relaunchArguments(process.argv, notice) })
    quitWithoutConfirmation()
  },
  writeReport: (error, source) => persistCrashReport(error, source),
  revealReport: async (path) => { await access(path); shell.showItemInFolder(path) },
  revealCredentialsDocument: async (path) => { await access(path); shell.showItemInFolder(path) },
  resetCredentials: async (path) => {
    const backup = await resetCredentialsDocument(path)
    console.info('Desktop credentials recovery completed:', { credentialsBackup: backup ?? null })
    return backup
  },
})

let operationJournal: OperationJournal | undefined
let operationReportJob: Promise<OperationReportJobResult> | undefined
let operationReportAbort: AbortController | undefined
let operationReportsStopping = false
let operationReportStop: Promise<void> | undefined

/** Bound application shutdown waiting without claiming that an unresponsive Worker has exited. */
function stopOperationReports(): Promise<void> {
  operationReportStop ??= waitForOperationReports()
  return operationReportStop
}

async function waitForOperationReports(): Promise<void> {
  operationReportsStopping = true
  operationReportAbort?.abort()
  const job = operationReportJob
  if (job === undefined) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const exited = await Promise.race([job.then(() => true), new Promise<false>((resolve) => {
      timer = setTimeout(() => { resolve(false) }, 500)
    })])
    if (!exited) console.error('dsh desktop: operation report Worker has not exited; continuing shutdown')
  } finally { clearTimeout(timer) }
}

function persistCrashReport(error: unknown, source: CrashReportSource): Promise<string | undefined> {
  const directory = app.getPath('logs')
  const report = writeCrashReport(directory, {
    operationHistoryPlanned: !shuttingDown && !operationReportsStopping,
    source,
    phase: backendReady ? 'running' : 'startup',
    error,
    ...(error instanceof DesktopHostFatalError && error.diagnostic !== undefined ? { hostDiagnostic: error.diagnostic } : {}),
    rendererConsole: rendererConsole.snapshot(),
    app: {
      name: app.name, version: app.getVersion(), platform: process.platform, arch: process.arch,
      electron: process.versions.electron, node: process.versions.node, locale: currentDesktopLocale().id,
    },
    time: new Date(),
  })
  void report.then((path) => {
    if (path !== undefined && operationReportJob === undefined && !shuttingDown && !operationReportsStopping) {
      operationReportAbort = new AbortController()
      operationReportJob = runOperationReportJob({ reportPath: path, directory: join(app.getPath('userData'), 'plugin-operations'),
        limits: { bytes: 64 * 1024, recordBytes: 4096, records: 100, outputBytes: 64 * 1024 },
        journal: operationJournal?.status() ?? null,
      }, { timeoutMs: 500, cancellationGraceMs: 100 }, operationReportAbort.signal)
      void operationReportJob.finally(() => { operationReportJob = undefined; operationReportAbort = undefined })
    }
  }).catch((_error: unknown) => { /* Basic persistence failure is owned by fatal recovery. */ })
  return report
}

function reportFatal(error: unknown, source: CrashReportSource): void {
  console.error(error)
  if (shuttingDown) {
    // No dialog during shutdown, but the report still records what failed on the way out.
    void persistCrashReport(error, source)
    return
  }
  void recovery.report(error, source).catch(async (failure: unknown) => {
    console.error(failure)
    shuttingDown = true
    await stopOperationReports()
    app.exit(1)
  })
}

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
    codeCache: true,
  },
}])

interface RuntimeResources {
  readonly frameReceiverPath: string
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly dsh: string
}

function runtimeResources(): RuntimeResources {
  const development = !app.isPackaged
  const node = process.execPath
  const nodeBin = development ? join(app.getAppPath(), 'scripts', 'node-bin') : join(process.resourcesPath, 'runtime', 'bin')
  const pnpm = (development ? process.env.DSH_DESKTOP_PNPM_ENTRY : undefined)
    ?? (development ? join(app.getAppPath(), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
      : join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'))
  const dsh = (development ? process.env.DSH_DESKTOP_DSH_DIR : undefined)
    ?? (development ? join(app.getAppPath(), '.desktop-build', 'development', 'project') : join(app.getAppPath(), 'dsh'))
  const nativeRoot = development ? app.getAppPath() : join(process.resourcesPath, 'app.asar.unpacked')
  const frameReceiverPath = join(nativeRoot, 'lib', 'native', `${process.platform}-${process.arch}`, 'frame-forwarding.node')
  return { node, nodeBin, pnpm, dsh, frameReceiverPath }
}

function developmentPrimaryRuntime(): string {
  const directory = process.env.DSH_DESKTOP_PRIMARY_RUNTIME_DIR
  if (directory === undefined || directory === '') {
    throw new Error('dsh desktop: DSH_DESKTOP_PRIMARY_RUNTIME_DIR is required for an unpackaged launch')
  }
  return directory
}

function developmentHostInspectPort(enabled: boolean): number | undefined {
  const configured = process.env.DSH_DESKTOP_HOST_INSPECT_PORT
  if (!enabled || configured === undefined || configured === '') return undefined
  const port = Number(configured)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('dsh desktop: DSH_DESKTOP_HOST_INSPECT_PORT must be an integer from 1 through 65535')
  }
  return port
}

/**
 * Opaque chrome fallback matching the built-in sidebar palette (the resolved
 * `--dsw-static-neutral-bluish-900` / `-50` tokens). An approximation for
 * custom themes: Windows captions use the renderer's measured palette over
 * windowsAppearance IPC. The Windows workspace base stays opaque and follows
 * the effective light/dark theme; macOS uses it only while minimized or hidden.
 * @returns the sidebar fill hex for the effective application color scheme.
 */
function chromeFallbackFill(): string {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1c' : '#f9fafb'
}

/**
 * Add the effective Desktop palette to a Platform authorization URL so the
 * login page opens in the application's theme. `system` resolves through
 * `nativeTheme.shouldUseDarkColors`, which follows the theme source the
 * application preload publishes.
 * @param authorizeUrl - validated Platform authorization URL.
 * @returns the authorization URL carrying `theme=light` or `theme=dark`.
 */
function platformLoginUrl(authorizeUrl: string): string {
  const url = new URL(authorizeUrl)
  url.searchParams.set('theme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  return url.href
}

function createWindow(preload: string, show = false, primary = false): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 520,
    minHeight: 600,
    show,
    ...(process.platform === 'linux' && primary ? { frame: false, autoHideMenuBar: true } : {}),
    ...(process.platform === 'win32' && primary ? {
      backgroundColor: chromeFallbackFill(),
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { height: WINDOWS_TITLEBAR_HEIGHT, color: chromeFallbackFill(),
        symbolColor: nativeTheme.shouldUseDarkColors ? '#f9fafb' : '#0f1115' },
    } : {}),
    // hiddenInset places traffic lights inside the sidebar; sidebar vibrancy
    // needs a transparent window background to show through the page.
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 16, y: 18 },
      vibrancy: 'sidebar' as const,
      // 'active' keeps the vibrancy material stable when the window blurs;
      // 'followWindow' washes the sidebar out behind an unfocused window.
      visualEffectState: 'active' as const,
      backgroundColor: '#00000000',
      // A click on an inactive window also reaches the page, so one click
      // both activates the window and performs the clicked action.
      acceptFirstMouse: true,
    } : {}),
    webPreferences: {
      preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: primary,
      devTools: true,
    },
  })
  window.webContents.setWindowOpenHandler((details) => {
    const popup = appPopupResponse(details)
    if (popup !== undefined) return popup
    if (['http:', 'https:'].includes(new URL(details.url).protocol)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  window.webContents.on('did-create-window', confineAppPopup)
  // Electron shows no dialog for `beforeunload`: a page that asks to confirm would silently keep the app from quitting.
  window.webContents.on('will-prevent-unload', (event) => { event.preventDefault() })
  if (process.platform === 'darwin' || process.platform === 'win32' || primary) {
    // Fullscreen hides native window controls; overlays drop their caption clearance.
    const sendFullscreen = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
    }
    window.on('enter-full-screen', sendFullscreen)
    window.on('leave-full-screen', sendFullscreen)
    // Reloads and navigations re-register the preload listener; resend the
    // current state so a fullscreen reload does not fall back to windowed CSS.
    window.webContents.on('did-finish-load', sendFullscreen)
  }
  if (process.platform === 'linux' && primary) {
    const sendMaximized = (): void => {
      if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.linuxMaximized, window.isMaximized())
    }
    window.on('maximize', sendMaximized)
    window.on('unmaximize', sendMaximized)
    window.webContents.on('did-finish-load', sendMaximized)
  }
  if (process.platform === 'win32' && primary) {
    const updateBackground = (): void => {
      if (!window.isDestroyed()) window.setBackgroundColor(chromeFallbackFill())
    }
    nativeTheme.on('updated', updateBackground)
    window.once('closed', () => { nativeTheme.removeListener('updated', updateBackground) })
  }
  if (process.platform === 'darwin') {
    // Deminiaturize reattaches the NSVisualEffectView material late
    // (electron/electron#25368), so a transparent window shows the desktop
    // through the sidebar until then. Paint an opaque base while minimized or
    // hidden so the deminiaturize animation and the reattachment gap show a
    // solid fill; restoring flips back, and the null -> 'sidebar' transition
    // forces the material to reattach.
    const applyBackdrop = (): void => {
      if (window.isDestroyed()) return
      if (window.isMinimized() || !window.isVisible()) {
        window.setVibrancy(null)
        window.setBackgroundColor(chromeFallbackFill())
      } else {
        window.setVibrancy('sidebar')
        window.setBackgroundColor('#00000000')
      }
    }
    window.on('minimize', applyBackdrop)
    window.on('hide', applyBackdrop)
    window.on('restore', applyBackdrop)
    window.on('show', applyBackdrop)
  }
  window.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const items: MenuItemConstructorOptions[] = []
    if (isEditable) {
      items.push(
        { role: 'undo', enabled: editFlags.canUndo },
        { role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: editFlags.canCut },
        { role: 'copy', enabled: editFlags.canCopy },
        { role: 'paste', enabled: editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: editFlags.canSelectAll },
      )
    } else if (selectionText.length > 0) {
      items.push({ role: 'copy', enabled: editFlags.canCopy })
    }
    // Empty accelerators suppress Electron's default shortcut labels for native roles.
    if (items.length > 0) {
      const messages = currentDesktopLocale().messages
      Menu.buildFromTemplate(items.map(item => ({
        ...item,
        ...(process.platform === 'win32' && item.role !== undefined && item.role in messages
          ? { label: messages[item.role as keyof typeof messages] } : {}),
        accelerator: '',
      }))).popup({ window })
    }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const destination = new URL(url)
    const current = new URL(window.webContents.getURL())
    if (destination.protocol !== `${SCHEME}:`
      && !(destination.protocol === 'http:' && destination.origin === current.origin)) {
      event.preventDefault()
      if (['http:', 'https:'].includes(destination.protocol)) void shell.openExternal(url)
    }
  })
  return window
}

async function main(): Promise<void> {
  const manifest: unknown = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'))
  const forkUpdates = typeof manifest === 'object' && manifest !== null
    && 'dshDesktopAutoUpdateEnv' in manifest && manifest.dshDesktopAutoUpdateEnv === 'fork'
  const availableChannels: readonly DesktopUpdateChannel[] | undefined = forkUpdates ? ['stable', 'nightly'] : undefined
  const defaultChannel: DesktopUpdateChannel = forkUpdates
    ? ('dshDesktopUpdateChannel' in manifest && manifest.dshDesktopUpdateChannel === 'nightly' ? 'nightly' : 'stable')
    : (typeof manifest === 'object' && manifest !== null
      && 'dshDesktopUpdateChannel' in manifest && manifest.dshDesktopUpdateChannel === 'develop' ? 'develop' : 'stable')
  const desktopSettings = await readDesktopSettings(app.getPath('userData'), defaultChannel)
  void pruneCrashReports(app.getPath('logs'))
  const journalDirectory = process.env.DSH_DESKTOP_UPDATE_JOURNAL_DIR
  const updateJournal = journalDirectory === undefined ? undefined : new DesktopUpdateJournal(journalDirectory, app.getVersion())
  const resources: { -readonly [Key in keyof RuntimeResources]: RuntimeResources[Key] } = { ...runtimeResources() }
  const paths = resolveDesktopPaths()
  const development = !app.isPackaged
  // A runtime update replaces only resources.dsh; it applies until another shell version is installed.
  const runtimeUpdates = development ? undefined : new DesktopRuntimeUpdates(join(app.getPath('userData'), 'runtime-updates'),
    app.getVersion(), (url, init) => net.fetch(url, init))
  const activeRuntime = await runtimeUpdates?.resolveActive().catch((error: unknown) => {
    console.error('desktop runtime update: using the packaged runtime', error)
    return undefined
  })
  if (activeRuntime !== undefined) resources.dsh = activeRuntime.root
  let installedVersion = activeRuntime?.version ?? app.getVersion()
  const stagedRuntimes = new Map<string, DesktopActiveRuntime & { formats: DesktopHandoffFormats | undefined }>()
  let expectedFormats: DesktopHandoffFormats | undefined
  let activating: { version: string; commit: () => Promise<void> } | undefined
  let cachedBundledDshVersion: string | undefined
  const primaryRuntime = development
    ? developmentPrimaryRuntime()
    : join(process.resourcesPath, 'runtime', 'primary-runtime')
  const activeProject = paths.profile
  const manager = new DesktopProjectManager(paths, resources)
  // Dock and Finder launches inherit only launchd's environment; every Host shares one login-shell read.
  const loginShellRead = new AbortController()
  // The probe runs in its own process group, which outlives Desktop unless the read is aborted.
  app.on('will-quit', () => { loginShellRead.abort() })
  const loginShell = readDesktopLoginShellEnvironment(process.env, resolveDesktopLoginShellConfig(process.env), {
    signal: loginShellRead.signal,
  }).then((result) => {
    for (const failure of result.failures) console.warn(`desktop login shell: ${failure.shell} failed (${failure.reason})`)
    return result.environment
  })
  let hostEnvironment: NodeJS.ProcessEnv = process.env
  let pendingRuntime: KeeperRuntime | undefined
  let quitting = false
  /** Whether the user opened the application again while it was quitting; the finished quit then starts a new process. */
  let openAgainAfterQuit = false
  let startup: Promise<void> | undefined
  /** Host readiness within {@link startup}; the page may boot before the first window is chosen. */
  let hostReady: Promise<void> | undefined
  let workspaceRecovery: Promise<unknown> | undefined
  let mainWindow: BrowserWindow | undefined
  let welcomeWindow: BrowserWindow | undefined
  const installFileDrag = (): (() => Promise<void>) => installDesktopFileDrag(
    event => assertProductSender(event),
    (address, signal) => {
      const host = backend.host
      if (host === undefined) return Promise.reject(new Error('File drag Host unavailable'))
      return host.resolveDragResource(address, signal)
    },
  )
  const fileDragCleanups = new Set([installFileDrag()])
  let fileDragStopped = false
  const disposeFileDrag = async (): Promise<void> => {
    fileDragStopped = true
    const results = await Promise.allSettled([...fileDragCleanups].map(async (release) => {
      await release()
      fileDragCleanups.delete(release)
    }))
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  let enteredWorkspace = false
  let workspaceStartup = readWorkspaceStartup(app.getPath('userData'))
  if (workspaceStartup !== undefined) nativeTheme.themeSource = workspaceStartup.theme
  /** Record whether the next launch may show the workspace window before its Host is ready. */
  const recordWorkspaceStartup = (entered: boolean): void => {
    const theme = entered ? nativeTheme.themeSource : undefined
    if (theme === workspaceStartup?.theme) return
    workspaceStartup = theme === undefined ? undefined : { theme }
    writeWorkspaceStartup(app.getPath('userData'), workspaceStartup)
  }
  /** The main window is on screen with its loading page, before the Host has chosen between workspace and welcome. */
  let showsLoading = false
  // NSIS passes --updated when it launches the application after installation.
  let raiseAfterUpdate = process.platform === 'win32' && process.argv.includes('--updated')
  let shellInstallerOwnsQuit = false
  /** macOS 安装已准备好，但 Squirrel 可能仍在读取安装包；`before-quit-for-update` 之前的退出仍是普通退出。 */
  let awaitingNativeInstall = false
  /** Windows 或 Linux 安装程序启动失败后，electron-updater 仍会请求一次退出；该请求不来自用户。 */
  let ignoreInstallerQuit = false
  let requireCleanStop = false
  /** 更新或重启时留下的旧 Host 继续运行命令和终端，直到它们结束或应用退出。 */
  const userDataPath = app.getPath('userData')
  // Linux 只有 AppImage 由应用自行替换；其他安装方式没有要跨越的整包安装。
  const independentHosts = !development && (process.platform === 'darwin' || process.platform === 'win32'
    || (process.platform === 'linux' && Boolean(process.env.APPIMAGE)))
  /** Squirrel.Mac 异步读取安装包，由原生事件宣布接管退出；NSIS 和 AppImage 在 `quitAndInstall` 返回前就已启动安装。 */
  const nativeInstallerClaimsQuit = independentHosts && process.platform === 'darwin'
  const keepers = new DesktopHostKeepers(independentHosts ? {
    directory: join(userDataPath, 'keeper-bridge'), leaseMs: 600_000,
    onReconnectedExit: () => collectExitedKeeperRuntimes(userDataPath),
  } : undefined)
  let preparedInstall = false
  const prepareHostEnvironment = async (): Promise<void> => {
    if (preparedInstall) {
      await keepers.abortInstall()
      preparedInstall = false
    }
    hostEnvironment = await loginShell
    if (!independentHosts) return
    const runtime = await materializeKeeperRuntime({
      resourcesPath: process.resourcesPath, userDataPath, runtimeRoot: resources.dsh, version: activating?.version ?? installedVersion,
    })
    if (runtime === undefined) return
    try {
      const candidate = await probeDesktopHost(runtime.execPath, runtime.runtimeRoot)
      if (candidate !== undefined && (expectedFormats === undefined || compatibleDesktopHandoff(expectedFormats, candidate))) {
        pendingRuntime = runtime
        return
      }
    } catch (error) {
      console.error('desktop: independent Host unavailable, installer will not retain work', error)
    }
    await runtime.dispose()
  }
  let keepWork = false
  let updateStoppedHost = false
  let updateStopFailure: DesktopHostUncleanExitError | undefined
  let appImagePathLocked = false
  canMoveImage = () => !quitting && !shellInstallerOwnsQuit && !appImagePathLocked
  let channelState: DesktopChannelState | undefined
  /** 仅支持自动更新的发行版提供；未提供时核心更新的下载和安装都由用户确认。 */
  let updatePreferences: DesktopUpdatePreferences | undefined
  // 不单独提供热更新的发行版沿用已生效的运行时版本，避免再次提供同一版本。
  const updatedVersion = (kind: DesktopUpdateKind): string => kind === 'core' && updates.separate ? app.getVersion() : installedVersion
  const updatePresentation = (): DesktopUpdatePresentation => presentDesktopUpdates({
    core: { current: updatedVersion('core'), state: updates.state('core') },
    ...updates.separate ? { runtime: { current: updatedVersion('runtime'), state: updates.state('runtime') } } : {},
    ...updatePreferences === undefined ? {} : { preferences: updatePreferences },
    ...updateIdle.activity === undefined ? {} : { activity: updateIdle.activity },
    ...channelState?.error === undefined ? {} : { configurationError: channelState.error },
  })
  const broadcastUpdates = (): void => {
    const presentation = updatePresentation()
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(DESKTOP_IPC.updatesPresentation, presentation)
  }
  const systemLanguages = app.getPreferredSystemLanguages()
  let locale = windowsLanguage === undefined
    ? resolveDesktopStartupLocale(null, systemLanguages) : resolveDesktopLocale(windowsLanguage)
  windowsLanguage = locale.id
  let mandatoryPolicy: DesktopMandatoryUpdatePolicy | undefined
  let mandatoryUI: DesktopMandatoryUpdateWindow | undefined
  let policyAuth: DesktopPolicyTestAuth | undefined
  let tray: DesktopTray | undefined
  /**
   * The operating system is ending the session: the quit skips its confirmation. Windows sets it
   * on the definitive session-end message. macOS sets it on the power-off notification, which
   * another application can still cancel, so the next focus or show of the main window clears it.
   */
  let sessionEnding = false
  const isQuitting = (): boolean => quitting
  const currentMainWindow = (): BrowserWindow | undefined => mainWindow
  const ordinaryDialogs = new Set<AbortController>()
  const currentDialogWindow = (): BrowserWindow | undefined => welcomeWindow ?? mainWindow
  const updateOverlays = new DesktopUpdateOverlays()
  const updateDialog = new DesktopUpdateDialog(fileURLToPath(new URL('./preload-update-dialog.cjs', import.meta.url)), () => locale, updateOverlays)
  const isMandatory = (): boolean => mandatoryPolicy?.state.blocking === true
  const ordinaryMessageBox = async (options: UpdateDialogOptions,
    parent = currentDialogWindow()): Promise<Electron.MessageBoxReturnValue> => {
    const controller = new AbortController()
    ordinaryDialogs.add(controller)
    try {
      if (parent === undefined) return { response: options.cancelId ?? 0, checkboxChecked: false }
      return await updateDialog.show(parent, { ...options, signal: controller.signal })
    }
    finally { ordinaryDialogs.delete(controller) }
  }
  // Copy comes from the same locale as the update prompts so the dialog
  // chrome and its content never mix languages.
  /** 热更新生效后，应用版本之外的运行时版本；两者相同时为 undefined。 */
  const separateRuntimeVersion = (): string | undefined => updates.separate && installedVersion !== app.getVersion()
    ? formatDesktopMessage(locale.messages.updateRuntimeVersion, { version: installedVersion }) : undefined
  const describeVersions = (applicationVersion: string): string =>
    [formatDesktopMessage(applicationVersion, { version: updatedVersion('core') }), separateRuntimeVersion()]
      .filter(line => line !== undefined).join('\n')
  const applicationIconPath = development ? join(app.getAppPath(), 'resources', 'icon-windows.png')
    : join(process.resourcesPath, 'icon.png')
  /** macOS 的“关于”面板由系统显示，热更新改变运行时版本后须重新设置。 */
  const configureAboutPanel = (): void => {
    const runtimeVersion = separateRuntimeVersion()
    app.setAboutPanelOptions({
      applicationName: 'DeepSeek Harness',
      applicationVersion: app.getVersion(),
      // The release has no separate build number; omit Electron's bundle version.
      version: '',
      copyright: '',
      ...runtimeVersion === undefined ? {} : { credits: runtimeVersion },
      iconPath: applicationIconPath,
    })
  }
  const showAbout = async (): Promise<void> => {
    await ordinaryMessageBox({ type: 'info', title: locale.messages.aboutMenu, message: locale.messages.aboutProduct,
      detail: describeVersions(locale.messages.aboutVersion),
      buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
  }
  const commandManager = new DesktopCommandManager({
    resources: process.resourcesPath,
    isPackaged: app.isPackaged,
    isInstalledLocation: () => process.platform !== 'darwin' || app.isInApplicationsFolder(),
    isInstalling: () => updates.restarting,
    isQuitting,
    messages: () => currentDesktopLocale().messages,
    show: ordinaryMessageBox,
  })
  const appPreload = fileURLToPath(new URL('./preload-app.cjs', import.meta.url))
  const applicationUrl = `${SCHEME}://app/`
  let hostUrl: string | undefined
  let hostCookie: string | undefined
  const browserGuests = new DesktopBrowserGuests(() => hostUrl)
  let injections: readonly unknown[] = []
  const startupBundles = new DesktopStartupBundles(join(app.getPath('userData'), 'desktop', 'startup-bundles'))
  /** Once the page has its plugin scripts, keep them for the next launch without competing with the page's first requests. */
  const keepStartupBundles = (): void => {
    const origin = hostUrl
    const cookie = hostCookie
    if (origin === undefined || cookie === undefined) return
    setTimeout(() => {
      if (!quitting && hostUrl === origin) void startupBundles.save(url => fetch(new URL(url, origin), { headers: { cookie } }))
    }, STARTUP_BUNDLES_SAVE_DELAY_MS).unref()
  }
  let welcomeBackend: DesktopWelcomeBackend | undefined
  let reportedLaunch = false
  let analyticsEnabled = false
  const track = async <K extends keyof ProductEventMap>(eventName: K, attributes: ProductEventMap[K]): Promise<void> => {
    const event = { eventName, attributes, timestamp: Date.now() } as ProductEvent
    try {
      if (analyticsEnabled) await welcomeBackend?.report(event)
    } catch (_error) { /* Analytics cannot interrupt native actions. */ }
  }
  let stopAccount: (() => void) | undefined
  let openedAttempt: string | undefined
  let returnedAttempt: string | undefined
  let pendingWelcomeNotice: WelcomeNotice | undefined = process.argv.includes(CREDENTIALS_RESET_ARGUMENT) ? 'credentials-reset' : undefined
  let previousAccountStatus: string | undefined
  const assertProductSender = (event: IpcMainInvokeEvent): BrowserWindow => {
    assertDesktopSender(event, ['app'])
    if (mainWindow === undefined || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
      || event.senderFrame === null || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('dsh desktop: rejected IPC from an unowned renderer')
    }
    return mainWindow
  }
  let textures = createDesktopSharedTextures(app.getAppPath(), () => mainWindow)
  app.on('child-process-gone', (_event, details) => {
    // A new GPU process can composite on another adapter.
    if (details.type === 'GPU') void textures.reset({ gpuProcessGone: true }).catch((error: unknown) => {
      console.error('Shared textures could not reset after GPU exit', error)
    })
  })
  let navigation: { window: BrowserWindow; url: string; promise: Promise<void> } | undefined
  const navigateMain = (url: string): Promise<void> => {
    const window = mainWindow
    if (quitting || window === undefined || window.isDestroyed()) return Promise.resolve()
    if (navigation?.window === window && navigation.url === url) return navigation.promise
    const next = { window, url, promise: Promise.resolve() }
    next.promise = window.loadURL(url).catch((error: unknown) => {
      if (quitting || shuttingDown || window.isDestroyed() || navigation !== next
        || (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) return
      navigation = undefined
      throw error
    })
    navigation = next
    return next.promise
  }
  const platformView = new DesktopPlatformView(join(app.getAppPath(), 'lib', 'preload-platform-account.cjs'),
    () => locale.id === 'zh-CN' ? 'zh_CN' : 'en_US', process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin',
    owner => isMandatory() || updateOverlays.input(owner).blocked)
  const backend = new DesktopBackendController((onFailure) => {
    const runtime = pendingRuntime
    pendingRuntime = undefined
    textures = createDesktopSharedTextures(app.getAppPath(), () => mainWindow, runtime?.appPath)
    const host = new DesktopHostProcess(runtime?.execPath ?? resources.node, runtime?.runtimeRoot ?? resources.dsh, activeProject, {
      independent: runtime !== undefined, expectedFormats, beforeActivate: activating?.commit,
      inspectPort: developmentHostInspectPort(development),
      environment: {
        ...hostEnvironment,
        DSH_CLIENT_VERSION: desktopClientVersion(),
        ...installationDirectoryEnvironment(process.platform, app.isPackaged, process.execPath),
      },
      primaryRuntime: runtime?.primaryRuntime ?? primaryRuntime,
      packageManager: runtime ?? resources,
      frameReceiverPath: runtime?.frameReceiverPath ?? resources.frameReceiverPath,
      keeperChannel: keepers.channel,
      channels: [...runtime === undefined ? [] : [runtime.channel], textures.channel, createRendererProfileChannel(async (durationMs) => {
        if (mainWindow === undefined || mainWindow.isDestroyed()) throw new Error('the main window is closed')
        return profileRenderer(mainWindow.webContents.debugger, durationMs)
      })],
      onFailure(error) {
        void textures.dispose().catch((closeError: unknown) => { console.error('Shared texture cleanup failed', closeError) })
        onFailure(error)
      },
      onPlatformSession: (next) => { platformView.setSession(next) },
      onPluginOperation(record) {
        operationJournal ??= new OperationJournal(join(app.getPath('userData'), 'plugin-operations'), {
          segmentBytes: 256 * 1024, recordBytes: 4096, queuedBytes: 64 * 1024,
        })
        operationJournal.enqueue(JSON.stringify(record))
      },
    })
    return {
      get formats() { return host.formats },
      independent: runtime !== undefined,
      runtime,
      start: async () => {
        const ready = await host.start()
        expectedFormats = undefined
        const cookie = ready.authenticationCookie
        hostCookie = cookie
        hostUrl = ready.url
        void removeLegacyHostCookies(session.defaultSession.cookies, ready.url)
          .catch((error: unknown) => { console.error('desktop: legacy Host cookie cleanup failed', error) })
        if (ready.injections === undefined) throw new Error('Desktop Host did not provide boot injections')
        injections = ready.injections
        await startupBundles.hostReady(injections)
        welcomeBackend = connectDesktopWelcome(ready.url, cookie)
        analyticsEnabled = await welcomeBackend.analyticsEnabled().catch(() => false)
        if (!reportedLaunch) { reportedLaunch = true; void track('desktop_app_launch', {}) }
        stopAccount?.()
        const accountBackend = welcomeBackend.account
        stopAccount = accountBackend.watch((state) => {
          if (quitting) return
          if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          const attempt = state.attempt
          if (attempt?.phase === 'waiting-browser' && attempt.authorizeUrl !== undefined && openedAttempt !== attempt.id) {
            openedAttempt = attempt.id
            void shell.openExternal(platformLoginUrl(attempt.authorizeUrl)).catch(() => undefined)
          }
          if ((attempt?.phase === 'failed' || attempt?.phase === 'expired') && returnedAttempt !== attempt.id) {
            returnedAttempt = attempt.id
            focusPrimaryWindow()
          }
          if (state.status === 'credential-stored' && attempt?.phase === 'succeeded' && welcomeWindow !== undefined) void enterWorkspace({ activate: false }).catch(() => undefined)
          if (previousAccountStatus === 'credential-stored' && state.status === 'signed-out') {
            void readWelcomeState().then(async (value) => {
              if (needsWelcome(value) && !quitting) {
                if (enteredWorkspace) {
                  enteredWorkspace = false
                  refreshApplicationMenu()
                }
                await showWelcome()
                if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
              }
              return undefined
            }).catch(() => undefined)
          }
          previousAccountStatus = state.status
        }, () => {
          // The stream reconnects; a transport failure does not change account state.
        }, () => {
          void readWelcomeState().then(async (value) => {
            if (!needsWelcome(value) || quitting) return
            pendingWelcomeNotice = 'session-expired'
            if (enteredWorkspace) {
              enteredWorkspace = false
              refreshApplicationMenu()
            }
            await showWelcome()
            const state = await accountBackend.state()
            if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.webContents.send(WELCOME_IPC.state, state)
          }).catch(() => undefined)
        }, (enabled) => { analyticsEnabled = enabled })
      },
      stop: async () => {
        analyticsEnabled = false
        stopAccount?.()
        const retention = { kept: false }
        const release = async (): Promise<void> => {
          await runtime?.dispose().catch((error: unknown) => { console.error('desktop: independent runtime cleanup failed', error) })
        }
        try {
          await host.stop(requireCleanStop, keepWork ? (owned, units) => {
            retention.kept = true
            keepers.keep({ child: owned.child, exited: owned.exited.then(release) }, units, runtime !== undefined)
          } : undefined)
        } catch (error) {
          if (!requireCleanStop || !(error instanceof DesktopHostUncleanExitError)) throw error
          updateStopFailure = error
        } finally {
          // A cleanup failure must not replace the stop outcome.
          await textures.dispose().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
        }
        if (!retention.kept) await release()
      },
      updateTasks: (action: Parameters<DesktopHostProcess['updateTasks']>[0]) => host.updateTasks(action),
      inspectQuit: () => host.inspectQuit(),
      resolveDragResource: (address: string, signal?: AbortSignal) => host.resolveDragResource(address, signal),
    }
  }, (state) => {
    // 补丁切换由 applyRuntimeUpdate 根据写入授权状态决定能否恢复旧版本。
    if (state.phase === 'error' && activating === undefined) reportFatal(state.failure, 'host')
    else if (!shuttingDown) backendReady = state.phase === 'ready'
  })

  const updateErrors = new WeakMap<DesktopUpdateState, Promise<void>>()
  const showUpdateFailure = (state: DesktopUpdateState): Promise<void> => {
    if (state.phase !== 'error') return Promise.resolve()
    if (isMandatory()) { mandatoryUI?.sync(); return Promise.resolve() }
    let shown = updateErrors.get(state)
    if (shown === undefined) {
      shown = ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
        message: desktopUpdateErrorSummary(state, locale.messages),
        technicalDetails: state.technicalDetails ?? state.message ?? '' }).then(() => {})
      updateErrors.set(state, shown)
    }
    return shown
  }
  const publishUpdate = (state: DesktopUpdateState, kind: DesktopUpdateKind): void => {
    updateJournal?.state(state, kind)
    mandatoryUI?.sync()
    broadcastUpdates()
    if (state.phase === 'error' && state.failedOperation !== 'check' && state.failedOperation !== 'configuration') {
      // 下载失败不涉及 Host，另一类更新可能正在用这些标志恢复它。
      if (state.failedOperation === 'install') {
        if (quitting) {
          shellInstallerOwnsQuit = false
          updateStoppedHost = false
        } else {
          if (shellInstallerOwnsQuit && process.platform !== 'darwin') {
            ignoreInstallerQuit = true
            // electron-updater 用更早的 setImmediate 请求退出，因此本回调总在它之后运行。
            setImmediate(() => { ignoreInstallerQuit = false })
          }
          void recoverStoppedHost()
        }
      }
      if (!state.backgroundFailure) void showUpdateFailure(state).catch((error: unknown) => { console.error(error) })
    }
  }
  let resumingTasks: Promise<void> | undefined
  let resumeUncertain = false
  /**
   * 在工作区可用后继续更新前停在安全点的 Agent；没有停下的 Agent 时 Host 不做任何事。
   * @returns Host 处理完请求后完成；失败只记录，会话仍可由用户继续。
   */
  const resumeTasks = (): Promise<void> => {
    const host = backend.host
    if (host === undefined || quitting) return Promise.resolve()
    const operation = host.updateTasks('resume').then(() => {
      resumeUncertain = false
      updateJournal?.action('work-resumed')
    }, (error: unknown) => {
      resumeUncertain = true
      console.error('desktop update: could not continue paused agents', error)
      updateJournal?.action('work-resume-failed')
    })
      .finally(() => { if (resumingTasks === operation) resumingTasks = undefined })
    resumingTasks = operation
    return operation
  }
  /**
   * Return to a usable workspace after restart preparation stopped the Host: after a failed installation, after
   * a runtime update switched `resources.dsh`, or for a restart without an update.
   * @returns Whether a stopped Host was replaced, after its start and page reload; false at once when none was stopped.
   */
  const resumeAfterUpdateStop = (): Promise<boolean> => {
    if (fileDragStopped) {
      fileDragCleanups.add(installFileDrag())
      fileDragStopped = false
    }
    operationReportsStopping = shuttingDown
    operationReportStop = undefined
    shellInstallerOwnsQuit = false
    awaitingNativeInstall = false
    const restoreHost = updateStoppedHost
    updateStoppedHost = false
    if (!restoreHost) return Promise.resolve(false)
    // Only confirmed process exit permits replacement before another installation confirmation.
    const replacement = backend.start(prepareHostEnvironment)
    hostReady = replacement
    startup = replacement
    const recovery = replacement.then(async () => {
      if (quitting) return true
      // A replacement Host can have a new port, cookie, or boot injections even at the same URL.
      navigation = undefined
      await navigateMain(applicationUrl)
      if (backend.host !== undefined) updateJournal?.action('workspace-ready')
      return true
    })
    workspaceRecovery = recovery
    void recovery.catch(() => { /* The caller reports this recovery's failure. */ }).finally(() => {
      if (startup === replacement) startup = undefined
      if (workspaceRecovery === recovery) workspaceRecovery = undefined
    })
    return recovery
  }
  /**
   * 恢复更新停止的 Host 和工作区，再继续停在安全点的 Agent；Host 仍在运行时不做任何事。
   * @returns 工作区恢复后完成；无法恢复时显示故障恢复界面，不会拒绝。
   */
  const recoverStoppedHost = async (): Promise<void> => {
    try {
      if (await resumeAfterUpdateStop()) await resumeTasks()
    } catch (error) { reportFatal(error, 'main') }
  }
  /**
   * Switch the Host to a staged runtime after {@link prepareRestart} stopped it.
   * 只有尚未授权写入的候选才能回退；授权后即使工作区或继续请求失败，也不能用旧代码重新打开存储。
   * @param version - Staged runtime version.
   */
  const applyRuntimeUpdate = async (version: string): Promise<void> => {
    const staged = stagedRuntimes.get(version)
    if (runtimeUpdates === undefined || staged === undefined) throw new Error('desktop runtime update: no staged runtime')
    const restore = await runtimeUpdates.activate(staged)
    const previousRoot = resources.dsh
    resources.dsh = staged.root
    cachedBundledDshVersion = undefined
    activating = { version, commit: async () => {
      await runtimeUpdates.confirm(version)
      installedVersion = version
    } }
    try {
      await resumeAfterUpdateStop()
      if (backend.host === undefined) throw new Error('desktop runtime update: the updated Host did not start')
    } catch (error) {
      if (installedVersion === version) {
        stagedRuntimes.delete(version)
        if (!quitting) reportFatal(error, 'host')
        throw error
      }
      await backend.stop()
      resources.dsh = previousRoot
      cachedBundledDshVersion = undefined
      // 即使磁盘空间不足，仍需从内存中的旧路径恢复 Host。
      updateStoppedHost = true
      await restore().catch((restoreError: unknown) => { console.error('desktop runtime update: cannot restore active record', restoreError) })
      throw error
    } finally {
      activating = undefined
    }
    stagedRuntimes.delete(version)
    configureAboutPanel()
    await resumeTasks()
    if (resumeUncertain) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
  }

  const readWelcomeState = async () => {
    if (backend.host === undefined || welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return welcomeBackend.read()
  }
  /** Stop the Host, then everything earlier Hosts keep running. */
  const closeBackend = async (): Promise<void> => {
    try { await backend.close() }
    finally {
      if (!shellInstallerOwnsQuit) await keepers.stop()
      await pendingRuntime?.dispose()
      pendingRuntime = undefined
    }
  }
  stopForRecovery = async () => {
    const reports = stopOperationReports()
    try { await closeBackend() }
    finally { await Promise.all([operationJournal?.drain(500), reports]) }
  }

  const reconcileBackend = (): Promise<void> => {
    startup ??= (async () => {
      // The page draws its loading state and requests its scripts while the Host starts.
      const page = navigateMain(applicationUrl)
      hostReady = backend.start(async () => {
        if (independentHosts) {
          const { restored, lost, formats } = await keepers.restoreAfterInstall()
          if (lost > 0) console.error('desktop update: lost retained Hosts', lost)
          expectedFormats = desktopHandoffFormats(formats)
          if ((restored > 0 || lost > 0 || formats !== undefined) && expectedFormats === undefined) {
            throw new HarnessError('desktop update: missing work formats in installer handoff', 'DESKTOP_HANDOFF_FORMATS_MISSING')
          }
        }
        await manager.applyRelease()
        await prepareHostEnvironment()
      })
      await Promise.all([page, hostReady])
      if (backend.host !== undefined) await openInitialWindow()
      if (backend.host !== undefined) updateJournal?.action('workspace-ready')
      await resumeTasks()
      // The existing Web document resumes through the boot IPC response.
    })().catch((error: unknown) => {
      updateJournal?.action('workspace-failed')
      reportFatal(error, 'main')
      throw error
    }).finally(() => { startup = undefined })
    return startup
  }

  const channelSettings = new DesktopUpdateSettings(app.getPath('userData'), defaultChannel, availableChannels)
  const initialChannel = await channelSettings.load()
  const adoptPreferences = ({ preferences, problems }: DesktopUpdatePreferencesResult): void => {
    updatePreferences = preferences
    for (const problem of problems) console.error('desktop update: invalid update settings, affected automatic updates paused', problem)
  }
  if (forkUpdates && runtimeUpdates !== undefined) adoptPreferences(await channelSettings.loadPreferences())
  let configVersion: DesktopUpdateConfigVersion = initialChannel.kind === 'ready' ? initialChannel.configVersion : '0'
  channelState = {
    channel: initialChannel.kind === 'ready' ? initialChannel.channel : null,
    unlocked: initialChannel.kind === 'ready' ? initialChannel.unlocked : forkUpdates,
    changing: false,
    ...(availableChannels === undefined ? {} : { availableChannels }),
    ...(initialChannel.kind === 'error' ? { error: configurationFailure(initialChannel.error) } : {}),
  }
  const updateChannel = initialChannel.kind === 'ready' ? initialChannel.channel : 'stable'
  const readBundledDshVersion = (): string =>
    cachedBundledDshVersion ??= app.isPackaged ? readDesktopRuntime(resources.dsh).release.version : app.getVersion()
  let preferenceWrites = 0
  const holdConfig = resolveDesktopHoldConfig(process.env)
  /** 主窗口最近一次键盘输入的时间；重启会重新加载窗口并打断输入。 */
  let lastTyped = -Infinity
  /** 与 Host 活动无关的自动重启条件。 */
  const mayRestartAutomatically = (): boolean => preferenceWrites === 0 && !quitting && !shuttingDown
    && !sessionEnding && !isMandatory() && !recovery.active && enteredWorkspace && !updateDialog.isOpen && resumingTasks === undefined
    && !resumeUncertain && promptOperation === undefined && ordinaryDialogs.size === 0 && backend.state.phase === 'ready'
    && performance.now() - lastTyped >= holdConfig.typingPauseMs
  const canKeepWork = (kind: DesktopUpdateKind): boolean => {
    const host = backend.host
    if (kind === 'core') return host?.independent === true && keepers.canPrepareInstall
      && compatibleDesktopHandoff(host.formats, updates.installerHandoff)
    const version = updates.state(kind).version
    return version !== undefined && compatibleDesktopHandoff(host?.formats, stagedRuntimes.get(version)?.formats)
  }
  const canParkSessions = (kind: DesktopUpdateKind): boolean => {
    if (kind === 'runtime') return canKeepWork(kind)
    // 不提供 keeper 的旧版安装流程仍能从磁盘恢复 Session。明确声明不兼容时不能暂停。
    const candidate = updates.installerHandoff
    return candidate === undefined || compatibleDesktopHandoff(backend.host?.formats, candidate)
  }
  const updateIdle = new DesktopUpdateIdle({
    canKeepWork, canParkSessions,
    preferences: () => updatePreferences ?? DEFAULT_DESKTOP_UPDATE_PREFERENCES,
    allowed: mayRestartAutomatically,
    tasks: action => backend.host?.updateTasks(action) ?? Promise.reject(
      /* plain-error: The idle evaluation logs this and tries again. */ new Error('desktop update: Host is unavailable')),
    systemIdleSeconds: () => powerMonitor.getSystemIdleTime(),
    changed: () => { if (updates.state('core').phase === 'waiting' || updates.state('runtime').phase === 'waiting') broadcastUpdates() },
  }, holdConfig)
  /**
   * 按重启的授权来源询问用户。
   * @param request - 要应用的更新，或不含更新的 Host 重启。
   * @param activity - 重启会中断的工作。
   * @returns 是否立即重启；用户选择空闲后重启时已登记该更新。
   */
  const confirmRestart = async (request: DesktopRestartRequest, activity: DesktopUpdateActivity): Promise<boolean> => {
    const running = hasDesktopActivity(activity)
    const asks = request.authorization !== 'requested' || running
    if (!asks && request.mode !== 'installer') return true
    const parent = currentDialogWindow()
    if (parent === undefined || !await prepareDesktopUpdateWindow(parent, locale.messages.updateFullscreenTimeout)) return false
    if (!asks) return true
    const { messages } = locale
    const work = desktopActiveWork(activity)
    if (isMandatory()) {
      return request.mode !== 'host' && await mandatoryUI?.confirm(request.version, desktopUpdateWarning(messages, work)) === true
    }
    if (running && (request.mode === 'host' || updatePreferences !== undefined)) {
      const deferrable = request.mode !== 'host'
      const buttons = [messages.restartNow, ...deferrable ? [messages.restartWhenIdle] : [], messages.cancel]
      const result = await updateDialog.show(parent, { type: 'warning', title: messages.updateTitle,
        ...desktopRestartConfirmation(messages, request, activity, deferrable), buttons, defaultId: 1, cancelId: buttons.length - 1 })
      if (deferrable && result.response === 1) updates.arm(request.kind)
      return result.response === 0 && !isMandatory()
    }
    if (request.mode === 'host') return true
    const ready = desktopUpdateReadyConfirmation(messages, request.version, process.platform, request.mode, work !== null)
    const runtime = request.mode === 'runtime'
    const warning = desktopUpdateWarning(messages, work)
    const installButtons = warning ? [warning.primary, messages.updateLater] : [messages.installAndRestart]
    const result = await updateDialog.show(parent, {
      type: warning ? 'warning' : 'info', title: messages.updateTitle,
      message: runtime ? ready.message : warning?.message ?? ready.message,
      detail: runtime ? ready.detail : warning?.detail ?? ready.detail,
      buttons: runtime ? [messages.applyRuntimeUpdate, messages.updateLater] : installButtons,
      defaultId: 1, cancelId: 1,
    })
    return result.response === 0 && !isMandatory()
  }
  /**
   * 随包命令 `dsh.cmd` 也运行应用主程序；它未结束时 NSIS 会放弃安装，而应用此时已经退出。
   * @param runtime - 要保留工作的 Host 所用的安装外运行时。
   * @throws {DesktopUpdatePreparationError} 主程序被其他进程占用，或无法确认是否被占用。
   */
  const requireUnusedInstallation = async (runtime: InstallationQueryRuntime): Promise<void> => {
    let details = 'desktop update: could not determine whether another process uses the installed application'
    try {
      const users = await otherInstallationUsers(runtime, process.execPath, () => app.getAppMetrics().map(({ pid }) => pid))
      if (users.length === 0) return
      details = `desktop update: the installed application is in use by other processes (PID ${users.join(', ')})`
    } catch (error) {
      console.error('desktop update: installation usage check failed', error)
    }
    throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, details)
  }
  /**
   * 取得授权、锁定新请求并停止 Host。
   * @param request - 要应用的更新，或不含更新的 Host 重启。
   * @returns Host 是否已停止；为 false 时一切照常运行。
   */
  const prepareRestart = async (request: DesktopRestartRequest): Promise<boolean> => {
    await commandManager.idle()
    await workspaceRecovery
    await startup?.catch(() => undefined)
    await resumingTasks
    if (resumeUncertain) await resumeTasks()
    const host = backend.host
    if (host === undefined || resumeUncertain) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
    if (request.mode === 'runtime' && !stagedRuntimes.has(request.version)) {
      throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable,
        'desktop update: the confirmed runtime has not passed preflight')
    }
    const automatic = request.authorization === 'automatic'
    const mayContinue = (activity: DesktopHostActivity): boolean => mayRestartAutomatically() && backend.host === host
      && request.mode !== 'host' && updates.appliesWhenIdle(request.kind) && updateIdle.confirm(request.kind, activity)
    const replacesApp = request.mode === 'installer'
    const retain = request.mode === 'host' || (request.mode === 'runtime'
      ? compatibleDesktopHandoff(host.formats, stagedRuntimes.get(request.version)?.formats) : canKeepWork('core'))
    const activity = await host.updateTasks('inspect')
    if (automatic) {
      if (!mayContinue(activity)) {
        if (activity.held > 0) await host.updateTasks('release')
        return false
      }
    } else {
      if (!await confirmRestart(request, interruptedActivity(activity, !retain))) return false
      if (request.mode !== 'host') await track('desktop_upgrade_install_restart_click', {})
    }
    if (backend.host !== host) throw new DesktopUpdatePreparationError('tasks-unavailable', locale.messages.updateTasksUnavailable)
    // Freeze new moves only after confirmation and drain moves accepted while the dialog was open.
    appImagePathLocked = true
    let parked = false
    try {
      if (launchIdentity) await appImageWork
      if (replacesApp) {
        // 在锁定之前检查，耗时期间仍接受新请求；任一项失败都由下方的 unlock 放行自动更新暂停的 Agent。
        await updates.verifyInstaller()
        if (retain && process.platform === 'win32' && host.runtime !== undefined) await requireUnusedInstallation(host.runtime)
      }
      const locked = await host.updateTasks('lock')
      if ((automatic && !mayContinue(locked)) || (retain && replacesApp && !keepers.canPrepareInstall) || isQuitting()) {
        await host.updateTasks('unlock')
        return false
      }
      // 用户确认中断其余工作时没有完整的安全点，Host 会拒绝保存会话。
      const interrupted = interruptedActivity(locked, !retain)
      const parkable = retain || (replacesApp && canParkSessions('core'))
      if (parkable && locked.held > 0 && locked.held === locked.agents && interrupted.tasks === 0 && !interrupted.terminals) {
        // 超时的请求仍可能完成，因此失败后也要求 Host 继续这些会话。
        parked = true
        await host.updateTasks('park')
      }
      mandatoryUI?.preparingRestart(hasDesktopActivity(interrupted))
      // The embedded Platform document holds credentials issued by the Host that is about to stop.
      await platformView.closeAndWait()
      await disposeFileDrag().catch((error: unknown) => { console.error(error) })
      // 只重启 Host 时没有要替换的文件，强制结束后仍可启动新的 Host。
      requireCleanStop = request.mode !== 'host'
      keepWork = retain
      updateStopFailure = undefined
      await Promise.all([backend.stop(), stopOperationReports()])
      updateStoppedHost = true
      if (retain) expectedFormats = host.formats
      else await keepers.stop()
      // The backend's async cleanup callback can assign this after the reset above.
      const stopFailure = updateStopFailure as DesktopHostUncleanExitError | undefined
      if (stopFailure !== undefined) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed, stopFailure.message)
      await operationJournal?.drain(500)
      if (isQuitting()) throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed)
      if (replacesApp && retain) {
        await keepers.prepareInstall(expectedFormats)
        if (isQuitting()) {
          await keepers.abortInstall()
          throw new DesktopUpdatePreparationError('stop-failed', locale.messages.updateStopFailed)
        }
        preparedInstall = true
      }
      if (request.mode === 'host') updateJournal?.action('restart-confirmed')
      else updateJournal?.action('install-confirmed', request.kind)
      // A runtime update keeps this process; only the platform installer takes over quitting.
      // 返回后到安装程序启动之间没有事件循环间隙，普通退出不会在此期间到达。
      shellInstallerOwnsQuit = replacesApp && !nativeInstallerClaimsQuit
      awaitingNativeInstall = replacesApp && nativeInstallerClaimsQuit
    } catch (error) {
      operationReportsStopping = shuttingDown
      operationReportStop = undefined
      if (!updateStoppedHost) {
        // 恢复目标和收件箱之前不允许到期的定时任务启动新轮次。
        try { if (parked) await resumeTasks() }
        finally { await host.updateTasks('unlock').catch((unlockError: unknown) => { console.error(unlockError) }) }
      }
      throw error
    } finally {
      appImagePathLocked = false
      requireCleanStop = false
      keepWork = false
    }
    return true
  }
  const updates = new DesktopUpdateCoordinator(
    publishUpdate,
    prepareRestart,
    undefined, undefined, updatedVersion,
    (success, reason) => { void track('desktop_upgrade_download_result', { is_success: success, ...reason === undefined ? {} : { error_reason: reason } }) },
    updateChannel,
    undefined,
    () => ({ configVersion, unlocked: channelState?.unlocked ?? false, bundledDshVersion: readBundledDshVersion() }),
    runtimeUpdates === undefined ? undefined : {
      offer: info => parseDesktopRuntimeOffer(info, app.getVersion()),
      delivers: info => deliversDesktopRuntime(info, app.getVersion()),
      prepare: async (offer, onProgress, signal) => {
        stagedRuntimes.clear()
        const staged = await runtimeUpdates.prepare(offer, resources.dsh, onProgress, signal)
        signal.throwIfAborted()
        const formats = await probeDesktopHost(resources.node, staged.root)
        signal.throwIfAborted()
        stagedRuntimes.set(offer.version, { ...staged, formats })
      },
      apply: applyRuntimeUpdate,
    },
    updatePreferences === undefined ? undefined : {
      policy: (kind) => {
        if (preferenceWrites > 0 || isMandatory() || updatePreferences === undefined) return 'manual'
        return kind === 'runtime' ? updatePreferences.runtimePolicy : updatePreferences.corePolicy
      },
      inspect: kind => updateIdle.inspect(kind),
      hold: (kind, signal) => updateIdle.hold(kind, signal),
    },
  )

  if (initialChannel.kind === 'error') updates.suspendConfiguration(initialChannel.error.path)
  const publishChannel = (state: DesktopChannelState): DesktopChannelState => {
    const next: DesktopChannelState = availableChannels === undefined ? state : { ...state, availableChannels }
    channelState = next
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(DESKTOP_IPC.updatesChannelChanged, next)
    }
    broadcastUpdates()
    return next
  }

  const updateSchedule = new DesktopUpdateSchedule(updates, resolveDesktopUpdateScheduleConfig(process.env))

  const downloadUpdate = async (kind: DesktopUpdateKind, version: string, revision = updates.revision): Promise<DesktopUpdateState> => {
    void track('desktop_upgrade_click', {})
    updateJournal?.action('download-requested', kind)
    const state = await updates.download(kind, version, revision)
    if (state.phase !== 'ready' || quitting) return state
    if (kind === 'runtime' && !isMandatory() && updatePreferences?.runtimePolicy !== 'automatic') return state
    // Only a completed user-driven download opens this prompt; cancelling installation does not reopen it.
    // A confirmation on a hidden window would go unseen, so it waits for the next show; the mandatory
    // flow keeps its own taskbar and Dock attention instead.
    if (!isMandatory()) await windowShown()
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A quit can begin while the show is awaited.
    if (quitting) return state
    return updates.install(kind, version, revision)
  }
  const windowShown = (): Promise<void> => new Promise((resolve) => {
    const window = currentDialogWindow()
    if (window === undefined || window.isDestroyed() || window.isVisible()) { resolve(); return }
    window.once('show', () => { resolve() })
    window.once('closed', () => { resolve() })
  })

  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url)
    // Shell-owned documents live in the application bundle and never pass through the Host.
    if (url.hostname === 'shell') return serveWebDocument(request, join(app.getAppPath(),
      url.pathname === '/design-platform.css' ? 'lib/welcome' : 'renderer'))
    if (url.hostname === 'app') {
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return startupBundles.urls().then(preloads => serveWebDocument(request,
          join(resources.dsh, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'), preloads))
      }
      return startupBundles.serve(request).then((stored) => {
        if (stored !== undefined) return stored
        if (backend.host === undefined || hostUrl === undefined || hostCookie === undefined) return new Response(null, { status: 503 })
        if (startupBundles.observe(request)) keepStartupBundles()
        return forwardWebRequest(request, hostUrl, hostCookie)
      })
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })

  installDesktopDirectoryPicker(() => mainWindow)
  installMicrophonePermissions(session.defaultSession, () => mainWindow?.webContents)
  const shortcuts = installDesktopShortcuts(() => mainWindow, app.getPath('userData'),
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux', () => { refreshApplicationMenu() }, window => updateOverlays.input(window),
    process.platform === 'linux' ? (window) => { dismissLinuxWindow(window, () => false) } : undefined)
  app.on('will-quit', () => { shortcuts.dispose() })

  ipcMain.handle(DESKTOP_IPC.boot, async (event) => {
    assertDesktopSender(event, ['app'])
    await hostReady
    if (backend.host === undefined || hostUrl === undefined) throw new Error('Desktop Host is unavailable')
    return { injections, streamBaseUrl: new URL(hostUrl).origin }
  })

  ipcMain.handle(DESKTOP_IPC.bootFailed, (event, message: unknown) => {
    assertDesktopSender(event, ['app'])
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('dsh desktop: rejected startup failure from a non-primary frame')
    }
    if (typeof message !== 'string') throw new Error('dsh desktop: startup failure must be text')
    reportFatal(new Error(message), 'web-boot')
  })

  ipcMain.handle(DESKTOP_IPC.browserAcquire, (event, workspace: unknown) => {
    assertProductSender(event)
    return browserGuests.acquire(event.sender, workspace)
  })
  ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease: unknown) => {
    assertProductSender(event)
    return browserGuests.release(event.sender, lease)
  })

  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://127.0.0.1/*', 'wss://127.0.0.1/*'] }, (details, callback) => {
    if (hostUrl === undefined || hostCookie === undefined || details.webContentsId !== mainWindow?.webContents.id) {
      callback({})
      return
    }
    const target = new URL(hostUrl)
    const requested = new URL(details.url)
    if (requested.host !== target.host || requested.protocol !== (target.protocol === 'https:' ? 'wss:' : 'ws:')) { callback({}); return }
    const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]))
    if (headers.origin !== 'dsh-app://app') { callback({ cancel: true }); return }
    callback({ requestHeaders: { ...headers, origin: target.origin, cookie: hostCookie, 'sec-fetch-site': 'same-origin' } })
  })

  const assertMainApplication = (event: IpcMainInvokeEvent): BrowserWindow => {
    const owner = mainWindow
    if (owner === undefined || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame
      || !event.senderFrame.url.startsWith('dsh-app://app/')) throw new Error('Rejected Platform command')
    return owner
  }
  installFileActions(assertMainApplication, () => hostUrl)
  ipcMain.on(PLATFORM_IPC.bootstrap, (event) => {
    try { event.returnValue = platformView.bootstrap(event) }
    catch { event.returnValue = null }
  })
  ipcMain.handle(PLATFORM_IPC.open, (event, page: unknown, bounds: unknown) => {
    const owner = assertMainApplication(event)
    if (page !== 'usage' && page !== 'top-up') throw new Error('Invalid Platform page')
    return platformView.open(owner, page, platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.bounds, (event, bounds: unknown) => {
    assertMainApplication(event)
    platformView.setBounds(platformBounds(bounds))
  })
  ipcMain.handle(PLATFORM_IPC.close, (event) => { assertMainApplication(event); platformView.close() })
  // Only the main window may synchronize its palette with the native material.
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, (event, source: unknown) => {
    if (mainWindow === undefined || event.sender !== mainWindow.webContents
      || event.senderFrame !== mainWindow.webContents.mainFrame
      || !event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
    if (source !== 'light' && source !== 'dark' && source !== 'system') return
    nativeTheme.themeSource = source
    if (enteredWorkspace) recordWorkspaceStartup(true)
  })
  ipcMain.handle(DESKTOP_IPC.localeBootstrap, async (event) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow.webContents.mainFrame
      || new URL(event.senderFrame.url).origin !== new URL(applicationUrl).origin) {
      throw new Error('desktop welcome: rejected locale request from an unowned frame')
    }
    if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
    return { languages: systemLanguages, preference: await welcomeBackend.readLocalePreference() }
  })
  ipcMain.on(DESKTOP_IPC.localeChanged, (event, next: unknown) => {
    const window = mainWindow
    if (window === undefined || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || typeof next !== 'string') return
    const current = resolveDesktopStartupLocale(next, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), current.id)
    if (current.id === locale.id) return
    locale = current
    platformView.notifyLocaleChanged()
    windowsLanguage = locale.id
    refreshApplicationMenu()
  })
  let preferencesTail = Promise.resolve()
  ipcMain.handle(DESKTOP_IPC.updatesPreferencesSet, (event, value: unknown) => {
    assertProductSender(event)
    const changes = parseDesktopUpdatePreferences(value)
    if (updatePreferences === undefined || changes === undefined) {
      throw /* plain-error: The product page only sends typed preferences. */ new Error('desktop update: unsupported update preferences')
    }
    preferenceWrites++
    const operation = preferencesTail.then(async () => {
      try {
        adoptPreferences(await channelSettings.savePreferences(changes))
        configVersion = '1'
      } catch (error) {
        if (channelSaveFailure(error) === 'uncertain' && updatePreferences !== undefined) {
          updatePreferences = { ...updatePreferences, runtimePolicy: 'manual', corePolicy: 'manual' }
        }
        throw error
      } finally {
        preferenceWrites--
        broadcastUpdates()
        if (preferenceWrites === 0) void updates.resume().catch((error: unknown) => { console.error(error) })
      }
    })
    preferencesTail = operation.catch(() => { /* 由发起保存的设置页报告错误，后续修改仍可重试。 */ })
    return operation
  })
  ipcMain.handle(DESKTOP_IPC.updatesChannelGet, (event) => {
    assertProductSender(event)
    return channelState
  })
  let channelRequests = 0
  const changeChannel = async (channel: unknown, unlock: boolean): Promise<DesktopChannelChangeResult> => {
    if (!isDesktopUpdateChannel(channel) || (availableChannels !== undefined && !availableChannels.includes(channel))) {
      throw new Error('desktop update: unsupported channel')
    }
    if (channelState === undefined) throw new Error('desktop update: settings are not initialized')
    if (channel === 'nightly' && !channelState.unlocked && !unlock) {
      throw new Error('desktop update: nightly requires explicit confirmation')
    }
    channelRequests++
    publishChannel({ ...channelState, changing: true })
    try {
      const kind = await updates.switchChannel(channel, async () => {
        try {
          const unlocked = channelState?.unlocked === true || unlock
          await channelSettings.save(channel, unlocked)
          configVersion = '1'
          if (channelState !== undefined) channelState = { ...channelState, unlocked }
        } catch (error) {
          if (channelSaveFailure(error) === 'uncertain') {
            configVersion = '0'
            updates.suspendConfiguration('desktop update: settings save outcome is unknown')
            publishChannel({
              channel: updates.selectedChannel,
              unlocked: channelState?.unlocked ?? false,
              changing: true,
              error: 'read',
            })
          }
          throw error
        }
      })
      if (kind === 'applied') void mandatoryPolicy?.check('channel-change', true).catch((error: unknown) => { console.error(error) })
      if (kind === 'applied') void updates.resume().catch((error: unknown) => { console.error(error) })
      return {
        kind,
        state: publishChannel({
          channel: updates.selectedChannel,
          unlocked: channelState.unlocked,
          changing: --channelRequests > 0,
        }),
      }
    } catch (error) {
      console.error('desktop update: channel change failed', error)
      const state = publishChannel({ ...channelState, changing: --channelRequests > 0,
        ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
      return { kind: 'failed', state, reason: channelSaveFailure(error) }
    }
  }
  ipcMain.handle(DESKTOP_IPC.updatesChannelSet, (event, channel: unknown) => {
    assertProductSender(event)
    return changeChannel(channel, false)
  })
  ipcMain.handle(DESKTOP_IPC.updatesChannelUnlock, (event) => {
    assertProductSender(event)
    return changeChannel('nightly', true)
  })
  ipcMain.handle(DESKTOP_IPC.updatesStatus, (event) => {
    assertProductSender(event)
    return updatePresentation()
  })
  ipcMain.handle(DESKTOP_IPC.updatesCheck, async (event) => {
    assertProductSender(event)
    // 设置文件的问题由订阅单独报告，修复前没有可检查的通道。
    if (channelState?.error !== undefined) return
    updateJournal?.action('check-requested')
    await updateSchedule.check(true)
    void updates.resume().catch((error: unknown) => { console.error(error) })
  })
  ipcMain.handle(DESKTOP_IPC.deviceInfo, (event) => {
    assertProductSender(event)
    return readDeviceInfo()
  })
  ipcMain.handle(DESKTOP_IPC.onboardingApiKey, async (event) => {
    assertProductSender(event)
    return (await readWelcomeState()).hasApiKey
  })
  const fromProductDocument = (event: IpcMainEvent): boolean => {
    const window = mainWindow
    return window !== undefined && !window.isDestroyed() && event.sender === window.webContents
      && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url.startsWith(`${SCHEME}://app/`)
  }
  ipcMain.on(DESKTOP_IPC.onboardingActive, (event, active: unknown) => {
    const window = mainWindow
    if (window === undefined || !fromProductDocument(event) || typeof active !== 'boolean') return
    window.setMinimumSize(active ? 960 : 520, 600)
    if (active) {
      const { width, height } = window.getBounds()
      if (width < 960) window.setSize(960, height)
    }
  })
  ipcMain.on(DESKTOP_IPC.sharedTextureImported, (event, id: unknown, result: unknown) => {
    if (fromProductDocument(event) && typeof id === 'number') textures.rendererImported(id, result)
  })
  ipcMain.on(DESKTOP_IPC.sharedTextureReleased, (event, id: unknown) => {
    if (fromProductDocument(event) && typeof id === 'number') textures.rendererReleased(id)
  })
  ipcMain.handle(DESKTOP_IPC.updatesOpen, async (event, kind: unknown) => {
    assertProductSender(event)
    if (!isDesktopUpdateKind(kind) || (kind === 'runtime' && !updates.separate)) {
      throw /* plain-error: The product page only sends a presented kind. */ new Error('desktop update: unsupported update kind')
    }
    await openUpdatePrompt(kind)
  })
  ipcMain.handle(DESKTOP_IPC.updatesRestart, async (event) => {
    assertProductSender(event)
    await restartFromUser()
  })

  let configurationPrompt: Promise<void> | undefined
  const showConfigurationError = (): Promise<void> => {
    configurationPrompt ??= Promise.resolve().then(async () => {
      while (channelState?.error !== undefined) {
        const result = await ordinaryMessageBox({ type: 'error', title: locale.messages.updateFailedTitle,
          message: configurationMessage(channelState.error, locale.messages),
          ...{ detail: channelSettings.path,
            buttons: [locale.messages.updateReloadSettings, locale.messages.updateShowSettingsFile, locale.messages.updateClose],
            defaultId: 0, cancelId: 2,
            keepOpenAction: { index: 1, run: () => { shell.showItemInFolder(channelSettings.path) } },
            action: { index: 0, run: async () => {
              if (channelRequests > 0 || channelState === undefined) return false
              channelRequests++
              publishChannel({ ...channelState, changing: true })
              try {
                const loaded = await channelSettings.load()
                if (loaded.kind === 'error') {
                  configVersion = '0'
                  publishChannel({ ...channelState, changing: true, error: configurationFailure(loaded.error) })
                  return false
                }
                configVersion = loaded.configVersion
                channelState = { ...channelState, unlocked: loaded.unlocked }
                await updates.switchChannel(loaded.channel, async () => {})
                publishChannel({
                  channel: updates.selectedChannel,
                  unlocked: loaded.unlocked,
                  changing: true,
                })
                return true
              } catch (error) {
                console.error('desktop update: settings reload failed', error)
                publishChannel({ ...channelState,
                  ...(updates.configurationFailure === 'cleanup' ? { error: 'cleanup' as const } : {}) })
                return false
              } finally {
                publishChannel({ ...channelState, changing: --channelRequests > 0 })
              }
            } } },
        }, mandatoryUI?.confirmationWindow ?? currentDialogWindow())
        if (result.response !== 0) return
      }
    }).finally(() => { configurationPrompt = undefined })
    return configurationPrompt
  }

  let promptOperation: Promise<void> | undefined
  let policyAuthenticationQueued = false
  /** 供用户下载的更新：尚未下载，或上次下载失败。 */
  const downloadable = (state: DesktopUpdateState): boolean => state.phase === 'available'
    || (state.phase === 'error' && state.failedOperation === 'download')
  /** 已下载、可以确认应用的更新，包括上次应用失败的更新。 */
  const installable = (state: DesktopUpdateState): boolean => state.phase === 'ready' || state.phase === 'waiting'
    || (state.phase === 'error' && state.failedOperation === 'install')
  const updateKinds = (): readonly DesktopUpdateKind[] => updates.separate ? ['core', 'runtime'] : ['core']
  /**
   * 检查后由用户从菜单选择要下载的更新。
   * @param kinds - 可以下载的更新，至少一类。
   * @returns 要下载的更新；关闭对话框时为 undefined。
   */
  const chooseDownload = async (kinds: readonly DesktopUpdateKind[]): Promise<DesktopUpdateKind | undefined> => {
    const { messages } = locale
    const [first] = kinds
    if (first === undefined) return undefined
    const named = (template: string, kind: DesktopUpdateKind): string =>
      formatDesktopMessage(template, { version: updates.state(kind).version ?? '' })
    const names = { core: messages.updateCoreVersion, runtime: messages.updateRuntimeVersion }
    const details = { core: messages.updateDetail, runtime: messages.updateChooseDetail }
    const result = await ordinaryMessageBox({ title: messages.updateCheckTitle, cancelId: kinds.length, ...kinds.length === 1
      ? { message: named(messages.updateAvailable, first), detail: details[first], buttons: [messages.updateDownload] }
      : { message: messages.updateChoose, detail: messages.updateChooseDetail, buttons: kinds.map(kind => named(names[kind], kind)) } })
    return kinds[result.response]
  }
  /**
   * Advance one update, or check the feed first and let the user choose. Results of a check are presented only
   * while their captured channel revision remains current.
   * @param requested - Update kind the user acted on; omitted for the application menu, which always checks.
   * @returns Completion of the prompt and the operation it authorized; concurrent requests share it.
   */
  const openUpdatePrompt = (requested?: DesktopUpdateKind): Promise<void> => {
    if (channelState?.error !== undefined) {
      return showConfigurationError()
    }
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
    }
    const kinds = requested === undefined ? updateKinds() : [requested]
    const transferring = isMandatory() ? undefined
      : kinds.map(kind => updates.state(kind)).find(state => state.phase === 'downloading' || state.phase === 'verifying')
    if (transferring !== undefined) {
      if (updateDialog.isOpen) {
        updateDialog.focus()
        return Promise.resolve()
      }
      const options = { type: 'info' as const, title: locale.messages.updateCheckTitle,
        message: transferring.phase === 'downloading' ? locale.messages.updateDownloadInProgress : locale.messages.updateVerifying,
        detail: transferring.phase === 'downloading' ? locale.messages.updateDownloadDetail : '', buttons: [locale.messages.updateClose], cancelId: 0,
      }
      return ordinaryMessageBox(options).then(() => {}).catch(async (error: unknown) => {
        console.error(error)
        try { await dialog.showMessageBox(options) }
        catch (nativeError) { console.error(nativeError) }
      })
    }
    let failedOperation: 'check' | 'download' | 'install' = 'check'
    promptOperation ??= Promise.resolve().then(async () => {
      const manual = requested === undefined
      if (manual) updateJournal?.action('check-requested')
      const joinedPolicyAuthentication = authenticationOperation !== undefined
      if (joinedPolicyAuthentication) await authenticatePolicy()
      if (isMandatory()) {
        mandatoryUI?.focus()
        if (manual) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
        return
      }
      let controller: AbortController | undefined
      let progress: Promise<unknown> | undefined
      try {
        const revision = updates.revision
        const current = requested === undefined ? undefined : updates.state(requested)
        if (current === undefined || current.phase === 'idle' || (current.phase === 'error' && current.failedOperation === 'check')) {
          controller = new AbortController()
          ordinaryDialogs.add(controller)
          const parent = currentDialogWindow()
          progress = parent === undefined ? Promise.resolve() : updateDialog.show(parent, { type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateChecking, buttons: [locale.messages.later], cancelId: 0, signal: controller.signal })
          if (!joinedPolicyAuthentication) {
            void checkPolicyManually('deferred').catch((error: unknown) => { console.error(error) })
          }
          const { failure } = await updateSchedule.check(true)
          if (revision !== updates.revision) return
          if (isMandatory()) { mandatoryUI?.focus(); return }
          if (failure !== undefined) { await showUpdateFailure(failure); return }
        }
        const ready = kinds.find(kind => installable(updates.state(kind)))
        if (ready !== undefined) {
          const { version } = updates.state(ready)
          if (version === undefined) return
          failedOperation = 'install'
          await showUpdateFailure(await updates.install(ready, version, revision))
          return
        }
        if (kinds.every(kind => updates.state(kind).phase === 'idle')) {
          await ordinaryMessageBox({ type: 'info', title: locale.messages.updateCheckTitle,
            message: locale.messages.updateCurrent, detail: describeVersions(locale.messages.updateCurrentDetail) })
          return
        }
        const available = kinds.filter(kind => downloadable(updates.state(kind)))
        const kind = manual ? await chooseDownload(available) : available[0]
        if (kind === undefined) return
        const { version } = updates.state(kind)
        // A policy can start blocking while the choice is open.
        if (!isMandatory() && version !== undefined) {
          controller?.abort()
          failedOperation = 'download'
          await showUpdateFailure(await downloadUpdate(kind, version, revision))
        }
      } finally {
        controller?.abort()
        if (controller !== undefined) ordinaryDialogs.delete(controller)
        await progress
      }
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(finishPrompt)
    return promptOperation
  }
  const finishPrompt = (): void => { promptOperation = undefined; flushQueuedPolicyAuthentication() }

  /** 停止并重新启动当前的 Host；失败时恢复工作区，再说明原因。 */
  const restartCurrentHost = async (): Promise<void> => {
    try {
      await updates.restartHost(recoverStoppedHost)
    } catch (error) {
      if (isQuitting()) return
      await recoverStoppedHost()
      const details = error instanceof DesktopUpdatePreparationError ? error.technicalDetails : undefined
      await ordinaryMessageBox({ type: 'error', title: locale.messages.restartFailedTitle, message: locale.messages.restartFailed,
        technicalDetails: details ?? desktopErrorState(error).message })
    }
  }
  /**
   * 执行 `/restart`：应用最合适的更新，没有更新时重启 Host。会中断工作时先询问用户。
   * @returns 重启完成、转为等待空闲或用户取消后完成；与正在显示的更新提示合并。
   */
  const restartFromUser = (): Promise<void> => {
    if (isMandatory()) { mandatoryUI?.focus(); return Promise.resolve() }
    if (promptOperation !== undefined) { updateDialog.focus(); return promptOperation }
    let failedOperation: 'download' | 'install' = 'download'
    promptOperation = Promise.resolve().then(async () => {
      const target = updates.restartTarget
      if (target === undefined) { await restartCurrentHost(); return }
      const { kind, version } = target
      const revision = updates.revision
      if (!target.prepared) {
        void track('desktop_upgrade_click', {})
        updateJournal?.action('download-requested', kind)
        const state = await updates.download(kind, version, revision)
        if (state.phase !== 'ready' || isQuitting()) { await showUpdateFailure(state); return }
        await windowShown()
        if (isQuitting()) return
      }
      failedOperation = 'install'
      await showUpdateFailure(await updates.install(kind, version, revision, 'requested'))
    }).catch((error: unknown) => showUpdateFailure({ phase: 'error', failedOperation,
      message: desktopErrorState(error).message }))
      .finally(finishPrompt)
    return promptOperation
  }

  let authenticationOperation: Promise<DesktopPolicyState | undefined> | undefined
  const authenticatePolicy = () => {
    if (authenticationOperation !== undefined) { policyAuth?.focus(); updateDialog.focus() }
    authenticationOperation ??= runPolicyAuthentication().finally(() => { authenticationOperation = undefined })
    return authenticationOperation
  }
  const flushQueuedPolicyAuthentication = (): void => {
    if (!policyAuthenticationQueued || promptOperation !== undefined || authenticationOperation !== undefined
      || isMandatory() || quitting) return
    policyAuthenticationQueued = false
    void authenticatePolicy().catch((error: unknown) => { console.error(error) })
  }
  const queuePolicyAuthentication = (): void => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow) return
    if (authenticationOperation !== undefined) {
      policyAuth?.focus(); updateDialog.focus()
      return
    }
    policyAuthenticationQueued = true
    flushQueuedPolicyAuthentication()
  }
  const runPolicyAuthentication = async () => {
    if (!desktopSettings.updates.allowTestAuthPopupWindow
      || policyAuth === undefined || mandatoryPolicy === undefined || quitting) return undefined
    const parent = mandatoryUI?.confirmationWindow ?? currentDialogWindow()
    if (parent === undefined) return undefined
    const consent = await updateDialog.show(parent, { type: 'info', title: locale.messages.policyLoginTitle,
      message: locale.messages.policyLoginRequired, buttons: [locale.messages.policyLogin, locale.messages.later], cancelId: 1 })
    if (consent.response !== 0 || isQuitting()) return undefined
    const outcome = await policyAuth.login()
    if (isQuitting() || outcome === 'cancelled') return undefined
    if (outcome === 'failed') {
      await updateDialog.show(parent, { type: 'error', title: locale.messages.policyLoginTitle,
        message: locale.messages.policyLoginFailed, buttons: [locale.messages.updateAcknowledge], cancelId: 0 })
      return undefined
    }
    // Drain a pre-login request before asking the server to evaluate the new cookies.
    await mandatoryPolicy.check('login-return')
    if (isQuitting()) return undefined
    return mandatoryPolicy.check('login-return', true)
  }

  const checkPolicyManually = async (authentication: 'immediate' | 'deferred' = 'immediate') => {
    if (authenticationOperation !== undefined) return authenticatePolicy()
    const policy = await mandatoryPolicy?.check('manual', true)
    if (policy?.error !== 'authentication-required' || !desktopSettings.updates.allowTestAuthPopupWindow) return policy
    if (authentication === 'immediate') return authenticatePolicy()
    queuePolicyAuthentication()
    return policy
  }

  const automaticCheck = (): void => {
    if (!quitting) void mandatoryPolicy?.check('foreground-or-resume').catch((error: unknown) => { console.error(error) })
    if (!quitting) void updateSchedule.check().catch((error: unknown) => { console.error(error) })
  }
  powerMonitor.on('resume', automaticCheck)
  app.on('will-quit', () => {
    updateSchedule.dispose()
    powerMonitor.off('resume', automaticCheck)
    updates.dispose()
  })

  configureAboutPanel()
  // A custom application menu replaces Electron's default menu, so macOS needs
  // its standard menus and application hide commands declared explicitly.
  // Keep app.name stable: Electron derives its default userData directory from it.
  const darwin = process.platform === 'darwin'
  // A copy of Electron 44's macOS Edit menu that binds Paste and Match Style to Shift+Command+V
  // (#7782) and keeps Electron's Option+Shift+Command+V as a hidden alias.
  const macEditMenu = (messages: DesktopMessages): MenuItemConstructorOptions => ({ role: 'editMenu', submenu: [
    { role: 'undo' },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'pasteAndMatchStyle', accelerator: 'Shift+Command+V' },
    { role: 'pasteAndMatchStyle', accelerator: 'Option+Shift+Command+V', visible: false, acceleratorWorksWhenHidden: true },
    { role: 'delete' },
    { role: 'selectAll' },
    { type: 'separator' },
    { label: messages.substitutionsMenu, submenu: [
      { role: 'showSubstitutions' },
      { type: 'separator' },
      { role: 'toggleSmartQuotes' },
      { role: 'toggleSmartDashes' },
      { role: 'toggleTextReplacement' },
    ] },
    { label: messages.speechMenu, submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
  ] })
  const platformMenus = (): MenuItemConstructorOptions[] => darwin
    ? [shortcuts.fileMenu(currentDesktopLocale().messages), macEditMenu(currentDesktopLocale().messages), { role: 'windowMenu' }]
    : [{ role: 'editMenu' }]
  const hideCommands: MenuItemConstructorOptions[] = darwin
    ? [{ role: 'hide', label: currentDesktopLocale().messages.hideApplication },
      { role: 'hideOthers', label: currentDesktopLocale().messages.hideOtherApplications },
      { role: 'unhide', label: currentDesktopLocale().messages.showAllApplications }, { type: 'separator' }]
    : []
  const quitMenuItem = (): MenuItemConstructorOptions => {
    const { messages } = currentDesktopLocale()
    switch (process.platform) {
      case 'linux': return { role: 'quit', label: messages.quitApplication, accelerator: 'Ctrl+Q' }
      case 'darwin': return { role: 'quit', label: messages.quitApplication }
      case 'win32': return { role: 'quit', label: messages.exitApplication }
      default: return { role: 'quit' }
    }
  }
  const applicationItems = (): MenuItemConstructorOptions[] => [
    process.platform === 'win32' || process.platform === 'linux'
      ? { label: currentDesktopLocale().messages.aboutMenu,
        click: () => { void showAbout().catch((error: unknown) => { console.error(error) }) } }
      : { label: currentDesktopLocale().messages.aboutMenu, role: 'about' },
    { type: 'separator' },
    shortcuts.settingsMenuItem(currentDesktopLocale().messages.settingsMenu,
      enteredWorkspace && !isMandatory(), () => { focusPrimaryWindow() }),
    { type: 'separator' },
    { label: currentDesktopLocale().messages.checkUpdatesMenu, click: () => { void openUpdatePrompt() } },
    ...process.platform === 'darwin' || process.platform === 'win32'
      || (process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE && process.getuid?.() !== 0)
      ? [{ label: currentDesktopLocale().messages.cliCommandMenu, click: () => { void commandManager.show() } }] : [],
    { type: 'separator' },
    ...development ? [
      { label: currentDesktopLocale().messages.reloadPageMenu, role: 'reload' as const },
      { label: currentDesktopLocale().messages.restartAppHostMenu, click: () => {
        if (quitting) return
        app.relaunch({ args: relaunchArguments(process.argv) })
        quitWithoutConfirmation()
      } },
    ] : [],
    { role: 'toggleDevTools', label: currentDesktopLocale().messages.toggleDevToolsMenu },
    { type: 'separator' },
    ...hideCommands,
    quitMenuItem(),
  ]
  const devToolsF12Shortcut: MenuItemConstructorOptions = { role: 'toggleDevTools', visible: false, accelerator: 'F12' }
  const windowsDevToolsShortcuts: MenuItemConstructorOptions[] = [
    { role: 'toggleDevTools', visible: false },
    devToolsF12Shortcut,
  ]
  const refreshApplicationMenu = (): void => {
    const items = (): MenuItemConstructorOptions[] => {
      if (process.platform === 'win32') return windowsDevToolsShortcuts
      // The hidden Quit menu item registers Ctrl+Q for the custom Linux caption.
      if (process.platform === 'linux') return [...windowsDevToolsShortcuts, { ...quitMenuItem(), visible: false }]
      return [{
        label: darwin ? app.name : currentDesktopLocale().messages.application,
        submenu: [...applicationItems(), devToolsF12Shortcut],
      }, ...platformMenus()]
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(items()))
    tray?.relabel()
  }
  refreshApplicationMenu()
  const trayIconPath = development ? join(app.getAppPath(), 'resources', 'tray-windows.ico') : join(process.resourcesPath, 'tray.ico')
  const createDesktopTray = (): void => {
    // The tray is the way back to a hidden window; without it, relaunching the application still focuses it.
    try {
      tray = new DesktopTray({ iconPath: process.platform === 'linux' ? applicationIconPath : trayIconPath, locale: currentDesktopLocale,
        open: () => { focusPrimaryWindow() }, quit: () => { app.quit() } })
    } catch (error) { console.warn('desktop tray: unavailable', error) }
  }
  if (process.platform === 'win32' || (process.platform === 'linux' && desktopSettings.linuxTrayEnabled && await hasLinuxTrayHost())) createDesktopTray()
  const backgroundNotice = process.platform === 'win32'
    ? new DesktopBackgroundNotice({ markerPath: join(app.getPath('userData'), 'background-close-confirmed'),
      locale: () => locale, show: ordinaryMessageBox, focus: () => { updateDialog.focus() } })
    : undefined
  const quitConfirmation = new DesktopQuitConfirmation({
    locale: () => locale,
    inspect: () => backend.host?.inspectQuit(),
    show: (options) => {
      const owner = process.platform === 'linux' ? currentDialogWindow() : undefined
      if (owner && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized()) {
        return dialog.showMessageBox(owner, options)
      }
      return dialog.showMessageBox(options)
    },
    // macOS raises the open alert with the application; Electron exposes no handle to the Windows task
    // dialog, so a repeated request there only joins the open decision.
    focus: () => { if (process.platform === 'darwin') app.focus({ steal: true }) },
    // The task dialog draws its main icon at the system icon size; the multi-size ICO yields that
    // size directly, where the 1024 px PNG would be scaled down by GDI.
    ...(process.platform === 'win32' ? { icon: nativeImage.createFromPath(trayIconPath) } : {}),
    // Resize before GTK draws its 48 px message icon to avoid bilinear scaling from the full PNG.
    ...(process.platform === 'linux' ? { icon: nativeImage.createFromPath(applicationIconPath).resize({ width: 48, height: 48 }) } : {}),
  })

  if (process.platform === 'win32' || process.platform === 'linux') {
    ipcMain.handle(DESKTOP_IPC.windowsMenu, (event, name: unknown, x: unknown, y: unknown) => {
      assertDesktopSender(event, ['app'])
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('desktop menu: rejected sender')
      if ((name !== 'application' && name !== 'edit' && !(name === 'terminal' && process.platform === 'linux'))
        || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('desktop menu: invalid popup request')
      const window = mainWindow
      // Editor-owned history listens to key events rather than Chromium's native undo stack.
      const editItem = (label: string, keyCode: string, modifiers: Array<'control'>, accelerator?: string): MenuItemConstructorOptions => ({
        label,
        ...(accelerator === undefined ? {} : { accelerator }),
        click: () => {
          shortcuts.sendEditingKey(keyCode, modifiers)
        },
      })
      const { messages } = currentDesktopLocale()
      let items: MenuItemConstructorOptions[]
      if (name === 'application') items = applicationItems()
      else if (name === 'terminal') {
        // Synthetic editing keys can send control characters to the foreground process.
        items = [
          { role: 'copy', label: messages.copy },
          { role: 'paste', label: messages.paste },
          { label: messages.selectAll, click: () => { window.webContents.send(DESKTOP_IPC.terminalSelectAll) } },
        ]
      } else items = [
        editItem(messages.undo, 'Z', ['control'], 'Ctrl+Z'),
        editItem(messages.redo, 'Y', ['control'], 'Ctrl+Y'),
        { type: 'separator' },
        editItem(messages.cut, 'X', ['control'], 'Ctrl+X'),
        process.platform === 'linux'
          ? { role: 'copy', label: messages.copy, accelerator: 'Ctrl+C' }
          : editItem(messages.copy, 'C', ['control'], 'Ctrl+C'),
        editItem(messages.paste, 'V', ['control'], 'Ctrl+V'),
        editItem(messages.delete, 'Delete', []),
        { type: 'separator' },
        editItem(messages.selectAll, 'A', ['control'], 'Ctrl+A'),
      ]
      const zoom = mainWindow.webContents.getZoomFactor()
      return new Promise<void>((resolve) => {
        Menu.buildFromTemplate(items).popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve })
      })
    })
  }
  if (process.platform === 'win32') {
    ipcMain.on(DESKTOP_IPC.windowsAppearance, (event, color: unknown, symbolColor: unknown) => {
      if (mainWindow === undefined || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame) return
      if (!event.senderFrame.url.startsWith(`${SCHEME}://app/`)) return
      // Document lang starts as English before Host locale bootstrap; only localeChanged owns shell language.
      // Empty colors precede client stylesheet installation; only CSS color values cross IPC.
      const validColor = (value: unknown): value is string => typeof value === 'string'
        && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/iu.test(value)
      if (validColor(color) && validColor(symbolColor)) mainWindow.setTitleBarOverlay({ color, symbolColor })
    })
  }

  const hideMainWindow = (window: BrowserWindow): void => {
    if (process.platform === 'darwin' && window.isFullScreen()) {
      // Hiding a fullscreen window leaves an empty black space; leave fullscreen first.
      window.once('leave-full-screen', () => { if (!window.isDestroyed()) window.hide() })
      window.setFullScreen(false)
    } else {
      window.hide()
    }
  }
  const pendingLinuxCloses = new WeakMap<BrowserWindow, symbol>()
  const linuxCloseAllowed = (businessClose: () => boolean): boolean =>
    quitting || shellInstallerOwnsQuit || sessionEnding || recovery.active || businessClose()
  const dismissLinuxWindow = (window: BrowserWindow, businessClose: () => boolean): void => {
    if (linuxCloseAllowed(businessClose) || window.isDestroyed()) return
    if (updateDialog.isOpen) { updateDialog.focus(); return }
    if (!desktopSettings.linuxTrayEnabled) { window.minimize(); return }
    if (pendingLinuxCloses.has(window)) return
    const request = Symbol()
    pendingLinuxCloses.set(window, request)
    void (async () => {
      if (tray === undefined && await hasLinuxTrayHost()) {
        if (pendingLinuxCloses.get(window) !== request) return
        if (!linuxCloseAllowed(businessClose) && !window.isDestroyed()) createDesktopTray()
      }
      const registered = tray !== undefined && await hasLinuxTrayItem()
      if (pendingLinuxCloses.get(window) !== request) return
      pendingLinuxCloses.delete(window)
      if (linuxCloseAllowed(businessClose) || window.isDestroyed()) return
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      if (registered) window.hide()
      else window.minimize()
    })()
  }
  const bindLinuxClose = (window: BrowserWindow, businessClose: () => boolean): void => {
    window.on('close', (event) => {
      if (linuxCloseAllowed(businessClose)) return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      app.quit()
    })
    const caption = (event: Electron.IpcMainEvent, action: unknown): void => {
      if (linuxCloseAllowed(businessClose) || window.isDestroyed() || event.sender !== window.webContents
        || event.senderFrame !== window.webContents.mainFrame) return
      if (action === 'maximize' && window === mainWindow) {
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
        return
      }
      if (action === 'minimize') { window.minimize(); return }
      if (action === 'dismiss') dismissLinuxWindow(window, businessClose)
    }
    ipcMain.on(DESKTOP_IPC.linuxCaption, caption)
    window.once('closed', () => { ipcMain.removeListener(DESKTOP_IPC.linuxCaption, caption) })
  }
  const createMainWindow = (): BrowserWindow => {
    const window = createWindow(appPreload, false, true)
    mainWindow = window
    browserGuests.bind(window, (guest, name) => shortcuts.attachGuest(window, guest, name))
    shortcuts.attach(window)
    window.on('focus', automaticCheck)
    // Linux separates the caption button from compositor close requests.
    if (process.platform === 'linux') bindLinuxClose(window, () => false)
    else window.on('close', (event) => {
      if (quitting || shellInstallerOwnsQuit || sessionEnding) return
      event.preventDefault()
      if (updateDialog.isOpen) { updateDialog.focus(); return }
      const hide = (): void => {
        if (!quitting && !shellInstallerOwnsQuit && !sessionEnding && !window.isDestroyed()) hideMainWindow(window)
      }
      if (backgroundNotice === undefined) hide()
      else backgroundNotice.close(hide)
    })
    if (process.platform === 'win32') {
      // Shutdown, restart, and log-off must not wait on a confirmation. query-session-end is only a
      // question that another application can veto without any follow-up message, so it does not count.
      window.on('session-end', () => { sessionEnding = true })
    } else {
      // The macOS power-off notification arrives before the terminate request; a cancelled shutdown
      // leaves the process running, and user attention on the window shows the session continues.
      window.on('focus', () => { sessionEnding = false })
      window.on('show', () => { sessionEnding = false })
    }
    window.on('closed', () => {
      if (mainWindow !== window) return
      mainWindow = undefined
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
    })
    window.webContents.on('before-input-event', (_event, input) => { if (input.type === 'keyDown') lastTyped = performance.now() })
    window.webContents.on('console-message', (details) => {
      if (details.level !== 'error') return
      rendererConsole.push(`${details.sourceId}:${String(details.lineNumber)} ${details.message}`)
    })
    window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && !quitting && !window.isDestroyed()) {
        reportFatal(new Error(`Desktop page failed to load: ${url} (${String(code)}: ${description})`), 'renderer')
      }
    })
    window.webContents.on('preload-error', (_event, _path, error) => {
      if (!quitting && !window.isDestroyed()) reportFatal(error, 'renderer')
    })
    // Only a committed cross-document navigation replaces the document; cancelled, intercepted, and same-document
    // navigations keep its textures.
    window.webContents.on('did-navigate', () => {
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup after navigation failed', error) })
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      void textures.reset().catch((error: unknown) => { console.error('Shared texture cleanup failed', error) })
      navigation = undefined
      if (!quitting && !window.isDestroyed() && details.reason !== 'clean-exit') {
        reportFatal(new Error(`Desktop renderer exited: ${details.reason}`), 'renderer')
      }
    })
    return window
  }
  const enterWorkspace = async ({ activate = true }: { activate?: boolean } = {}): Promise<void> => {
    if (quitting) return
    const window = mainWindow ?? createMainWindow()
    await navigateMain(applicationUrl)
    if (isQuitting() || recovery.active || window.isDestroyed()) return
    if (process.platform === 'win32') window.setBackgroundColor(chromeFallbackFill())
    // A window already on screen stays where the user left it: hidden, minimized, or behind another application.
    if (showsLoading) showsLoading = false
    else if (activate) window.show()
    else window.showInactive()
    const wasInWorkspace = enteredWorkspace
    enteredWorkspace = true
    recordWorkspaceStartup(true)
    if (!wasInWorkspace) refreshApplicationMenu()
    if (welcomeWindow !== undefined) {
      welcomeWindow.close()
      window.webContents.send(DESKTOP_IPC.enterWorkspace)
    }
    welcomeWindow = undefined
    if (raiseAfterUpdate) {
      raiseAfterUpdate = false
      window.moveTop()
      window.focus()
    }
    if (activate && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
      window.webContents.openDevTools({ mode: 'detach' })
    }
  }
  let openingWelcome: Promise<void> | undefined
  const showWelcome = (): Promise<void> => {
    if (quitting) return Promise.resolve()
    showsLoading = false
    recordWorkspaceStartup(false)
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) {
      if (!welcomeWindow.isVisible()) void track('auth_page_view', {})
      welcomeWindow.show()
      welcomeWindow.focus()
      return Promise.resolve()
    }
    openingWelcome ??= (async () => {
      welcomeWindow = await openWelcomeWindow(locale, {
        analytics: track,
        analyticsEnabled: () => Promise.resolve(analyticsEnabled),
        takeNotice: () => {
          const notice = pendingWelcomeNotice
          pendingWelcomeNotice = undefined
          return Promise.resolve(notice)
        },
        startSignIn: async () => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.start(desktopClientMetadata(locale.id))
        },
        cancelSignIn: async (id) => {
          if (welcomeBackend === undefined) throw new Error('desktop welcome: backend unavailable')
          return welcomeBackend.account.cancel(id)
        },
        copySignInLink: async (id) => {
          const state = await welcomeBackend?.account.state()
          if (state?.attempt?.id !== id || state.attempt.phase !== 'waiting-browser' || state.attempt.authorizeUrl === undefined) {
            throw new Error('desktop welcome: login link is unavailable')
          }
          await clipboard.writeText(platformLoginUrl(state.attempt.authorizeUrl))
        },
        saveApiKey: async (apiKey) => {
          if (backend.host === undefined || welcomeBackend === undefined) return { ok: false }
          const saved = await welcomeBackend.save(apiKey)
          if (!saved.ok) return saved
          await enterWorkspace()
          return { ok: true }
        },
        skip: enterWorkspace,
      })
      const window = welcomeWindow
      if (process.platform === 'linux') bindLinuxClose(window, () => enteredWorkspace)
      window.once('closed', () => {
        void welcomeBackend?.account.state().then((state) => {
          if (state.attempt !== null && !enteredWorkspace) return welcomeBackend?.account.cancel(state.attempt.id)
          return undefined
        }).catch(() => undefined)
      })
      window.once('closed', () => {
        if (welcomeWindow === window) welcomeWindow = undefined
        if (enteredWorkspace || recovery.active || (process.platform === 'linux' && (quitting || shellInstallerOwnsQuit || sessionEnding))) return
        // Nothing runs before the workspace opens. macOS keeps the Dock convention and drops the
        // unused main window so the next activation rebuilds the welcome; elsewhere the close quits.
        if (process.platform === 'darwin') mainWindow?.destroy()
        else app.quit()
      })
      if (isQuitting() || recovery.active || enteredWorkspace) window.close()
      else mainWindow?.hide()
    })().finally(() => { openingWelcome = undefined })
    return openingWelcome
  }
  const openInitialWindow = async (): Promise<void> => {
    if (quitting || recovery.active) return
    const state = await readWelcomeState()
    if (isQuitting() || backend.state.phase !== 'ready') return
    nativeTheme.themeSource = state.themePreference
    locale = resolveDesktopStartupLocale(state.localePreference, systemLanguages)
    writeDesktopLocaleCache(app.getPath('userData'), locale.id)
    windowsLanguage = locale.id
    refreshApplicationMenu()
    if (!enteredWorkspace && needsWelcome({ loggedIn: state.loggedIn, hasApiKey: state.hasApiKey })) {
      // A later login must retain its own activation policy instead of replaying startup focus.
      raiseAfterUpdate = false
      await showWelcome()
    } else {
      await enterWorkspace()
    }
  }
  if (process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE) {
    appImageWork = appImageWork.then(async () => {
      if (process.env.APPIMAGE) await installLinuxAppImageEntry(appImageDataHome(), process.env.APPIMAGE, process.resourcesPath)
    }).catch((error: unknown) => {
      console.warn('Could not register the Linux AppImage desktop entry. Check desktop-file-utils (update-desktop-database) and XDG data directory permissions.', error)
    })
    await appImageWork
  } else if (app.isPackaged || process.env.DSH_DESKTOP_DEV_APP === '1') app.setAsDefaultProtocolClient('dsh')

  focusPrimaryWindow = (secondLaunch = false) => {
    if (quitting) {
      openAgainAfterQuit = true
      return
    }
    if (isMandatory()) {
      if (mainWindow) pendingLinuxCloses.delete(mainWindow)
      mandatoryUI?.focus()
      return
    }
    const window = welcomeWindow ?? mainWindow
    if (window === undefined || window.isDestroyed()) {
      try { createMainWindow() } catch (error) { reportFatal(error, 'main'); return }
      void (backend.state.phase === 'ready' ? openInitialWindow() : navigateMain(applicationUrl)).catch((error: unknown) => { reportFatal(error, 'main') })
      return
    }
    // Startup and sign-out select the visible window before activation may reveal the workspace.
    if (window === mainWindow && !enteredWorkspace && !showsLoading) return
    pendingLinuxCloses.delete(window)
    if (window.isMinimized()) window.restore()
    else if (secondLaunch && process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'wayland'
      && window.isVisible() && !window.isFocused()) {
      // On Ubuntu Wayland, Electron 44.11.5 reports "wayland" here even without an explicit platform flag.
      // A compositor-minimized Wayland surface can still report isMinimized() === false.
      window.hide()
    }
    window.show()
    window.focus()
  }

  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (url === 'dsh://open' || url === 'dsh://open/') focusPrimaryWindow()
  })

  app.on('activate', (_event, hasVisibleWindows) => {
    if (!hasVisibleWindows) focusPrimaryWindow()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { sessionEnding = true })
  const finishQuit = (): void => {
    quitting = true
    shuttingDown = true
    updateJournal?.action('quit-requested')
    quitConfirmation.dispose()
    backgroundNotice?.dispose()
    tray?.dispose()
    stopAccount?.()
    if (welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) welcomeWindow.hide()
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.hide()
    updateSchedule.dispose()
    updateDialog.dispose()
    mandatoryUI?.dispose()
    void Promise.all([stopOperationReports(), Promise.resolve(mandatoryPolicy?.dispose()).then(() => policyAuth?.dispose()),
      closeBackend().then(async () => { await operationJournal?.drain(500) }, async (error: unknown) => {
        await operationJournal?.drain(500)
        throw error
      }),
      platformView.dispose(),
      disposeFileDrag(),
    ].map(cleanup => cleanup.catch((error: unknown) => { console.error(error) })))
      .then(() => {
        if (openAgainAfterQuit && !sessionEnding) {
          // An AppImage's own executable is unmounted when this process exits.
          const execPath = process.env.APPIMAGE
          app.relaunch({ args: relaunchArguments(process.argv), ...execPath === undefined ? {} : { execPath } })
        }
        app.quit()
      })
  }
  if (nativeInstallerClaimsQuit) {
    // Squirrel 在关闭窗口之前发出此事件。用户已经选择普通退出时，保留的工作仍随应用结束。
    // 其他平台的 electron-updater 会模拟同名事件，它不能说明安装程序已经启动。
    autoUpdater.on('before-quit-for-update', () => {
      if (awaitingNativeInstall && !quitting) shellInstallerOwnsQuit = true
    })
  }
  app.on('before-quit', (event) => {
    if (shellInstallerOwnsQuit) {
      shuttingDown = true
      quitConfirmation.dispose()
      backgroundNotice?.dispose()
      updateJournal?.action('quit-requested')
      tray?.dispose()
      updateDialog.dispose()
      mandatoryUI?.dispose()
      // Installation preparation already awaited Platform storage cleanup.
      void platformView.dispose().catch((error: unknown) => { console.error(error) })
      return
    }
    if (quitting) return
    event.preventDefault()
    if (skipQuitConfirmation || sessionEnding) { finishQuit(); return }
    if (ignoreInstallerQuit) { ignoreInstallerQuit = false; return }
    void quitConfirmation.confirm().then((approved) => {
      if (quitting || shellInstallerOwnsQuit) return
      if (approved) { finishQuit(); return }
      // Keep a live Linux welcome window hidden or minimized when a tray quit is cancelled.
      if (process.platform === 'linux' && welcomeWindow !== undefined && !welcomeWindow.isDestroyed()) return
      if (!enteredWorkspace && !recovery.active) void showWelcome().catch((error: unknown) => { reportFatal(error, 'main') })
    }).catch((error: unknown) => { console.error(error); if (!quitting && !shellInstallerOwnsQuit) finishQuit() })
  })

  mainWindow = createMainWindow()
  if (workspaceStartup !== undefined) {
    const window = mainWindow
    // The last launch opened the workspace, so this one shows its loading page instead of nothing until the Host is ready.
    window.once('ready-to-show', () => {
      if (isQuitting() || recovery.active || window.isDestroyed() || backend.state.phase !== 'starting') return
      showsLoading = true
      window.show()
    })
  }
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop policy: invalid application manifest')
  const developmentPolicy = app.isPackaged ? undefined : process.env.DSH_DESKTOP_MANDATORY_UPDATE_CONFIG
  const policyInput: unknown = app.isPackaged
    ? ('dshMandatoryUpdatePolicy' in manifest ? manifest.dshMandatoryUpdatePolicy : undefined)
    : developmentPolicy === undefined ? undefined : JSON.parse(developmentPolicy) as unknown
  const policyConfig = resolveDesktopPolicyConfig(policyInput, !app.isPackaged)
  if (policyConfig !== undefined) {
    if (policyConfig.authentication === 'feishu-test') {
      policyAuth = new DesktopPolicyTestAuth(policyConfig.origin, policyConfig.allowedAuthOrigins, locale,
        () => mandatoryUI?.confirmationWindow ?? currentDialogWindow(),
        (event) => { console.info(`desktop policy authentication: ${event}`); updateJournal?.action(`policy-login-${event}`) })
    }
    if ((process.platform !== 'win32' && process.platform !== 'darwin' && process.platform !== 'linux') || (process.arch !== 'x64' && process.arch !== 'arm64')) throw new Error('desktop policy: unsupported platform')
    let wasBlocking = false
    mandatoryPolicy = new DesktopMandatoryUpdatePolicy(policyConfig, {
      platform: process.platform, arch: process.arch,
      get channel() { return updates.selectedChannel },
      bundledDshVersion: readBundledDshVersion(),
    }, (state) => {
      if (state.error !== 'authentication-required') policyAuthenticationQueued = false
      if (state.blocking) {
        for (const controller of ordinaryDialogs) controller.abort()
        if (!wasBlocking) updateDialog.cancel()
      }
      mandatoryUI?.sync()
      if (state.blocking && !wasBlocking) void updateSchedule.check(false, true).catch((error: unknown) => { console.error(error) })
      if (state.blocking !== wasBlocking) {
        wasBlocking = state.blocking
        refreshApplicationMenu()
      }
    }, policyAuth?.request, () => desktopClientMetadata(locale.id))
    const policy = mandatoryPolicy
    mandatoryUI = new DesktopMandatoryUpdateWindow({
      overlays: updateOverlays,
      preload: fileURLToPath(new URL('./preload-mandatory.cjs', import.meta.url)), locale,
      allowedPageOrigins: policyConfig.allowedPageOrigins, parent: () => mainWindow,
      policy: () => policy.state, update: () => updates.state(updates.mandatoryKind),
      refresh: async () => {
        if (channelState?.error !== undefined) await showConfigurationError()
        if (channelState?.error === undefined) await Promise.all([checkPolicyManually(), updateSchedule.check(true)])
      },
      download: version => downloadUpdate(updates.mandatoryKind, version),
      install: version => updates.install(updates.mandatoryKind, version),
    })
    void mandatoryPolicy.check('launch').then((state) => {
      if (app.isPackaged && state.error === 'authentication-required' && !isQuitting()) queuePolicyAuthentication()
    }).catch((error: unknown) => { console.error(error) })
  }
  automaticCheck()
  await reconcileBackend().catch(() => undefined)
  // Window lifecycle callbacks run while backend startup is pending.
  if (isQuitting()) return
  const window = currentMainWindow()
  if (window !== undefined && development && process.env.DSH_DESKTOP_OPEN_DEVTOOLS !== '0') {
    window.webContents.openDevTools({ mode: 'detach' })
  }
  for (const kind of updateKinds()) publishUpdate(updates.state(kind), kind)
}

const launchIdentity = process.platform === 'linux' && app.isPackaged && process.env.APPIMAGE
  ? { appImagePath: process.env.APPIMAGE, appVersion: app.getVersion() } : undefined
const ownsDesktopInstance = claimDesktopSingleInstance(app, (data) => {
  if (!launchIdentity || !data || !canMoveImage()) {
    focusPrimaryWindow(true)
    return
  }
  appImageWork = appImageWork.then(async () => {
    await adoptMovedAppImage(appImageDataHome(), launchIdentity.appVersion, data, process.env)
  }).catch((error: unknown) => {
    console.warn('Could not update the moved AppImage path.', error)
  })
  void appImageWork.then(() => { focusPrimaryWindow(true) })
}, launchIdentity)

if (ownsDesktopInstance) void app.whenReady().then(main).catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error)
  const diagnosticFile = process.env.DSH_DESKTOP_DIAGNOSTIC_FILE
  if (diagnosticFile !== undefined) {
    await writeFile(diagnosticFile, `${error instanceof Error ? error.stack ?? message : message}\n`).catch(() => undefined)
  }
  reportFatal(error, 'main')
}).catch(async (error: unknown) => {
  console.error(error)
  shuttingDown = true
  await stopOperationReports()
  app.exit(1)
})
