/**
 * Types Electron Main compiles against for the exchanges it runs with this Host process. The shared-texture control
 * messages are the first: they are the only traffic the child-process channel carries for textures, because frames,
 * their delivery replies, and their settlements travel on the hop addon's native connection. Neither side trusts the
 * other: each validates every message it receives at runtime, so this module only keeps one declaration of a message
 * set. It is not a plugin API: plugins use `ctx.sharedTexture` from `@deepseek-ai/dsh-shared-texture`.
 */
import type { DesktopUpdateActivity } from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { SharedTextureCapabilities } from '@deepseek-ai/dsh-shared-texture'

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

/** Host → Main answer to one update control request, correlated by its positive safe-integer `requestId`. */
export type DesktopUpdateTaskReply = {
  type: 'update-tasks'
  requestId: number
  /** Activity after the action completed. */
  activity: DesktopHostActivity
  error?: never
} | {
  type: 'update-tasks'
  requestId: number
  /** A failed action reports no activity, so it never reads as an idle Host. */
  activity: null
  error: string
}

/** Host control request; Main validates every field before Electron or native work. */
export type SharedTextureHostRequest =
  | { op: 'capabilities' }
  | {
    /** Main replies with the LUID text of Chromium's compositor adapter or null; see `SharedTextureService.adapterLuid`. */
    op: 'adapter-luid'
    /** Deadline in milliseconds for exporting the compositor texture whose adapter Main reads. */
    timeoutMs: number
  }

/** Main's capabilities: what the `sharedTexture` service reports, plus what the Host needs to reach Main. */
export interface SharedTextureMainCapabilities extends SharedTextureCapabilities {
  /** Electron main process. */
  pid: number
  /** Hop addon the Desktop Host loads; present on macOS and Windows whenever textures are supported. */
  hop?: { addon: string }
  /**
   * Ingress endpoint the hop connects to; it accepts the requesting Host process only and lives as long as that
   * process. Present on macOS and Windows whenever textures are supported.
   */
  ingress?: { endpoint: string }
}

/** Host → Main message on the Desktop Host child-process channel; `requestId` is a positive safe integer unique per Host. */
export interface SharedTextureHostMessage {
  type: 'shared-texture'
  requestId: number
  request: SharedTextureHostRequest
}

/** Main → Host reply correlated by `requestId`; exactly one of `value` and `error` is present. */
export interface SharedTextureMainReply {
  type: 'shared-texture'
  requestId: number
  value?: unknown
  error?: string
}

/** Host → Main request for a CPU profile of the main window's renderer; `requestId` is a positive safe integer unique per Host. */
export interface RendererProfileRequest {
  type: 'renderer-profile'
  requestId: number
  /** Recording length in milliseconds. */
  durationMs: number
}

/** Main → Host reply correlated by `requestId`; exactly one of `profile` and `error` is present. */
export interface RendererProfileReply {
  type: 'renderer-profile'
  requestId: number
  /** V8 `Profiler.Profile` object. */
  profile?: unknown
  error?: string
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

/** Main → Host: stop the application; with `keepWork`, leave its commands and terminals running for the next Host. */
export interface DesktopHostShutdownRequest {
  type: 'shutdown'
  keepWork?: true
}

/** Host → Main: the application is disposed. */
export interface DesktopHostShutdownComplete {
  type: 'shutdown-complete'
  /** Present when this process stays behind and keeps the described work. */
  units?: unknown
}
