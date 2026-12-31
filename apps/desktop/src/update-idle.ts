/** 判断现在能否重启：按用户选择的空闲条件评估 Host 活动，并在安全点暂停 Agent。 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { resolveDurationMs } from './duration-env.ts'
import type { DesktopHostActivity } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopUpdateActivity, DesktopUpdateKind, DesktopUpdatePreferences } from './ipc.ts'

/** `holdable` 表示只剩可以在下一个安全点暂停的 Agent。 */
export type DesktopIdleReadiness = 'ready' | 'holdable' | 'busy'

/** 评估空闲条件所需的一次采样。 */
export interface DesktopIdleSample {
  /** 该条件要等待的活动，见 {@link DesktopUpdateIdle}。 */
  readonly activity: DesktopUpdateActivity
  /** 系统最近一次键盘或鼠标输入距今的秒数。 */
  readonly systemIdleSeconds: number
  /** 本地时间的小时，0 到 23。 */
  readonly hour: number
}

type DesktopIdlePreferences = Pick<DesktopUpdatePreferences, 'idle' | 'awayMinutes' | 'nightStartHour' | 'nightEndHour'>

/** 安全点暂停的时间限制。 */
export interface DesktopHoldConfig {
  /** 续期间隔，须明显短于 Host 的暂停租约。 */
  readonly renewMs: number
  /** 一次尝试等待所有 Agent 到达安全点的最长时间。 */
  readonly timeoutMs: number
  /** 一次尝试超时后，再次暂停 Agent 前的等待时间。 */
  readonly retryMs: number
  /** 用户停止键盘输入多久后才自动重启，重启会重新加载窗口。 */
  readonly typingPauseMs: number
}

/** Host 的暂停租约为 15 秒，续期失败几次后 Agent 会自行继续。 */
const HOLD_RENEW_MS = 2_000

/**
 * 读取安全点暂停的时间限制。
 * @param env - 桌面端进程环境变量。
 * @returns 已验证的毫秒数。
 */
export function resolveDesktopHoldConfig(env: NodeJS.ProcessEnv): DesktopHoldConfig {
  return {
    renewMs: HOLD_RENEW_MS,
    timeoutMs: resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_HOLD_TIMEOUT_MS', 120_000),
    retryMs: resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_HOLD_RETRY_MS', 300_000),
    typingPauseMs: resolveDurationMs(env, 'DSH_DESKTOP_UPDATE_TYPING_PAUSE_MS', 5_000),
  }
}

/**
 * @param hour - 本地时间的小时，0 到 23。
 * @param start - 开始整点，包含在时段内。
 * @param end - 结束整点，不包含在时段内。
 * @returns 是否在时段内；开始晚于结束时跨越午夜，两者相等表示全天。
 */
export function isNightHour(hour: number, start: number, end: number): boolean {
  if (start === end) return true
  if (start < end) return hour >= start && hour < end
  return hour >= start || hour < end
}

/**
 * 只有旧进程存活且候选能接管时，才排除可移交的命令和终端。
 * @param activity - Host 最近一次报告的活动。
 * @param includeKept - 是否连可移交的工作也一起统计。
 * @returns 只包含重启会中断的后台任务和终端的活动，Agent 不变。
 */
export function interruptedActivity(
  { agents, held, tasks, terminals, ending }: DesktopHostActivity, includeKept: boolean,
): DesktopUpdateActivity {
  return { agents, held, ...includeKept ? { tasks, terminals } : ending }
}

/**
 * @param activity - Host 最近一次报告的活动。
 * @returns 重启会中断的工作是否存在；停在安全点的 Agent 也计入。
 */
export function hasDesktopActivity(activity: DesktopUpdateActivity): boolean {
  return activity.agents > 0 || activity.tasks > 0 || activity.terminals
}

/**
 * @param activity - Host 最近一次报告的活动。
 * @returns 中断提示要说明的工作，会话优先于后台作业和本地终端；没有工作时为 null。
 */
export function desktopActiveWork(activity: DesktopUpdateActivity): 'session' | 'background' | null {
  if (activity.agents > 0) return 'session'
  return hasDesktopActivity(activity) ? 'background' : null
}

/**
 * 按空闲条件评估一次采样。
 * @param preferences - 用户选择的条件及其参数。
 * @param sample - Host 活动、系统空闲时间和本地时间。
 * @returns 可以重启、需要先暂停 Agent，或继续等待。
 */
export function evaluateDesktopIdle(preferences: DesktopIdlePreferences, sample: DesktopIdleSample): DesktopIdleReadiness {
  const { activity } = sample
  const quiet = hasDesktopActivity(activity) ? 'busy' : 'ready'
  switch (preferences.idle) {
    case 'agents': return activity.agents === 0 ? 'ready' : 'busy'
    case 'quiet': return quiet
    case 'safe-point': {
      if (activity.tasks > 0 || activity.terminals) return 'busy'
      return activity.held === activity.agents ? 'ready' : 'holdable'
    }
    case 'away': return sample.systemIdleSeconds >= preferences.awayMinutes * 60 ? quiet : 'busy'
    case 'night': return isNightHour(sample.hour, preferences.nightStartHour, preferences.nightEndHour) ? quiet : 'busy'
    default: return assertNever(preferences.idle, 'desktop idle condition')
  }
}

