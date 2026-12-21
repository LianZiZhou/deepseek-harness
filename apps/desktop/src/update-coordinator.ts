/** 桌面更新按版本暂存，只有兼容的运行时补丁允许在空闲时自动应用。 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater, type ProgressInfo, type UpdateInfo, type UpdateCheckResult } from 'electron-updater'
import { gt, valid } from 'semver'
import type { DesktopRuntimePolicy, DesktopUpdateState } from './ipc.ts'
import { DesktopUpdateHttpExecutor } from './updates/electron-updater/http-executor.ts'
import { installDesktopUpdateProvider } from './updates/electron-updater/provider.ts'
import { DesktopUpdatePreparationError, downloadFailureDetails } from './update-error.ts'
import type { DesktopUpdateChannel } from './update-channel.ts'
import type { DesktopUpdateConfigVersion } from './update-settings.ts'
import { selectUpdateChannel } from './updates/electron-updater/channel.ts'
import { discardDesktopUpdate } from './updates/electron-updater/discard.ts'
import type { DesktopRuntimeOffer } from './runtime-update.ts'

const { autoUpdater } = electronUpdater

/** How a confirmed update replaces the running version. */
export type DesktopUpdateMode = 'installer' | 'runtime'

/** Runtime-only update path that replaces the dsh runtime of a compatible shell without reinstalling. */
export interface DesktopRuntimeUpdatePath {
  /** 仅支持独立补丁的发行渠道提供自动化策略。 */
  readonly automation?: {
    policy(): DesktopRuntimePolicy
    busy(): Promise<boolean>
  }
  /**
   * Read the runtime offer of a checked release for the installed version.
   * @param info - Feed release returned by the updater check.
   * @returns The offer, or undefined when this installation needs the platform installer.
   */
  offer(info: UpdateInfo): DesktopRuntimeOffer | undefined
  /**
   * Download and stage the offered runtime without activating it.
   * @param offer - Offer returned by {@link offer} for the release being downloaded.
   * @param onProgress - Receives download progress from 0 to 100.
   * @param signal - Aborted when the selected release changes.
   */
  prepare(offer: DesktopRuntimeOffer, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void>
  /**
   * Activate the staged runtime after `beforeRestart('runtime')` stopped the Host, and start the Host from it.
   * On failure the previous runtime stays selected and the Host stays stopped for the caller's recovery.
   * @param version - Staged release version.
   */
  apply(version: string): Promise<void>
}

/** Owns one updater target until its download and installation settle. */
export class DesktopUpdateCoordinator {
  private current: DesktopUpdateState = { phase: 'idle' }
  private release: { kind: 'none' } | { kind: 'checked' | 'downloaded' | 'handed-off'; version: string } = { kind: 'none' }
  private disposed = false
  private generation = 0
  private switching = 0
  private downloadGeneration = 0
  private switchTail: Promise<void> = Promise.resolve()
  private cancellation: UpdateCheckResult['cancellationToken']
  private configurationError: 'startup' | 'cleanup' | undefined
  private checkOperation: Promise<DesktopUpdateState> | undefined
  private downloadOperation: Promise<DesktopUpdateState> | undefined
  private installOperation: Promise<DesktopUpdateState> | undefined
  private runtimeOffer: DesktopRuntimeOffer | undefined
  private runtimePrepared: string | undefined
  private installerVersion: string | undefined
  private runtimeAbort: AbortController | undefined
  private idleRetry: ReturnType<typeof setTimeout> | undefined

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.downloadGeneration !== this.generation || this.downloadOperation === undefined || this.downloaded) return
    const percent = Math.min(100, Math.max(0, progress.percent))
    this.setState({ phase: percent >= 100 ? 'verifying' : 'downloading', ...this.target(), percent })
  }

  private readonly onDownloaded = (info: UpdateInfo): void => {
    if (this.downloadGeneration !== this.generation || this.downloadOperation === undefined || info.version !== this.candidate) return
    this.release = { kind: 'downloaded', version: info.version }
  }

  private readonly onError = (error: Error): void => {
    // Check/download promises own their failures. Installation can fail after quitAndInstall returns.
    if (this.current.phase === 'installing') {
      this.setState(this.failure(error, 'install'))
    }
  }

  /**
   * @param publish - Receives observable states for every Desktop window.
   * @param beforeRestart - Completes task authorization, admission locking, and owned-process shutdown for the
   *   given replacement mode; `runtime` keeps the application running.
   * @param updater - Process-owned Electron updater, replaceable at the network/platform test boundary.
   * @param enabled - Whether this process has a packaged update source.
   * @param currentVersion - Actual installed application version.
   * @param downloadResult - Once per completed download attempt, including platform preparation failures.
   * @param channel - Initial runtime channel; omitted test/local callers retain nightly.
   * @param discard - Clears settled library targets and platform resources before another channel is used.
   * @param feedState - Samples current settings config generation, unlock status, and bundled dsh version for feed headers.
   * @param runtime - Runtime-only update path; omitted always uses the platform installer.
   */
  constructor(
    private readonly publish: (state: DesktopUpdateState) => DesktopUpdateState,
    private readonly beforeRestart: (mode: DesktopUpdateMode, authorization?: 'automatic') => Promise<boolean>,
    private readonly updater: AppUpdater = autoUpdater,
    private readonly enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    private readonly currentVersion: () => string = () => app.getVersion(),
    private readonly downloadResult?: (success: boolean, reason?: string) => void,
    private channel: DesktopUpdateChannel = 'nightly',
    private readonly discard: (updater: AppUpdater) => Promise<void> = discardDesktopUpdate,
    private readonly feedState?: () => {
      readonly configVersion: DesktopUpdateConfigVersion
      readonly unlocked: boolean
      readonly bundledDshVersion?: string
    },
    private readonly runtime?: DesktopRuntimeUpdatePath,
  ) {
    if (updater === autoUpdater) {
      // electron-updater omits this internal transport property from its public declarations.
      // Real-Electron qualification exercises the pinned dependency integration.
      const transportOwner = updater as AppUpdater & { httpExecutor: DesktopUpdateHttpExecutor }
      transportOwner.httpExecutor = new DesktopUpdateHttpExecutor(
        Number(process.env.DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS ?? 60_000),
        (authInfo, callback) => { updater.emit('login', authInfo, callback) },
      )
      installDesktopUpdateProvider(updater, () => {
        const state = this.feedState?.()
        const clientVersion = this.currentVersion()
        return {
          configVersion: state?.configVersion ?? '0',
          channel: this.channel,
          channelSource: state?.unlocked === true ? 'explicit' : 'default',
          clientVersion,
          bundledDshVersion: state?.bundledDshVersion ?? clientVersion,
        }
      })
    }
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    selectUpdateChannel(this.updater, channel)
    this.updater.on('download-progress', this.onProgress)
    this.updater.on('update-downloaded', this.onDownloaded)
    this.updater.on('error', this.onError)
  }

  /** Latest observable state; complete download identity remains main-process-owned. */
  get state(): DesktopUpdateState { return this.current }

  /** Reason ordinary updates are suspended, independently of the last operation result. */
  get configurationFailure(): 'startup' | 'cleanup' | undefined { return this.configurationError }

  /** Selected runtime channel, including while a new feed is being checked. */
  get selectedChannel(): DesktopUpdateChannel { return this.channel }

  /** Revision captured by confirmations so channel changes invalidate old user actions. */
  get revision(): number { return this.generation }

  /**
   * Suspend ordinary updates when settings or previous-target cleanup are invalid.
   * @param detail - File path and safe diagnostic, without document contents.
   * @param reason - Startup validation or retirement of a previous target.
   */
  suspendConfiguration(detail: string, reason: 'startup' | 'cleanup' = 'startup'): void {
    this.generation++
    this.configurationError = reason
    this.setState({ phase: 'error', failedOperation: 'configuration', message: detail })
  }

  /**
   * Persist a UI choice, retire the old target, and check the selected feed.
   * Accepted choices serialize; installation cannot start while any choice is pending.
   * Persistence failure leaves the previous channel and target intact. Cleanup failure
   * suspends updates until another explicit switch successfully retires the target.
   * @param channel - Validated UI choice.
   * @param persist - Atomic settings save; rejects before a choice is applied on failure.
   * @returns Whether the selection changed; healthy repeated choices preserve the current operation.
   */
  switchChannel(
    channel: DesktopUpdateChannel,
    persist: () => Promise<void>,
  ): Promise<'applied' | 'unchanged'> {
    this.assertLive()
    if (this.installOperation !== undefined || this.current.phase === 'installing' || this.release.kind === 'handed-off') {
      return Promise.reject(new Error('desktop update: installation is in progress'))
    }
    this.switching++
    const operation = this.switchTail.then(async () => {
      this.assertLive()
      if (channel === this.channel && this.configurationError === undefined) return 'unchanged' as const
      await persist()
      this.generation++
      clearTimeout(this.idleRetry)
      this.cancellation?.cancel()
      this.runtimeAbort?.abort()
      await Promise.allSettled([this.checkOperation, this.downloadOperation])
      this.assertLive()
      this.release = { kind: 'none' }
      this.runtimeOffer = undefined
      this.runtimePrepared = undefined
      this.cancellation = undefined
      try { await this.discard(this.updater) } catch (error) {
        this.suspendConfiguration('desktop update: could not retire the previous update', 'cleanup')
        throw error
      }
      this.channel = channel
      selectUpdateChannel(this.updater, channel)
      this.configurationError = undefined
      this.setState({ phase: 'checking' })
      const result = await this.doCheck()
      if (result.phase === 'error') this.setState(result)
      return 'applied' as const
    }).finally(() => { this.switching-- })
    this.switchTail = operation.then(() => {}).catch(() => { /* The caller reports this selection's failure; later choices may retry. */ })
    return operation
  }

  /**
   * 合并并发检查。定时检查只允许按当前策略下载兼容补丁。
   * @param manual - Whether a failed check must remain visible in the status indicator.
   * @returns The check result, including a silent automatic failure when applicable.
   */
  async check(manual = false): Promise<DesktopUpdateState> {
    this.assertLive()
    if (this.configurationError !== undefined || this.switching > 0
      || this.downloadOperation !== undefined || this.installOperation !== undefined || this.downloaded) return this.current
    if (!manual && this.current.phase === 'error' && this.current.failedOperation === 'download' && !this.runtimeOffer) return this.current
    const generation = this.generation
    this.checkOperation ??= Promise.resolve().then(() => this.doCheck())
      .finally(() => { this.checkOperation = undefined })
    const result = await this.checkOperation
    if (generation !== this.generation) return this.current
    if (manual && result.phase === 'error') this.setState(result)
    if (!manual && result.runtime === 'available') return this.resumeRuntime()
    return result
  }

  /**
   * 根据最新偏好继续处理兼容补丁。定时检查、偏好变化和忙碌重试共用一次操作。
   * @returns 最新的更新状态。
   */
  async resumeRuntime(): Promise<DesktopUpdateState> {
    const automation = this.runtime?.automation
    if (!automation || this.disposed || this.configurationError !== undefined || this.switching > 0
      || this.installOperation !== undefined || this.downloadOperation !== undefined) return this.current
    const revision = this.generation
    const version = this.candidate
    if (version === undefined) return this.current
    if (this.current.runtime === 'available' && automation.policy() !== 'manual') {
      await this.download(version, revision, 'automatic')
    }
    if (!this.canActivate(version, revision)) return this.current
    if (automation.policy() !== 'automatic') {
      clearTimeout(this.idleRetry)
      if (this.current.runtime === 'waiting') this.setState({ phase: 'ready', runtime: 'ready', version })
      return this.current
    }
    const target = this.current
    let busy: boolean
    try { busy = await automation.busy() } catch (error) {
      console.warn('desktop runtime update: could not inspect activity', error)
      busy = true
    }
    if (target !== this.current || !this.canActivate(version, revision) || automation.policy() !== 'automatic') return this.current
    if (busy) return this.waitForIdle(version)
    return this.install(version, revision, 'automatic')
  }

  private canActivate(version: string, revision: number): boolean {
    return !this.disposed && revision === this.generation && this.switching === 0 && this.installOperation === undefined
      && this.current.phase === 'ready' && this.runtimePrepared === version
  }

  private waitForIdle(version: string): DesktopUpdateState {
    clearTimeout(this.idleRetry)
    this.idleRetry = setTimeout(() => {
      void this.resumeRuntime().catch((error: unknown) => { console.error(error) })
    }, 10_000)
    return this.current.runtime === 'waiting' ? this.current : this.setState({ phase: 'ready', runtime: 'waiting', version })
  }

  /**
   * @param version - Version shown in the user's download confirmation.
   * @param revision - Revision captured by the download confirmation; omitted uses the current target.
   * @param authorization - 自动下载只能沿用本次检查确认的补丁与当前策略。
   * @returns Download readiness or failure, without authorizing installation.
   */
  async download(version: string, revision = this.generation, authorization?: 'automatic'): Promise<DesktopUpdateState> {
    this.assertLive()
    if (revision !== this.generation || this.configurationError !== undefined || this.switching > 0) return this.current
    if (this.downloaded || this.installOperation !== undefined) return this.current
    const generation = this.generation
    this.downloadGeneration = generation
    this.downloadOperation ??= Promise.resolve().then(async () => {
      const checked = await this.checkOperation
      if (generation !== this.generation) return this.current
      this.assertLive()
      if (authorization === 'automatic' && (checked?.phase === 'error' || this.switching > 0 || this.runtimeOffer?.version !== version
        || !this.runtime?.automation || this.runtime.automation.policy() === 'manual')) return this.current
      if (this.candidate === undefined) throw new Error('desktop update: no checked update is available')
      if (version !== this.candidate) throw new Error('desktop update: download confirmation is stale')
      this.setState({ phase: 'downloading', version, percent: 0 })
      try {
        const runtime = await this.prepareRuntime(version, generation)
        if (runtime === 'stale') return this.current
        if (runtime === 'staged') {
          this.downloadResult?.(true)
          return this.setState({ phase: 'ready', version })
        }
        await this.updater.downloadUpdate(this.cancellation)
        if (generation !== this.generation || this.disposed) return this.current
        if (!this.downloaded) throw new Error('desktop update: platform preparation did not report readiness')
        this.downloadResult?.(true)
        return this.setState({ phase: 'ready', version })
      } catch (error) {
        if (generation !== this.generation || this.disposed) return this.current
        this.release = { kind: 'checked', version }
        this.downloadResult?.(false, error instanceof DesktopUpdatePreparationError ? error.kind : 'download_failed')
        return this.setState(this.failure(error, 'download', authorization))
      }
    }).finally(() => { this.downloadOperation = undefined })
    return this.downloadOperation
  }

  /**
   * 仅兼容补丁允许空闲自动安装，其他更新始终需要用户确认。
   * @param authorization - 自动模式还须在锁定任务后重新核实空闲状态。
   * @param version - Exact version displayed in the confirmation, never a renderer-selected URL.
   * @param revision - Revision captured when the confirmation began; omitted uses the current target.
   * @returns Installation handoff or a recoverable preparation error.
   */
  async install(version: string, revision = this.generation, authorization?: 'automatic'): Promise<DesktopUpdateState> {
    this.assertLive()
    if (revision !== this.generation) return this.current
    if (authorization === 'automatic' && (this.runtimePrepared !== version || this.runtime?.automation?.policy() !== 'automatic')) return this.current
    if (this.configurationError !== undefined || this.switching > 0) throw new Error('desktop update: channel selection is not ready')
    if (!this.downloaded || this.downloadOperation !== undefined || version !== this.candidate) throw new Error('desktop update: confirmed target is not ready')
    const waiting = this.current.runtime === 'waiting'
    clearTimeout(this.idleRetry)
    this.installOperation ??= Promise.resolve().then(async () => {
      this.setState({ phase: 'installing', version })
      try {
        const mode: DesktopUpdateMode = this.runtimePrepared === version ? 'runtime' : 'installer'
        const approved = authorization === 'automatic' ? await this.beforeRestart(mode, authorization) : await this.beforeRestart(mode)
        if (!approved) {
          if ((waiting || authorization === 'automatic') && !this.disposed && this.runtime?.automation?.policy() === 'automatic') {
            return this.waitForIdle(version)
          }
          return this.setState({ phase: 'ready', version })
        }
        this.assertLive()
        if (mode === 'runtime') {
          await (this.runtime as DesktopRuntimeUpdatePath).apply(version)
          this.release = { kind: 'none' }
          this.runtimeOffer = undefined
          this.runtimePrepared = undefined
          return this.setState({ phase: 'idle' })
        }
        this.release = { kind: 'handed-off', version }
        this.updater.quitAndInstall(true, true)
        return this.current
      } catch (error) {
        if (this.current.phase === 'error' && this.current.failedOperation === 'install') return this.current
        return this.setState(this.failure(error, 'install', authorization))
      }
    }).finally(() => { this.installOperation = undefined })
    return this.installOperation
  }

  /** Remove owned listeners and prevent pending library operations from publishing into closed UI. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.idleRetry)
    this.runtimeAbort?.abort()
    this.updater.off('download-progress', this.onProgress)
    this.updater.off('update-downloaded', this.onDownloaded)
    // Pending updater promises can still emit EventEmitter errors during shutdown.
    void Promise.allSettled([this.checkOperation, this.downloadOperation, this.installOperation, this.switchTail])
      .then(() => { this.updater.off('error', this.onError) })
  }

  /**
   * Stage the runtime offer of the release being downloaded.
   * @returns `staged` when the runtime is ready, `installer` to download the platform installer instead, or `stale`
   *   when the selected release changed meanwhile.
   */
  private async prepareRuntime(version: string, generation: number): Promise<'staged' | 'installer' | 'stale'> {
    const offer = this.runtimeOffer
    if (this.runtime === undefined || offer === undefined || offer.version !== version) return 'installer'
    const abort = new AbortController()
    this.runtimeAbort = abort
    try {
      await this.runtime.prepare(offer, (percent) => {
        if (generation === this.generation && !this.disposed) {
          this.setState({ phase: percent >= 100 ? 'verifying' : 'downloading', version, percent: Math.min(100, Math.max(0, percent)) })
        }
      }, abort.signal)
    } catch (error) {
      if (abort.signal.aborted || generation !== this.generation || this.disposed) return 'stale'
      // 独立补丁与安装包版本不同，自动下载也不能替用户授权整包下载。
      if (this.runtime.automation !== undefined || offer.version !== this.installerVersion) throw error
      // The platform installer remains a complete update, so a failed runtime download falls back to it.
      console.warn('desktop update: runtime update failed; downloading the installer instead', error)
      this.runtimeOffer = undefined
      this.setState({ phase: 'downloading', version, percent: 0 })
      return 'installer'
    } finally {
      if (this.runtimeAbort === abort) this.runtimeAbort = undefined
    }
    if (generation !== this.generation || this.disposed) return 'stale'
    this.release = { kind: 'downloaded', version }
    this.runtimePrepared = version
    return 'staged'
  }

  private get candidate(): string | undefined { return this.release.kind === 'none' ? undefined : this.release.version }

  private get downloaded(): boolean { return this.release.kind === 'downloaded' || this.release.kind === 'handed-off' }

  private assertLive(): void {
    if (this.disposed) throw new Error('desktop update: coordinator is disposed')
  }

  private setState(state: DesktopUpdateState): DesktopUpdateState {
    if (this.runtime?.automation && this.runtimeOffer && state.runtime === undefined) {
      if (state.phase === 'available' || state.phase === 'ready') state = { ...state, runtime: state.phase }
      if (state.phase === 'downloading' || state.phase === 'verifying') state = { ...state, runtime: 'downloading' }
    }
    if (!this.disposed) {
      this.current = state
      this.publish(state)
    }
    return state
  }

  private failure(error: unknown, failedOperation: 'check' | 'download' | 'install', authorization?: 'automatic'): DesktopUpdateState {
    return { phase: 'error', ...this.target(), failedOperation,
      ...authorization === 'automatic' ? { backgroundFailure: true } : {},
      message: error instanceof Error ? error.message : String(error),
      ...(failedOperation === 'download' ? downloadFailureDetails(error) : {}),
      ...(error instanceof DesktopUpdatePreparationError ? {
        preparationFailure: error.kind,
        ...(error.technicalDetails === undefined ? {} : { technicalDetails: error.technicalDetails }),
      } : {}) }
  }

  private target(): { version?: string } {
    return this.candidate === undefined ? {} : { version: this.candidate }
  }

  private readRuntimeOffer(info: UpdateInfo): DesktopRuntimeOffer | undefined {
    try {
      return this.runtime?.offer(info)
    } catch (error) {
      console.warn('desktop update: ignoring an unusable runtime offer', error)
      return undefined
    }
  }

  private async doCheck(): Promise<DesktopUpdateState> {
    const generation = this.generation
    try {
      this.assertLive()
      if (this.configurationError !== undefined) return this.current
      if (!this.enabled()) throw new Error('desktop update: this application has no packaged update source')
      const result = await this.updater.checkForUpdates()
      if (generation !== this.generation || this.disposed) return this.current
      if (result === null) throw new Error('desktop update: no check result was returned')
      this.cancellation = result.cancellationToken
      const version = result.updateInfo.version
      if (valid(version) === null) throw new Error('desktop update: feed version is invalid')
      const installer = result.isUpdateAvailable && gt(version, this.currentVersion())
      const offer = this.readRuntimeOffer(result.updateInfo)
      this.installerVersion = installer ? version : undefined
      this.runtimeOffer = offer && gt(offer.version, this.currentVersion())
        && (gt(offer.version, version) || (installer && offer.version === version)) ? offer : undefined
      const candidate = this.runtimeOffer?.version ?? this.installerVersion
      this.release = candidate === undefined ? { kind: 'none' } : { kind: 'checked', version: candidate }
      this.runtimePrepared = undefined
      return this.setState(candidate === undefined ? { phase: 'idle' } : { phase: 'available', version: candidate })
    } catch (error) {
      if (generation !== this.generation || this.disposed) return this.current
      return this.failure(error, 'check')
    }
  }
}
