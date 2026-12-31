/** Failures of the Desktop update control actions. */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** Failure class of one update control action. */
export type DesktopUpdateTaskErrorCode =
  | 'DESKTOP_UPDATE_HOST_STOPPING'
  | 'DESKTOP_UPDATE_SERVICES_UNAVAILABLE'
  /** Another lock or an unlock replaced the admission lock this action relied on. */
  | 'DESKTOP_UPDATE_LOCK_SUPERSEDED'
  | 'DESKTOP_UPDATE_NOT_LOCKED'
  /** Work that cannot be carried over is still running. */
  | 'DESKTOP_UPDATE_WORK_RUNNING'
  /** Session persistence did not acknowledge a Session's log. */
  | 'DESKTOP_UPDATE_SESSION_UNSAVED'
  /** Strict mode: an admitted request or a scheduled delivery did not finish in time; new ones are admitted again. */
  | 'DESKTOP_UPDATE_REQUESTS_PENDING'
  | 'DESKTOP_UPDATE_SCHEDULE_PENDING'
  /** Strict mode: this version cannot continue the work of an earlier process, which keeps running. */
  | 'DESKTOP_UPDATE_KEEPER_INCOMPATIBLE'

/** A refused or failed update control action; the Host keeps running. */
export class DesktopUpdateTaskError extends HarnessError {
  declare readonly code: DesktopUpdateTaskErrorCode

  /**
   * @param message - diagnostic reported to the shell.
   * @param code - failure class.
   * @param options - underlying cause.
   */
  // oxlint-disable-next-line no-useless-constructor -- narrows `code` to the closed union
  constructor(message: string, code: DesktopUpdateTaskErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}
