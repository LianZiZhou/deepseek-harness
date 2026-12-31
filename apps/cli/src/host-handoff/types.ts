/**
 * Host 与其父进程交换的更新控制和 keeper 中继类型。Electron Main 和 Web 父进程只引用类型，并自行校验收到的每条消息。
 * @module @deepseek-ai/dsh/host-handoff/types
 */
import type { DesktopUpdateActivity } from '@deepseek-ai/dsh-client-ui-settings-general/types'

/**
 * Update control Main runs against this Host:
 * - `inspect` only reads the activity;
 * - `hold` stops root Agents at their next step boundary until `release`, `unlock`, or a lease that each `hold` renews;
 * - `lock` refuses new API requests, `unlock` admits them again and ends a hold;
 * - `park` ends the held turns after storing what continues them in a later Host process;
 * - `resume` continues the parked Sessions, at most once each.
 */
export type DesktopUpdateTaskAction = 'inspect' | 'hold' | 'release' | 'lock' | 'unlock' | 'park' | 'resume'

/** Work this Host has when Main asks. */
export interface DesktopHostActivity extends DesktopUpdateActivity {
  /** The part of `tasks` and `terminals` that ends with this Host; the next one continues the rest. */
  readonly ending: Pick<DesktopUpdateActivity, 'tasks' | 'terminals'>
}

/**
 * Messages about Host processes that keep commands and terminals running after an update replaced them. Main relays
 * `frame` between the current Host and each keeper without reading it, because the two may run releases newer than Main.
 */
export type DesktopKeeperMessage =
  /** Main → new Host, first message: the keepers it follows. `units` is what the keeper sent with its shutdown. */
  | { type: 'keepers'; keepers: { keeper: number; units: unknown; lost: boolean }[] }
  /** Main → current Host: a keeper ended. */
  | { type: 'keeper-gone'; keeper: number }
  /** Both directions; `keeper` names the other process on the current Host's side and is absent on the keeper's side. */
  | { type: 'keeper-frame'; keeper?: number; frame: unknown }
  /** Keeper → Main: what it keeps now, sent when that changes after its shutdown. */
  | { type: 'keeper-units'; units: unknown }
