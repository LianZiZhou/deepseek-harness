/** Client-owned observation of the optional Desktop preload. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  DesktopUpdateBridge, DesktopUpdateItem, DesktopUpdateKind, DesktopUpdatePreferences, DesktopUpdatePresentation, DesktopUpdateView,
} from '../types.ts'

/** 桌面壳正在处理、不接受新操作的阶段；下载期间仍可打开进度窗口。 */
const BUSY_PHASES: ReadonlySet<DesktopUpdateItem['phase']> = new Set(['checking', 'verifying', 'installing'])

/** Owns one preload subscription across the sidebar, settings, the composer hint and `/restart`. */
export class DesktopUpdateSource {
  /** Framework-observed carrier status shared by every update control. */
  readonly store = createSnapshotStore<DesktopUpdateView>({ failed: false })
  private live = true
  private received = false
  private checking = false
  private openingOperation: symbol | undefined
  private readonly unsubscribe: (() => void) | undefined

  /** @param bridge - Optional isolated Electron API, absent in ordinary browsers. */
  constructor(private readonly bridge: DesktopUpdateBridge | undefined) {
    this.unsubscribe = bridge?.subscribe((presentation) => { if (this.live) this.receive(presentation) })
    void bridge?.status().then((presentation) => {
      if (this.live && !this.received) this.store.set({ ...this.store.getSnapshot(), presentation })
    }, () => {
      if (this.live && !this.received) this.store.set({ ...this.store.getSnapshot(), failed: true })
    })
  }

  private receive(presentation: DesktopUpdatePresentation): void {
    this.received = true
    const { failed, failedAction, opening, ...rest } = this.store.getSnapshot()
    const previous = rest.presentation
    // 另一类更新的下载进度不会清除这一类更新刚出现的操作失败。
    const keepFailure = failedAction !== undefined && failedAction !== 'restart'
      && presentation[failedAction]?.phase === previous?.[failedAction]?.phase
    // 下载开始后由进度表示操作状态，其他操作可以继续。
    const targets: readonly DesktopUpdateKind[] = opening === undefined || opening === 'restart' ? ['runtime', 'core'] : [opening]
    const startedDownload = opening !== undefined
      && targets.some(kind => presentation[kind]?.phase === 'downloading' && previous?.[kind]?.phase !== 'downloading')
    if (startedDownload) this.openingOperation = undefined
    this.store.set({
      ...rest, presentation, failed: failed && keepFailure,
      ...(keepFailure ? { failedAction } : {}),
      ...(opening === undefined || startedDownload ? {} : { opening }),
    })
  }

  /**
   * 同时检查两类更新；检查期间的重复点击并入同一次检查。
   * @param kind - 发起检查的设置行，桥接失败显示在这一行。
   */
  check(kind: DesktopUpdateKind = 'core'): void {
    if (!this.live || this.bridge === undefined || this.checking) return
    this.checking = true
    const { failedAction: _failedAction, ...state } = this.store.getSnapshot()
    this.store.set({ ...state, failed: false })
    void this.bridge.check().catch(() => {
      if (this.live) this.store.set({ ...this.store.getSnapshot(), failed: true, failedAction: kind })
    }).finally(() => { this.checking = false })
  }

  /**
   * 推进一类更新；重复点击并入桌面壳正在处理的操作。
   * @param kind - 用户操作的更新。
   */
  open(kind: DesktopUpdateKind): void {
    const presentation = this.store.getSnapshot().presentation
    const phase = presentation?.configurationError === undefined ? presentation?.[kind]?.phase : undefined
    if (phase !== undefined && BUSY_PHASES.has(phase)) return
    this.run(kind, bridge => bridge.open(kind))
  }

  /** 应用已有的更新并重启；没有更新时重启 Host。 */
  restart(): void {
    this.run('restart', bridge => bridge.restart())
  }

  /**
   * 保存期间禁用相关控件，控件的值只取自桌面壳推送的偏好。
   * @param patch - 要修改的偏好；与当前值相同时不保存。
   */
  setPreferences(patch: Partial<DesktopUpdatePreferences>): void {
    const { savingKeys: _savingKeys, ...state } = this.store.getSnapshot()
    const current = state.presentation?.preferences
    if (!this.live || this.bridge === undefined || state.saving === 'saving' || current === undefined) return
    const keys = (Object.keys(patch) as (keyof DesktopUpdatePreferences)[]).filter(key => patch[key] !== current[key])
    if (keys.length === 0) return
    this.store.set({ ...state, saving: 'saving', savingKeys: keys })
    void this.bridge.setPreferences(patch).then(() => {
      if (this.live) this.store.set({ ...this.store.getSnapshot(), saving: 'saved' })
    }, () => {
      if (this.live) this.store.set({ ...this.store.getSnapshot(), saving: 'failed' })
    })
  }

  /** 同一时间只有一个需要用户确认的操作；其余点击并入该操作。 */
  private run(action: DesktopUpdateKind | 'restart', invoke: (bridge: DesktopUpdateBridge) => Promise<void>): void {
    const { failedAction: _failedAction, ...state } = this.store.getSnapshot()
    if (!this.live || this.bridge === undefined || state.opening !== undefined
      || state.presentation?.runtime?.phase === 'installing' || state.presentation?.core.phase === 'installing') return
    const operation = Symbol()
    this.openingOperation = operation
    this.store.set({ ...state, failed: false, opening: action })
    void invoke(this.bridge).catch(() => {
      if (this.live && this.openingOperation === operation) {
        this.store.set({ ...this.store.getSnapshot(), failed: true, failedAction: action })
      }
    }).finally(() => {
      if (!this.live || this.openingOperation !== operation) return
      this.openingOperation = undefined
      const { opening: _opening, ...rest } = this.store.getSnapshot()
      this.store.set(rest)
    })
  }

  /** Detach the carrier and ignore any pending status or action completion. */
  dispose(): void { this.live = false; this.unsubscribe?.() }
}