/** 主进程提供的读数和操作。 */
export interface DesktopUpdateIdleSource {
  preferences(): DesktopIdlePreferences
  /** 与 Host 活动无关的条件，例如没有打开对话框且工作区可用。 */
  allowed(): boolean
  /** Host 不可用时拒绝。 */
  tasks(action: 'inspect' | 'hold' | 'release'): Promise<DesktopHostActivity>
  /** 当前下载和运行中的 Host 是否支持交接。 */
  canKeepWork(kind: DesktopUpdateKind): boolean
  /** 仅依赖 Session 持久化的恢复是否可用，和保留命令进程分开判断。 */
  canParkSessions(kind: DesktopUpdateKind): boolean
  systemIdleSeconds(): number
  /** 仅在等待的活动变化时调用。 */
  changed(activity: DesktopUpdateActivity): void
}

/**
 * 保存最近一次活动，并保证同一时间只有一次安全点暂停。`agents` 和 `safe-point` 不等此次更新能保留的命令和终端；
 * 其他条件要求全部任务结束，因此仍等待它们。
 */
export class DesktopUpdateIdle {
  private latest: DesktopUpdateActivity | undefined
  private nextHold = -Infinity

  /**
   * @param source - 主进程提供的读数和操作。
   * @param config - 已验证的暂停时间限制。
   */
  constructor(private readonly source: DesktopUpdateIdleSource, private readonly config: DesktopHoldConfig) {}

  /** 最近一次检查时空闲条件要等待的活动，首次检查前为 undefined。 */
  get activity(): DesktopUpdateActivity | undefined { return this.latest }

  /**
   * 在不暂停 Agent 的情况下评估空闲条件。
   * @param kind - 等待应用的更新。
   * @returns 可以重启、可以尝试暂停，或继续等待；暂停超时后的重试间隔内不返回 `holdable`。
   */
  async inspect(kind: DesktopUpdateKind): Promise<DesktopIdleReadiness> {
    if (!this.source.allowed()) return 'busy'
    const readiness = this.evaluate(kind, await this.source.tasks('inspect'))
    return readiness === 'holdable' && performance.now() < this.nextHold ? 'busy' : readiness
  }

  /**
   * 评估锁定请求后重新读取的活动。
   * @param kind - 准备应用的更新。
   * @param activity - `lock` 返回的活动。
   * @returns 是否仍可自动重启。
   */
  confirm(kind: DesktopUpdateKind, activity: DesktopHostActivity): boolean {
    return this.evaluate(kind, activity) === 'ready'
  }

  /**
   * 暂停所有 Agent，直到它们都停在安全点。成功后 Host 保持暂停，调用方须在租约到期前锁定请求。
   * @param kind - 等待应用的更新。
   * @param signal - 有更优先的重启或新偏好时中止。
   * @returns 是否全部停下；其他结果都已要求 Host 继续运行 Agent。
   */
  async hold(kind: DesktopUpdateKind, signal: AbortSignal): Promise<boolean> {
    const deadline = performance.now() + this.config.timeoutMs
    let held = false
    try {
      for (;;) {
        const activity = await this.source.tasks('hold')
        const readiness = this.evaluate(kind, activity)
        if (signal.aborted || readiness === 'busy') return false
        if (readiness === 'ready') { held = true; return true }
        if (performance.now() >= deadline) {
          this.nextHold = performance.now() + this.config.retryMs
          return false
        }
        await delay(this.config.renewMs, signal)
      }
    } finally {
      // 释放失败时，Host 会在租约到期后自行继续。
      if (!held) {
        await this.source.tasks('release').then((activity) => { this.observe(kind, activity) })
          .catch((error: unknown) => { console.warn('desktop update: could not release agents', error) })
      }
    }
  }

  private observe(kind: DesktopUpdateKind, reported: DesktopHostActivity): DesktopUpdateActivity {
    const { idle } = this.source.preferences()
    const activity = interruptedActivity(reported, !this.source.canKeepWork(kind) || !(idle === 'agents' || idle === 'safe-point'))
    const previous = this.latest
    this.latest = activity
    if (previous === undefined || previous.agents !== activity.agents || previous.held !== activity.held
      || previous.tasks !== activity.tasks || previous.terminals !== activity.terminals) this.source.changed(activity)
    return activity
  }

  private evaluate(kind: DesktopUpdateKind, reported: DesktopHostActivity): DesktopIdleReadiness {
    const activity = this.observe(kind, reported)
    if (!this.source.allowed()) return 'busy'
    // 交接不可用时，不能在仅等待 Agent 的策略下静默结束本可移交的工作。
    if (reported.agents > 0 && !this.source.canParkSessions(kind)) return 'busy'
    if (!this.source.canKeepWork(kind) && (reported.tasks > reported.ending.tasks
      || (reported.terminals && !reported.ending.terminals))) {
      return 'busy'
    }
    const preferences = this.source.preferences()
    return evaluateDesktopIdle(preferences, {
      activity,
      // 部分 Linux 桌面不提供系统空闲时间，只在需要时读取。
      systemIdleSeconds: preferences.idle === 'away' ? this.source.systemIdleSeconds() : 0,
      hour: new Date().getHours(),
    })
  }
}

/** 中止时提前结束，调用方随后检查信号。 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return }
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}
