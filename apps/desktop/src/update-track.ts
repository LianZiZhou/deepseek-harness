/** 一类更新的目标版本、下载和对外状态；检查更新源、策略和重启由协调器负责。 */

import type { DesktopUpdateKind, DesktopUpdateState } from './ipc.ts'
import type { DesktopRuntimeOffer } from './runtime-update.ts'
import { DesktopUpdatePreparationError, downloadFailureDetails } from './update-error.ts'

/** How a prepared update replaces the running version. */
export type DesktopUpdateMode = 'installer' | 'runtime'

/** Release selected for one track by the last feed check. */
export interface DesktopUpdateCandidate {
  readonly version: string
  /** Replaces only the dsh runtime; absent always uses the platform installer. */
  readonly offer?: DesktopRuntimeOffer
  /** Whether the platform installer delivers this same version, directly or after a failed runtime download. */
  readonly installer: boolean
}

type DesktopUpdateTarget =
  | { readonly stage: 'none' }
  | DesktopUpdateCandidate & { readonly stage: 'checked' }
  | { readonly stage: 'downloaded' | 'handed-off'; readonly version: string; readonly mode: DesktopUpdateMode }

type DesktopUpdateProgress = (percent: number) => void

/** Downloads shared by every track; both stop when their signal aborts. */
export interface DesktopUpdateSources {
  /** Stage a runtime offer without activating it. */
  runtime(offer: DesktopRuntimeOffer, onProgress: DesktopUpdateProgress, signal: AbortSignal): Promise<void>
  /** Download the platform installer of the last check; completes only after the platform prepared it. */
  installer(version: string, onProgress: DesktopUpdateProgress, signal: AbortSignal): Promise<void>
  /** Receives one result per completed download attempt. */
  settled(success: boolean, reason?: string): void
}

/**
 * Describe one failed operation without exposing its diagnostics to product documents.
 * @param error - Rejection of the check, download, or installation.
 * @param failedOperation - Operation that the user can retry.
 * @param version - Target version, when one is selected.
 * @returns Error state with the structured cause, when the failure supplies one.
 */
export function desktopUpdateFailure(
  error: unknown, failedOperation: 'check' | 'download' | 'install', version?: string,
): DesktopUpdateState {
  return { phase: 'error', ...version === undefined ? {} : { version }, failedOperation,
    message: error instanceof Error ? error.message : String(error),
    ...(failedOperation === 'download' ? downloadFailureDetails(error) : {}),
    ...preparationFailureDetails(error) }
}

function preparationFailureDetails(error: unknown): Pick<DesktopUpdateState, 'preparationFailure' | 'technicalDetails'> {
  if (!(error instanceof DesktopUpdatePreparationError)) return {}
  const { kind, technicalDetails } = error
  return { preparationFailure: kind, ...(technicalDetails === undefined ? {} : { technicalDetails }) }
}

/** Owns one kind's target until its download and installation settle; failures never reach the other kind. */
export class DesktopUpdateTrack {
  /** 用户选择“空闲后重启”后，无论策略如何都自动应用一次。 */
  armed = false
  private current: DesktopUpdateState = { phase: 'idle' }
  private target: DesktopUpdateTarget = { stage: 'none' }
  private epoch = 0
  private operation: Promise<DesktopUpdateState> | undefined
  private transfer: AbortController | undefined
  private disposed = false

  /**
   * @param kind - Update kind passed to every publication.
   * @param publish - Receives each observable state.
   * @param sources - Download operations owned by the coordinator.
   */
  constructor(
    readonly kind: DesktopUpdateKind,
    private readonly publish: (state: DesktopUpdateState, kind: DesktopUpdateKind) => void,
    private readonly sources: DesktopUpdateSources,
  ) {}

  /** Latest observable state. */
  get state(): DesktopUpdateState { return this.current }

  /** Selected release, retained across failures until a check or channel change replaces it. */
  get version(): string | undefined { return this.target.stage === 'none' ? undefined : this.target.version }

  /** Replacement prepared for the selected release, or undefined before its download completed; a failed handoff can retry it. */
  get prepared(): DesktopUpdateMode | undefined {
    return this.target.stage === 'downloaded' || this.target.stage === 'handed-off' ? this.target.mode : undefined
  }

  /** Whether the selected release is downloaded as a runtime update first. */
  get offersRuntime(): boolean { return this.target.stage === 'checked' && this.target.offer !== undefined }

  /** Whether the installer took over; the application can only quit from here. */
  get handedOff(): boolean { return this.target.stage === 'handed-off' }

  /** Whether a feed check must leave this target unchanged. */
  get pinned(): boolean { return this.transfer !== undefined || this.prepared !== undefined }

  /** Whether a prepared update can still be applied, now or after the application becomes idle. */
  get applicable(): boolean { return this.prepared !== undefined && (this.current.phase === 'ready' || this.current.phase === 'waiting') }

  /** Pending download, including one that waits for a feed check. */
  get pending(): Promise<DesktopUpdateState> | undefined { return this.operation }

  /**
   * Replace the target with the release selected by a feed check.
   * @param candidate - Newer release, or undefined when this kind is current.
   */
  select(candidate: DesktopUpdateCandidate | undefined): void {
    this.target = candidate === undefined ? { stage: 'none' } : { ...candidate, stage: 'checked' }
    this.set(candidate === undefined ? { phase: 'idle' } : { phase: 'available', version: candidate.version })
  }

