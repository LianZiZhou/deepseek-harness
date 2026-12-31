/** 热更新与核心更新共用一次更新源检查和一个重启操作，下载、策略与失败互不影响。 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater, { type AppUpdater, type ProgressInfo, type UpdateInfo, type UpdateCheckResult, type UpdateDownloadedEvent } from 'electron-updater'
import { gt, gte, valid } from 'semver'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { DesktopUpdateKind, DesktopUpdatePolicy, DesktopUpdateState } from './ipc.ts'
import { DesktopUpdateHttpExecutor } from './updates/electron-updater/http-executor.ts'
import { installDesktopUpdateProvider } from './updates/electron-updater/provider.ts'
import type { DesktopUpdateChannel } from './update-channel.ts'
import type { DesktopUpdateConfigVersion } from './update-settings.ts'
import type { DesktopIdleReadiness } from './update-idle.ts'
import { desktopUpdateFailure, DesktopUpdateTrack, type DesktopUpdateCandidate, type DesktopUpdateMode } from './update-track.ts'
import { selectUpdateChannel } from './updates/electron-updater/channel.ts'
import { discardDesktopUpdate } from './updates/electron-updater/discard.ts'
import { releaseFailedInstaller, verifyDesktopInstaller } from './updates/electron-updater/installer.ts'
import type { DesktopRuntimeOffer } from './runtime-update.ts'
import { compatibleDesktopHandoff, desktopInstallerHandoff, type DesktopHandoffFormats, type DesktopInstallerHandoff } from './host-handoff.ts'

const { autoUpdater } = electronUpdater

/** 再次评估空闲条件前的等待时间。 */
const IDLE_RETRY_MS = 10_000

/** Runtime-only update path that replaces the dsh runtime of a compatible shell without reinstalling. */
export interface DesktopRuntimeUpdatePath {
  /**
   * Read the runtime offer of a checked release for the installed application.
   * @param info - Feed release returned by the updater check.
   * @returns The offer, or undefined when this installation needs the platform installer.
   */
  offer(info: UpdateInfo): DesktopRuntimeOffer | undefined
  /**
   * @param info - Feed release returned by the updater check.
   * @returns Whether the feed delivers this same release to the installed application as a runtime update.
   */
  delivers(info: UpdateInfo): boolean
  /**
   * Download and stage the offered runtime without activating it.
   * @param offer - Offer returned by {@link offer} for the release being downloaded.
   * @param onProgress - Receives download progress from 0 to 100.
   * @param signal - Aborted when the selected release changes.
   */
  prepare(offer: DesktopRuntimeOffer, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void>
  /**
   * Activate the staged runtime after `beforeRestart` stopped the Host, and start the Host from it.
   * 写入授权前失败可恢复旧版本；授权之后保留新版本并报告失败。
   * @param version - Staged release version.
   */
  apply(version: string): Promise<void>
}

/** 自动下载和空闲时应用更新所需的策略；缺少时每次下载和安装都由用户确认。 */
export interface DesktopUpdateAutomation {
  /**
   * @param kind - 更新类型。
   * @returns 当前生效的策略。
   */
  policy(kind: DesktopUpdateKind): DesktopUpdatePolicy
  /**
   * @param kind - 等待应用的更新。
   * @returns 现在能否重启，以及是否值得尝试在安全点暂停 Agent。
   */
  inspect(kind: DesktopUpdateKind): Promise<DesktopIdleReadiness>
  /**
   * 暂停 Agent，直到可以重启或放弃本次尝试。
   * @param kind - 等待应用的更新。
   * @param signal - 有更优先的重启或新偏好时中止。
   * @returns 是否可以立即重启；为 false 时 Agent 已继续运行。
   */
  hold(kind: DesktopUpdateKind, signal: AbortSignal): Promise<boolean>
}

/**
 * 重启的授权来源：`automatic` 须在锁定任务后重新核实空闲条件，`requested` 仅在会中断工作时询问，
 * `confirm` 总是先显示确认对话框。
 */
export type DesktopRestartAuthorization = 'automatic' | 'requested' | 'confirm'

/** 一次重启要应用的更新；`host` 只重启 Host。 */
export type DesktopRestartRequest =
  | { readonly mode: 'host'; readonly authorization: 'requested' }
  | {
    readonly mode: DesktopUpdateMode
    readonly kind: DesktopUpdateKind
    readonly version: string
    readonly authorization: DesktopRestartAuthorization
  }

/** Result of one feed check; a success publishes its releases through the tracks. */
export interface DesktopUpdateCheck {
  /** Error state of a failed check, whether or not it was published. */
  readonly failure?: DesktopUpdateState
}

/** `/restart` 要应用的更新。 */
export interface DesktopRestartTarget {
  readonly kind: DesktopUpdateKind
  readonly version: string
  /** 是否已经下载完成。 */
  readonly prepared: boolean
}

/** 检查更新源失败的原因，由各类更新分别转换为自己的状态。 */
interface FailedCheck { readonly error: unknown }

/** Owns one updater, the target of each update kind, and the single restart that may be in progress. */
export class DesktopUpdateCoordinator {
  private readonly tracks: Readonly<Record<DesktopUpdateKind, DesktopUpdateTrack>>
  /** 当前发行版提供的更新，核心更新在前。 */
  private readonly active: readonly DesktopUpdateTrack[]
  private disposed = false
  private generation = 0
  private switching = 0
  private switchTail: Promise<void> = Promise.resolve()
  private cancellation: UpdateCheckResult['cancellationToken']
  private configurationError: 'startup' | 'cleanup' | undefined
  private checkOperation: Promise<FailedCheck | undefined> | undefined
  private restart: {
    readonly kind: DesktopUpdateKind | 'host'
    readonly operation: Promise<unknown>
    verification?: 'verified' | 'failed'
  } | undefined
  private checkedHandoff: DesktopInstallerHandoff | undefined
  private installer: { readonly version: string; readonly onProgress: (percent: number) => void; prepared: boolean } | undefined
  private downloadedInstaller: (DesktopInstallerHandoff & { readonly downloadedFile: string }) | undefined
  private idleOperation: Promise<void> | undefined
  private idleAttempt: AbortController | undefined
  private idleRetry: ReturnType<typeof setTimeout> | undefined

