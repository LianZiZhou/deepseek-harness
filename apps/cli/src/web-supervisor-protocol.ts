/** Web 子进程与监听进程的控制消息；保留工作通道独立转发。 */

import type { HandoffFormats } from './host-handoff/formats.ts'

/** 只有同时支持相同控制协议及存储格式的代际才能交接。 */
export const WEB_HANDOFF_PROTOCOL = 1

/** 预检只读取配置，收到激活许可前不得挂载应用。 */
export type WebWorkerMessage =
  | { type: 'web-validated'; protocol: number; formats: HandoffFormats }
  | { type: 'web-listen'; host: string; port: number }
  | { type: 'web-ready' }
  | { type: 'web-hold-sockets' }
  | { type: 'web-released'; units?: unknown }
  | { type: 'web-resumed' }
  | { type: 'web-fatal'; message: string }

/** web-socket 附带未读套接字；取消排空必须等旧代确认结果。 */
export type WebParentMessage =
  | { type: 'web-activate' }
  | { type: 'web-bound'; port: number }
  | { type: 'web-bound'; error: string }
  | { type: 'web-socket' }
  | { type: 'web-drain' }
  | { type: 'web-sockets-held' }
  | { type: 'web-drain-cancel' }
  | { type: 'shutdown' }