  /**
   * Download the target once for every concurrent caller.
   * @param version - Version shown in the user's download confirmation, or selected by the policy.
   * @param checked - Pending feed check that may still replace the target; it resolves to its failure, if any.
   * @param authorized - 自动下载在开始前再次核实策略；用户发起的下载不提供。
   * @returns Readiness or a retryable failure. Rejects when a user's confirmation names another version.
   */
  download(version: string, checked: Promise<unknown> | undefined, authorized?: () => boolean): Promise<DesktopUpdateState> {
    this.operation ??= Promise.resolve().then(() => this.run(version, checked, authorized))
      .finally(() => { this.operation = undefined })
    return this.operation
  }

  private async run(version: string, checked: Promise<unknown> | undefined, authorized?: () => boolean): Promise<DesktopUpdateState> {
    const epoch = this.epoch
    const stale = (): boolean => this.disposed || epoch !== this.epoch
    const failedCheck = await checked
    if (this.disposed) throw /* plain-error: No operation starts after the owner's teardown. */ new Error('desktop update: coordinator is disposed')
    if (stale()) return this.current
    if (authorized !== undefined && (failedCheck !== undefined || this.version !== version || !authorized())) return this.current
    const target = this.target
    if (target.stage === 'none') throw /* plain-error: The state shows an update before it can be confirmed. */ new Error('desktop update: no checked update is available')
    if (version !== target.version) {
      throw /* plain-error: Shown as technical details of the download failure. */ new Error('desktop update: download confirmation is stale')
    }
    if (target.stage !== 'checked') return this.current
    const transfer = new AbortController()
    this.transfer = transfer
    const onProgress = (percent: number): void => {
      if (stale()) return
      this.set({ phase: percent >= 100 ? 'verifying' : 'downloading', version, percent: Math.min(100, Math.max(0, percent)) })
    }
    this.set({ phase: 'downloading', version, percent: 0 })
    try {
      const mode = await this.fetch(target, onProgress, transfer.signal)
      if (stale()) return this.current
      this.target = { stage: 'downloaded', version, mode }
      this.sources.settled(true)
      return this.set({ phase: 'ready', version })
    } catch (error) {
      if (stale()) return this.current
      this.sources.settled(false, error instanceof DesktopUpdatePreparationError ? error.kind : 'download_failed')
      return this.fail(error, 'download', authorized !== undefined)
    } finally {
      if (this.transfer === transfer) this.transfer = undefined
    }
  }

  private async fetch(target: DesktopUpdateCandidate, onProgress: DesktopUpdateProgress, signal: AbortSignal): Promise<DesktopUpdateMode> {
    if (target.offer !== undefined) {
      try {
        await this.sources.runtime(target.offer, onProgress, signal)
        return 'runtime'
      } catch (error) {
        // 热更新与安装包版本不同或分开提供时，下载热更新不能替用户授权整包下载。
        if (signal.aborted || !target.installer) throw error
        // The platform installer remains a complete update, so a failed runtime download falls back to it.
        console.warn('desktop update: runtime update failed; downloading the installer instead', error)
        this.target = { stage: 'checked', version: target.version, installer: true }
        this.set({ phase: 'downloading', version: target.version, percent: 0 })
      }
    }
    await this.sources.installer(target.version, onProgress, signal)
    return 'installer'
  }

  /**
   * 保留可重试的目标；安装前重新校验下载失败时，撤销就绪状态，只允许重新下载。
   * @param error - Rejection of the operation.
   * @param operation - Operation that the user can retry.
   * @param background - Whether no user action started the operation, so no dialog opens for it.
   * @returns The published error state.
   */
  fail(error: unknown, operation: 'check' | 'download' | 'install', background = false): DesktopUpdateState {
    if (operation === 'download' && 'mode' in this.target && this.target.mode === 'installer') {
      this.target = { stage: 'checked', version: this.target.version, installer: true }
    }
    return this.set({ ...desktopUpdateFailure(error, operation, this.version), ...background ? { backgroundFailure: true } : {} })
  }

  /**
   * Publish a phase of the prepared target; the target itself does not change.
   * @param phase - `waiting` applies the update once the application is idle.
   * @returns The published state, or the current one when the phase is unchanged.
   */
  mark(phase: 'ready' | 'waiting' | 'installing'): DesktopUpdateState {
    if (this.current.phase === phase || this.version === undefined) return this.current
    return this.set({ phase, version: this.version })
  }

  /** Publish a check that a user can observe; the target stays until the check replaces it. */
  checking(): void { this.set({ phase: 'checking' }) }

  /** @returns Published idle state after a runtime update replaced the running version. */
  complete(): DesktopUpdateState {
    this.armed = false
    this.target = { stage: 'none' }
    return this.set({ phase: 'idle' })
  }

  /** Record that the platform installer owns the next restart. */
  handOff(): void {
    if (this.target.stage === 'downloaded') this.target = { ...this.target, stage: 'handed-off' }
  }

  /** Stop the download; its late results no longer change this track. The target stays selected. */
  cancel(): void {
    this.epoch++
    this.transfer?.abort()
  }

  /** Forget the target after its download settled, before another channel is checked. */
  retire(): void {
    this.armed = false
    this.target = { stage: 'none' }
  }

  /**
   * Publish why updates of every kind are suspended, ignoring results of operations that are still pending.
   * @param message - File path and safe diagnostic, without document contents.
   */
  suspend(message: string): void {
    this.cancel()
    this.set({ phase: 'error', failedOperation: 'configuration', message })
  }

  /** Abort the download and drop later publications. */
  dispose(): void {
    this.disposed = true
    this.transfer?.abort()
  }

  private set(state: DesktopUpdateState): DesktopUpdateState {
    if (!this.disposed) {
      this.current = state
      this.publish(state, this.kind)
    }
    return state
  }
}