  private readonly onProgress = (progress: ProgressInfo): void => {
    if (this.installer?.prepared === false) this.installer.onProgress(progress.percent)
  }

  private readonly onDownloaded = (info: UpdateDownloadedEvent): void => {
    if (info.version !== this.installer?.version || this.installer.prepared) return
    this.installer.prepared = true
    const checked = this.checkedHandoff
    const downloaded = desktopInstallerHandoff(info, process.platform)
    if (checked !== undefined && downloaded !== undefined && checked.version === downloaded.version
      && checked.sha512 === downloaded.sha512 && compatibleDesktopHandoff(checked.formats, downloaded.formats)) {
      this.downloadedInstaller = { ...downloaded, downloadedFile: info.downloadedFile }
    }
  }

  private readonly onError = (error: Error): void => {
    // Check/download promises own their failures. Installation can fail after quitAndInstall returns.
    if (this.tracks.core.state.phase !== 'installing' || !this.tracks.core.handedOff) return
    releaseFailedInstaller(this.updater)
    this.tracks.core.fail(error, 'install')
    this.waitForIdle()
  }

  /**
   * @param publish - Receives the observable states of each update kind for every Desktop window.
   * @param beforeRestart - 完成重启授权、锁定和停服；返回 false 时维持运行。只有整包安装才会退出应用。
   *   安装包获授权后、停止 Host 前必须等待 verifyInstaller()，并将失败原样传回。
   * @param updater - Process-owned Electron updater, replaceable at the network/platform test boundary.
   * @param enabled - Whether this process has a packaged update source.
   * @param currentVersion - Version each kind replaces: the installed application or the running dsh runtime.
   * @param downloadResult - Once per completed download attempt, including platform preparation failures.
   * @param channel - Initial runtime channel; omitted test/local callers retain nightly.
   * @param discard - Clears settled library targets and platform resources before another channel is used.
   * @param feedState - Samples current settings config generation, unlock status, and bundled dsh version for feed headers.
   * @param runtime - Runtime-only update path; omitted always uses the platform installer.
   * @param automation - 自动更新策略。提供时热更新和核心更新分开检查；省略时只有核心更新，兼容的运行时更新是它的另一种下载方式。
   */
  constructor(
    publish: (state: DesktopUpdateState, kind: DesktopUpdateKind) => void,
    private readonly beforeRestart: (request: DesktopRestartRequest) => Promise<boolean>,
    private readonly updater: AppUpdater = autoUpdater,
    private readonly enabled: () => boolean = () => app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml')),
    private readonly currentVersion: (kind: DesktopUpdateKind) => string = () => app.getVersion(),
    downloadResult?: (success: boolean, reason?: string) => void,
    private channel: DesktopUpdateChannel = 'nightly',
    private readonly discard: (updater: AppUpdater) => Promise<void> = discardDesktopUpdate,
    private readonly feedState?: () => {
      readonly configVersion: DesktopUpdateConfigVersion
      readonly unlocked: boolean
      readonly bundledDshVersion?: string
    },
    private readonly runtime?: DesktopRuntimeUpdatePath,
    private readonly automation?: DesktopUpdateAutomation,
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
        // The feed selects releases for the dsh version in use, which a runtime update moves ahead of the application.
        const clientVersion = this.currentVersion('runtime')
        return {
          configVersion: state?.configVersion ?? '0',
          channel: this.channel,
          channelSource: state?.unlocked === true ? 'explicit' : 'default',
          clientVersion,
          bundledDshVersion: state?.bundledDshVersion ?? clientVersion,
        }
      })
    }
    const sources = {
      runtime: (offer: DesktopRuntimeOffer, onProgress: (percent: number) => void, signal: AbortSignal) => {
        if (this.runtime === undefined) {
          throw /* plain-error: Only the runtime path creates such an offer. */ new Error('desktop update: runtime updates are not available')
        }
        return this.runtime.prepare(offer, onProgress, signal)
      },
      installer: (version: string, onProgress: (percent: number) => void, signal: AbortSignal) =>
        this.downloadInstaller(version, onProgress, signal),
      settled: (success: boolean, reason?: string) => {
        if (reason === undefined) downloadResult?.(success)
        else downloadResult?.(success, reason)
      },
    }
    this.tracks = {
      core: new DesktopUpdateTrack('core', publish, sources),
      runtime: new DesktopUpdateTrack('runtime', publish, sources),
    }
    this.active = this.separate ? [this.tracks.core, this.tracks.runtime] : [this.tracks.core]
    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    selectUpdateChannel(this.updater, channel)
    this.updater.on('download-progress', this.onProgress)
    this.updater.on('update-downloaded', this.onDownloaded)
    this.updater.on('error', this.onError)
  }

  /** 热更新是否作为单独的更新提供。 */
  get separate(): boolean { return this.runtime !== undefined && this.automation !== undefined }

  /** 已下载整包声明的交接能力，供确认前评估；停服前还须调用 verifyInstaller 核实缓存。 */
  get installerHandoff(): DesktopHandoffFormats | undefined {
    return this.tracks.core.prepared === 'installer' ? this.downloadedInstaller?.formats : undefined
  }

  /** Whether a restart is being prepared or an installer has taken over. */
  get restarting(): boolean { return this.restart !== undefined || this.active.some(track => track.state.phase === 'installing') }

  /** Reason ordinary updates are suspended, independently of the last operation result. */
  get configurationFailure(): 'startup' | 'cleanup' | undefined { return this.configurationError }

  /** Selected runtime channel, including while a new feed is being checked. */
  get selectedChannel(): DesktopUpdateChannel { return this.channel }

  /** Revision captured by confirmations so channel changes invalidate old user actions. */
  get revision(): number { return this.generation }

  /** 必须更新时使用的更新：有核心更新时优先，否则为热更新。 */
  get mandatoryKind(): DesktopUpdateKind {
    return this.separate && this.tracks.core.version === undefined && this.tracks.runtime.version !== undefined ? 'runtime' : 'core'
  }

  /** `/restart` 要应用的更新；已下载的优先，没有可用更新时为 undefined。 */
  get restartTarget(): DesktopRestartTarget | undefined {
    if (this.suspended) return undefined
    const { core, runtime } = this.tracks
    const prepared = [core, runtime].find(track => track.applicable)
    const track = prepared ?? [runtime, core].find(({ state }) => ['available', 'downloading', 'verifying'].includes(state.phase))
    if (track?.version === undefined) return undefined
    return { kind: track.kind, version: track.version, prepared: prepared !== undefined }
  }

  /**
   * @param kind - Update kind.
   * @returns Latest observable state; complete download identity remains main-process-owned.
   */
  state(kind: DesktopUpdateKind): DesktopUpdateState { return this.tracks[kind].state }

  /**
   * Suspend ordinary updates when settings or previous-target cleanup are invalid.
   * @param detail - File path and safe diagnostic, without document contents.
   * @param reason - Startup validation or retirement of a previous target.
   */
  suspendConfiguration(detail: string, reason: 'startup' | 'cleanup' = 'startup'): void {
    this.generation++
    this.configurationError = reason
    this.stopWaiting()
    for (const track of this.active) track.suspend(detail)
  }

  /**
   * Persist a UI choice, retire the old targets, and check the selected feed.
   * Accepted choices serialize; installation cannot start while any choice is pending.
   * Persistence failure leaves the previous channel and targets intact. Cleanup failure
   * suspends updates until another explicit switch successfully retires them.
   * @param channel - Validated UI choice.
   * @param persist - Atomic settings save; rejects before a choice is applied on failure.
   * @returns Whether the selection changed; healthy repeated choices preserve the current operation.
   */
  switchChannel(
    channel: DesktopUpdateChannel,
    persist: () => Promise<void>,
  ): Promise<'applied' | 'unchanged'> {
    this.assertLive()
    if (this.restarting || this.tracks.core.handedOff) {
      return Promise.reject(new Error('desktop update: installation is in progress'))
    }
    this.switching++
    const operation = this.switchTail.then(async () => {
      this.assertLive()
      if (channel === this.channel && this.configurationError === undefined) return 'unchanged' as const
      await persist()
      this.generation++
      this.stopWaiting()
      for (const track of this.active) track.cancel()
      await Promise.allSettled([this.checkOperation, this.idleOperation, ...this.active.map(track => track.pending)])
      this.assertLive()
      for (const track of this.active) track.retire()
      this.cancellation = undefined
      try { await this.discard(this.updater) } catch (error) {
        this.suspendConfiguration('desktop update: could not retire the previous update', 'cleanup')
        throw error
      }
      this.channel = channel
      selectUpdateChannel(this.updater, channel)
      this.configurationError = undefined
      for (const track of this.active) track.checking()
      const revision = this.generation
      const failed = await this.doCheck()
      if (failed !== undefined && revision === this.generation) this.publishFailedCheck(failed)
      return 'applied' as const
    }).finally(() => { this.switching-- })
    this.switchTail = operation.then(() => {}).catch(() => { /* The caller reports this selection's failure; later choices may retry. */ })
    return operation
  }

  /**
   * 合并并发检查。定时检查完成后按当前策略下载和应用更新。
   * @param manual - Whether the check and its failure must be visible in the update status.
   * @returns The check failure, including a silent automatic one; empty when no check was needed.
   */
  async check(manual = false): Promise<DesktopUpdateCheck> {
    this.assertLive()
    const stale = this.suspended || this.restarting ? [] : this.active.filter(track => this.refreshes(track, manual))
    if (stale.length === 0) return {}
    const revision = this.generation
    if (manual) for (const track of stale) track.checking()
    this.checkOperation ??= Promise.resolve().then(() => this.doCheck())
      .finally(() => { this.checkOperation = undefined })
    const failed = await this.checkOperation
    if (revision !== this.generation) return {}
    if (failed !== undefined) {
      if (manual) this.publishFailedCheck(failed)
      return { failure: desktopUpdateFailure(failed.error, 'check') }
    }
    if (!manual) await this.advance()
    return {}
  }

  private refreshes(track: DesktopUpdateTrack, manual: boolean): boolean {
    return !track.pinned && (manual || !this.keepsFailure(track))
  }

  /** 失败的整包下载保留给用户重试；运行时更新或允许自动下载时，下次检查会重新下载。 */
  private keepsFailure(track: DesktopUpdateTrack): boolean {
    return track.state.phase === 'error' && track.state.failedOperation === 'download'
      && !track.offersRuntime && this.policy(track) === 'manual'
  }

  private publishFailedCheck({ error }: FailedCheck): void {
    for (const track of this.active) if (!track.pinned) track.fail(error, 'check')
  }

  /**
   * 按最新偏好继续下载和应用更新，并放弃按旧偏好进行的空闲等待。
   * @returns 本次能够完成的下载和应用结束后完成；等待空闲的更新由后续评估继续。
   */
  async resume(): Promise<void> {
    this.idleAttempt?.abort()
    await this.idleOperation
    await this.advance()
  }

  /**
   * 让已下载的更新在下次空闲时应用一次，不受该类更新的策略限制。
   * @param kind - 用户选择“空闲后重启”的更新。
   */
  arm(kind: DesktopUpdateKind): void {
    if (this.automation !== undefined) this.tracks[kind].armed = true
  }

  private async advance(): Promise<void> {
    if (this.automation === undefined || this.disposed || this.suspended) return
    await Promise.all(this.active.map(async (track) => {
      if (track.version !== undefined && track.state.phase === 'available' && this.policy(track) !== 'manual') {
        await this.download(track.kind, track.version, this.generation, 'automatic')
      }
      await this.applyWhenIdle()
    }))
  }

  private applyWhenIdle(): Promise<void> {
    this.idleOperation ??= this.evaluateIdle().finally(() => { this.idleOperation = undefined })
    return this.idleOperation
  }

  private async evaluateIdle(): Promise<void> {
    clearTimeout(this.idleRetry)
    const automation = this.automation
    for (const track of this.active) if (track.state.phase === 'waiting' && !this.appliesWhenIdle(track.kind)) track.mark('ready')
    const waiting = this.nextWanted()
    if (automation === undefined || waiting === undefined) return
    const attempt = new AbortController()
    this.idleAttempt = attempt
    let idle = false
    try {
      const readiness = await automation.inspect(waiting.kind)
      if (readiness === 'holdable' && !attempt.signal.aborted) {
        this.waitForIdle()
        idle = await automation.hold(waiting.kind, attempt.signal)
      } else idle = readiness === 'ready'
    } catch (error) {
      console.warn('desktop update: could not inspect activity', error)
    } finally { this.idleAttempt = undefined }
    if (attempt.signal.aborted) return
    const target = this.nextWanted()
    if (target?.version === undefined) return
    if (idle) await this.install(target.kind, target.version, this.generation, 'automatic')
    else this.waitForIdle()
  }

  /** 核心更新包含同样新或更新的运行时，因此先于热更新应用。 */
  private nextWanted(): DesktopUpdateTrack | undefined { return this.active.find(track => this.wanted(track)) }

  private wanted(track: DesktopUpdateTrack): boolean {
    return !this.restarting && track.applicable && this.appliesWhenIdle(track.kind)
  }

  /**
   * 重新核实自动应用的授权，设置可能在评估空闲条件后改变。
   * @param kind - 准备应用的更新。
   * @returns 策略或用户选择的“空闲后重启”是否仍允许自动应用。
   */
  appliesWhenIdle(kind: DesktopUpdateKind): boolean {
    const track = this.tracks[kind]
    return !this.disposed && !this.suspended && (track.armed || this.policy(track) === 'automatic')
  }

  private policy(track: DesktopUpdateTrack): DesktopUpdatePolicy { return this.automation?.policy(track.kind) ?? 'manual' }

  private waitForIdle(): void {
    clearTimeout(this.idleRetry)
    const waiting = this.active.filter(track => this.wanted(track))
    if (waiting.length === 0) return
    this.idleRetry = setTimeout(() => {
      void this.applyWhenIdle().catch((error: unknown) => { console.error(error) })
    }, IDLE_RETRY_MS)
    for (const track of waiting) track.mark('waiting')
  }

  private stopWaiting(): void {
    clearTimeout(this.idleRetry)
    this.idleAttempt?.abort()
  }

  /**
   * @param kind - Update kind that the user or its policy selected.
   * @param version - Version shown in the user's download confirmation.
   * @param revision - Revision captured by the download confirmation; omitted uses the current target.
   * @param authorization - 自动下载只能沿用本次检查确认的版本与当前策略。
   * @returns Download readiness or failure, without authorizing installation.
   */
  async download(
    kind: DesktopUpdateKind, version: string, revision = this.generation, authorization?: 'automatic',
  ): Promise<DesktopUpdateState> {
    this.assertLive()
    const track = this.tracks[kind]
    if (revision !== this.generation || this.suspended || track.prepared !== undefined || this.restart?.kind === kind) return track.state
    return track.download(version, this.checkOperation,
      authorization === 'automatic' ? () => !this.suspended && this.policy(track) !== 'manual' : undefined)
  }

  /**
   * 应用一类已下载的更新；同一时间只进行一次重启。
   * @param kind - Update kind that the user or its policy selected.
   * @param version - Exact version displayed in the confirmation, never a renderer-selected URL.
   * @param revision - Revision captured when the confirmation began; omitted uses the current target.
   * @param authorization - 自动应用还须在锁定任务后重新核实空闲状态。
   * @returns Installation handoff or a recoverable preparation error.
   */
  async install(
    kind: DesktopUpdateKind, version: string, revision = this.generation, authorization: DesktopRestartAuthorization = 'confirm',
  ): Promise<DesktopUpdateState> {
    this.assertLive()
    const track = this.tracks[kind]
    if (revision !== this.generation) return track.state
    const automatic = authorization === 'automatic'
    if (automatic && !this.wanted(track)) return track.state
    if (this.suspended) throw new Error('desktop update: channel selection is not ready')
    const mode = track.prepared
    if (mode === undefined || track.pending !== undefined || version !== track.version) throw new Error('desktop update: confirmed target is not ready')
    const running = this.restart
    if (running?.kind === kind) await running.operation
    if (running !== undefined || this.restarting) return track.state
    if (!automatic) {
      this.stopWaiting()
      // 用户取消确认后，本次“空闲后重启”随之取消。
      track.armed = false
    }
    return this.occupyRestart(kind, () => this.replace(track, { mode, kind, version, authorization }))
  }

  /**
   * 在授权后、停服前核验本次安装，未声明交接能力的旧包沿用原安装流程。
   * @returns 文件仍与检查及下载事件一致时完成；失败须中止重启并重新下载。
   */
  async verifyInstaller(): Promise<void> {
    this.assertLive()
    const target = this.downloadedInstaller
    if (target === undefined) return
    const attempt = this.restart
    if (attempt?.kind !== 'core' || this.tracks.core.prepared !== 'installer' || this.tracks.core.version !== target.version) {
      throw new HarnessError('desktop update: no matching installer attempt', 'DESKTOP_UPDATE_STALE_INSTALLER')
    }
    try {
      await verifyDesktopInstaller(this.updater, target)
      attempt.verification = 'verified'
    } catch (error) {
      attempt.verification = 'failed'
      throw error
    }
    this.assertLive()
  }

  private async replace(
    track: DesktopUpdateTrack, request: Extract<DesktopRestartRequest, { kind: DesktopUpdateKind }>,
  ): Promise<DesktopUpdateState> {
    const automatic = request.authorization === 'automatic'
    // 自动应用由空闲评估发起，等待该评估会造成死锁。
    if (!automatic) await this.idleOperation
    track.mark('installing')
    try {
      if (!await this.beforeRestart(request)) return track.mark(this.appliesWhenIdle(track.kind) ? 'waiting' : 'ready')
      this.assertLive()
      if (request.mode === 'runtime') {
        await (this.runtime as DesktopRuntimeUpdatePath).apply(request.version)
        return track.complete()
      }
      if (this.downloadedInstaller !== undefined && this.restart?.verification !== 'verified') {
        throw new HarnessError('desktop update: installer verification was skipped', 'DESKTOP_UPDATE_UNVERIFIED_INSTALLER')
      }
      track.handOff()
      this.updater.quitAndInstall(true, true)
      return track.state
    } catch (error) {
      track.armed = false
      if (this.restart?.verification === 'failed') {
        this.downloadedInstaller = undefined
        return track.fail(error, 'download', automatic)
      }
      if (track.state.phase === 'error' && track.state.failedOperation === 'install') return track.state
      if (track.handedOff) releaseFailedInstaller(this.updater)
      // 已提交的补丁不能再次安装；继续工作失败仍须单独报告。
      if (request.mode === 'runtime' && this.currentVersion(request.kind) === request.version) track.complete()
      return track.fail(error, 'install', automatic)
    }
  }

  /**
   * 在没有更新时重启 Host，与安装更新共用同一次重启。
   * @param start - Host 停止后启动它并恢复工作区。
   * @returns 是否已经重启；用户取消或正在进行其他重启时为 false。
   */
  async restartHost(start: () => Promise<void>): Promise<boolean> {
    this.assertLive()
    if (this.restarting) return false
    this.stopWaiting()
    return this.occupyRestart('host', async () => {
      await this.idleOperation
      if (!await this.beforeRestart({ mode: 'host', authorization: 'requested' })) return false
      await start()
      return true
    })
  }

  private occupyRestart<T>(kind: DesktopUpdateKind | 'host', run: () => Promise<T>): Promise<T> {
    const operation = Promise.resolve().then(run).finally(() => {
      this.restart = undefined
      this.waitForIdle()
    })
    this.restart = { kind, operation }
    return operation
  }

  /** Remove owned listeners and prevent pending library operations from publishing into closed UI. */
  dispose(): void {
    this.disposed = true
    this.stopWaiting()
    for (const track of this.active) track.dispose()
    this.updater.off('download-progress', this.onProgress)
    this.updater.off('update-downloaded', this.onDownloaded)
    // Pending updater promises can still emit EventEmitter errors during shutdown.
    void Promise.allSettled([this.checkOperation, ...this.active.map(track => track.pending), this.restart?.operation, this.switchTail])
      .then(() => { this.updater.off('error', this.onError) })
  }

  /** Whether settings or a channel change currently block downloads and installations. */
  private get suspended(): boolean { return this.configurationError !== undefined || this.switching > 0 }

  private assertLive(): void {
    if (this.disposed) throw new Error('desktop update: coordinator is disposed')
  }

  private async downloadInstaller(version: string, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void> {
    const installer = { version, onProgress, prepared: false }
    const cancellation = this.cancellation
    const cancel = (): void => { cancellation?.cancel() }
    this.downloadedInstaller = undefined
    this.installer = installer
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await this.updater.downloadUpdate(cancellation)
      if (!installer.prepared) throw new Error('desktop update: platform preparation did not report readiness')
    } finally {
      signal.removeEventListener('abort', cancel)
      if (this.installer === installer) this.installer = undefined
    }
  }

  private readRuntimeOffer(info: UpdateInfo): { readonly offer?: DesktopRuntimeOffer; readonly delivers: boolean } {
    if (this.runtime === undefined) return { delivers: false }
    try {
      const offer = this.runtime.offer(info)
      return { ...offer === undefined ? {} : { offer }, delivers: this.runtime.delivers(info) }
    } catch (error) {
      console.warn('desktop update: ignoring an unusable runtime offer', error)
      return { delivers: false }
    }
  }

  private selectReleases(result: UpdateCheckResult): Partial<Record<DesktopUpdateKind, DesktopUpdateCandidate>> {
    const version = result.updateInfo.version
    const { offer, delivers } = this.readRuntimeOffer(result.updateInfo)
    // 安装包会替换正在使用的运行时，低于它的核心更新会让 dsh 降级。
    const installer = result.isUpdateAvailable && gt(version, this.currentVersion('core')) && gte(version, this.currentVersion('runtime'))
    const runtime = offer !== undefined && gt(offer.version, this.currentVersion('runtime'))
      && (gt(offer.version, version) || (result.isUpdateAvailable && offer.version === version)) ? offer : undefined
    if (this.separate) {
      return {
        ...runtime === undefined ? {} : { runtime: { version: runtime.version, offer: runtime, installer: false } },
        ...installer && !delivers ? { core: { version, installer: true } } : {},
      }
    }
    if (runtime !== undefined) {
      return { core: { version: runtime.version, offer: runtime, installer: installer && runtime.version === version } }
    }
    return installer ? { core: { version, installer: true } } : {}
  }

  private async doCheck(): Promise<FailedCheck | undefined> {
    const generation = this.generation
    const current = (): boolean => generation === this.generation && !this.disposed
    try {
      this.assertLive()
      if (this.configurationError !== undefined) return undefined
      if (!this.enabled()) throw new Error('desktop update: this application has no packaged update source')
      const result = await this.updater.checkForUpdates()
      if (!current()) return undefined
      if (result === null) throw new Error('desktop update: no check result was returned')
      this.cancellation = result.cancellationToken
      if (valid(result.updateInfo.version) === null) throw new Error('desktop update: feed version is invalid')
      const releases = this.selectReleases(result)
      for (const track of this.active) {
        const release = releases[track.kind]
        if (track.pinned || (this.keepsFailure(track) && release?.version === track.version)) continue
        if (track.kind === 'core') this.checkedHandoff = desktopInstallerHandoff(result.updateInfo, process.platform)
        track.select(release)
      }
      return undefined
    } catch (error) {
      return current() ? { error } : undefined
    }
  }
}
