/**
 * 一代 Host 向下一代移交 Session、后台命令和终端所需的能力，由 Desktop Host 和 Web worker 共用。
 * 父进程只需要格式号时使用 `@deepseek-ai/dsh/host-handoff/formats`，避免加载应用服务。
 * @module @deepseek-ai/dsh/host-handoff
 */

export { HANDOFF_FORMATS, incompatibleHandoff, type HandoffFormats } from './formats.ts'
export type { DesktopHostActivity, DesktopKeeperMessage, DesktopUpdateTaskAction } from './types.ts'
export { installDesktopUpdateTaskControl, isDesktopUpdateTaskAction, type DesktopUpdateTaskControlOptions } from './update-tasks.ts'
export { DesktopUpdateTaskError, type DesktopUpdateTaskErrorCode } from './update-task-error.ts'
export { holdScheduleStart } from './schedule-hold.ts'
export { parkedSessionsDomain } from './parked-sessions.ts'
export { AdoptedWork, incompatibleKeepers, type AdoptedWorkOptions } from './kept-work/adopted-work.ts'
export { KeeperLinks, type AnnouncedKeeper, type KeeperChannel, type KeeperLinkEnd } from './kept-work/keeper-links.ts'
export { WorkKeeper } from './kept-work/keeper.ts'
export {
  followerRequests, keeperRequests, keptUnitsSchema, KEPT_WORK_VERSION, type KeptUnits, type TerminalKey,
} from './kept-work/messages.ts'
export {
  answerRequests, PeerGoneError, RequestPeer, type PeerFrame, type PeerHandler, type RequestHandlers, type RequestSet,
} from './kept-work/request-peer.ts'
