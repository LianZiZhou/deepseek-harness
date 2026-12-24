/** Type-only Electron update declarations shared by the settings UI and Desktop compatibility checks. */

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** 桌面壳提供的两类更新：`runtime` 替换 dsh 运行时并重启 Host，`core` 替换桌面应用本身并重启应用。 */
export type DesktopUpdateKind = 'runtime' | 'core'

/** 一类更新的处理方式：手动、仅自动下载，或自动下载并在空闲时应用。 */
export type DesktopUpdatePolicy = 'manual' | 'download' | 'automatic'

/**
 * 自动应用更新前需要满足的空闲条件：
 * - `safe-point`：所有 Agent 停在两次模型请求之间，更新后自动继续；还要等更新会中断的后台任务和终端结束；
 * - `agents`：所有 Agent 完成，更新会中断的后台任务和终端不等待；
 * - `quiet`：没有 Agent、后台任务和终端在运行；
 * - `away`：满足 `quiet`，且电脑在 `awayMinutes` 分钟内没有键盘和鼠标输入；
 * - `night`：满足 `quiet`，且本地时间在 `nightStartHour` 与 `nightEndHour` 之间。
 *
 * 热更新后，后台命令和侧栏终端继续运行；核心更新会中断全部任务。
 */
export type DesktopIdleCondition = 'safe-point' | 'agents' | 'quiet' | 'away' | 'night'

/** 保存在桌面壳设置文件中的更新偏好。 */
export interface DesktopUpdatePreferences {
  readonly runtimePolicy: DesktopUpdatePolicy
  readonly corePolicy: DesktopUpdatePolicy
  readonly idle: DesktopIdleCondition
  /** 1 到 240 的整数分钟，仅 `away` 使用。 */
  readonly awayMinutes: number
  /** 0 到 23 的整点；开始晚于结束时跨越午夜，两者相等表示全天。 */
  readonly nightStartHour: number
  readonly nightEndHour: number
  /** 是否在输入框下方提示可用更新和 `/restart`。 */
  readonly composerHint: boolean
}

/** 更新等待空闲时，最近一次检查到的活动。 */
export interface DesktopUpdateActivity {
  /** 正在运行或有排队消息的 Agent，包含已停在安全点的 Agent。 */
  readonly agents: number
  /** 已停在安全点、等待更新的 Agent。 */
  readonly held: number
  /** 后台任务和外部子代理。 */
  readonly tasks: number
  /** 本地终端里仍有命令在运行。 */
  readonly terminals: boolean
}

/** 一类更新的已安装版本和进度。 */
export interface DesktopUpdateItem {
  /** 正在使用的版本。 */
  readonly current: string
  /** `waiting` 表示已经就绪，等待空闲后自动应用。 */
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'ready' | 'waiting' | 'installing' | 'error'
  /** 目标版本。 */
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
}

/** 桌面壳通过预加载桥接推送的更新状态。 */
export interface DesktopUpdatePresentation {
  /** 当前发行版不支持热更新时不提供。 */
  readonly runtime?: DesktopUpdateItem
  readonly core: DesktopUpdateItem
  /** 当前发行版不支持自动更新时不提供。 */
  readonly preferences?: DesktopUpdatePreferences
  /** 仅在有更新处于 `waiting` 时提供。 */
  readonly activity?: DesktopUpdateActivity
  readonly configurationError?: DesktopChannelState['error']
}

/** Optional carrier API; it cannot select artifacts or authorize installation. */
export interface DesktopUpdateBridge {
  readonly channels?: DesktopChannelBridge
  status(): Promise<DesktopUpdatePresentation>
  /** 同时检查两类更新；结果由订阅推送。 */
  check(): Promise<void>
  /**
   * 推进一类更新：可用时下载，就绪时确认并应用，失败时显示原因。
   * @param kind - 用户操作的更新。
   */
  open(kind: DesktopUpdateKind): Promise<void>
  /**
   * 应用已有的更新并重启；没有更新时重启 Host。有任务运行时由桌面壳先询问用户。
   * @returns 重启完成、转为等待空闲或用户取消后完成。
   */
  restart(): Promise<void>
  /**
   * @param preferences - 要修改的偏好，未提供的字段保持不变。
   * @returns 桌面壳保存后完成，生效值由订阅推送。
   */
  setPreferences(preferences: Partial<DesktopUpdatePreferences>): Promise<void>
  subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
}

/** Shared carrier status for the account row, the collapsed sidebar badge, settings and the composer hint. */
export interface DesktopUpdateView {
  readonly presentation?: DesktopUpdatePresentation
  readonly failed: boolean
  /** 桥接调用失败的用户操作，用于在对应的设置行显示；启动时读取状态失败则不提供。 */
  readonly failedAction?: DesktopUpdateKind | 'restart'
  /** 正在由桌面壳处理的用户操作。 */
  readonly opening?: DesktopUpdateKind | 'restart'
  /** 设置保存结果独立于下载或应用失败。 */
  readonly saving?: 'saving' | 'failed' | 'saved'
  /** `saving` 对应的偏好，保存失败显示在修改它的控件旁。 */
  readonly savingKeys?: readonly (keyof DesktopUpdatePreferences)[]
}

/** Shell-owned channel choices exposed through the isolated preload. */
export type DesktopUpdateChannel = 'nightly' | 'stable' | 'develop'

/** Current runtime selection and application status; failure never implies a successful switch. */
export interface DesktopChannelState {
  readonly channel: DesktopUpdateChannel | null
  readonly unlocked: boolean
  readonly changing: boolean
  /** Channels offered by the current distribution; omitted uses the default Stable/Development/Nightly flow. */
  readonly availableChannels?: readonly DesktopUpdateChannel[]
  readonly error?: 'read' | 'format' | 'channel' | 'cleanup'
}

/** Outcome of one UI action; failures are not global updater state. */
export type DesktopChannelChangeResult =
  | { readonly kind: 'applied' | 'unchanged'; readonly state: DesktopChannelState }
  | { readonly kind: 'failed'; readonly state: DesktopChannelState; readonly reason: 'save' | 'format' | 'permission' | 'apply' | 'uncertain' }

/** UI choices persist in the shell configuration, independently of Host settings. */
export interface DesktopChannelBridge {
  /** @returns Current shell selection and application status, without reading disk again. */
  get(): Promise<DesktopChannelState>
  /**
   * @param channel - Explicit user choice to persist and apply.
   * @returns The resulting selection or failure; it does not authorize installation.
   */
  set(channel: DesktopUpdateChannel): Promise<DesktopChannelChangeResult>
  /** @returns The result of explicitly confirming nightly eligibility and selecting nightly. */
  unlockNightly(): Promise<DesktopChannelChangeResult>
  /**
   * @param listener - Receives changes made from any Desktop window.
   * @returns Removes this window's subscription.
   */
  subscribe(listener: (state: DesktopChannelState) => void): () => void
}
