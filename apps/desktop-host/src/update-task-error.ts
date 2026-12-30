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

/** A refused or failed update control action; the Host keeps running. */
export class DesktopUpdateTaskError extends HarnessError {
  declare readonly code: DesktopUpdateTaskErrorCode

  /**
   * @param message - diagnostic reported to the shell.
   * @param code - failure class.
   */
  // oxlint-disable-next-line no-useless-constructor -- narrows `code` to the closed union
  constructor(message: string, code: DesktopUpdateTaskErrorCode) {
    super(message, code)
  }
}
