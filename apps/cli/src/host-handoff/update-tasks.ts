/** Update admission, step holds, and task inspection for a Host that another process replaces. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AdoptedWork } from './kept-work/adopted-work.ts'
import { ParkedSessions } from './parked-sessions.ts'
import { SafePointGate } from './safe-point.ts'
import type { DesktopHostActivity, DesktopUpdateTaskAction } from './types.ts'
import { inspectUpdateActivity, updateTaskServices } from './update-activity.ts'
import { ScheduleHold } from './schedule-hold.ts'
import { DesktopUpdateTaskError } from './update-task-error.ts'

const REQUEST_DRAIN_MS = 2_000
const IDLE_GRACE_MS = 500
/** With the request drain it stays below the shell's 10-second deadline for one action. */
const SCHEDULE_DRAIN_MS = 5_000
/** Longer than several renewals by the shell, so one delayed renewal does not release the Agents. */
const HOLD_LEASE_MS = 15_000

const UPDATE_TASK_ACTIONS: ReadonlySet<unknown> = new Set<DesktopUpdateTaskAction>([
  'inspect', 'hold', 'release', 'lock', 'unlock', 'park', 'resume',
])

/**
 * Validate an action received from the shell.
 * @param value - `action` field of an `update-tasks` message.
 * @returns whether the Host implements the action.
 */
export function isDesktopUpdateTaskAction(value: unknown): value is DesktopUpdateTaskAction {
  return UPDATE_TASK_ACTIONS.has(value)
}

/** Timing of the update control. */
export interface DesktopUpdateTaskControlOptions {
  /** Milliseconds after the latest `hold` before held Agents continue by themselves; 15 seconds by default. */
  readonly holdLeaseMs?: number
  /** Commands and terminals that earlier Host processes keep; `resume` lists the commands again. */
  readonly adopted?: AdoptedWork
  /**
   * Refuse a handoff that would interrupt accepted work, instead of going on after the bounded wait. `hold` then also
   * pauses scheduled deliveries, a `lock` whose requests or deliveries do not finish fails and unlocks the Host, and
   * `park` refuses while a terminal runs that no later Host can continue.
   */
  readonly strict?: boolean
}

/**
 * Register update admission on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal removes the listeners and makes every later action reject.
 * @param options - Hold timing and the work of earlier Host processes.
 * @returns Runner of the {@link DesktopUpdateTaskAction} actions, which reports the activity after each one. `lock`
 * refuses new API requests and scheduled deliveries, and allows bounded time for admitted ones. `park` and `resume` run
 * one at a time; the other actions do not wait for them, so an `unlock` during `park` cancels it and continues the
 * stopped turns.
 */
export function installDesktopUpdateTaskControl(
  ctx: Context, options: DesktopUpdateTaskControlOptions = {},
): (action: DesktopUpdateTaskAction) => Promise<DesktopHostActivity> {
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort(new DesktopUpdateTaskError('desktop update: Host is stopping', 'DESKTOP_UPDATE_HOST_STOPPING')) })
  /** Present while new API requests are refused; aborted once another lock or an unlock replaces it. */
  let admission: AbortController | undefined
  const strict = options.strict === true
  const schedule = new ScheduleHold(ctx, SCHEDULE_DRAIN_MS)
  const gate = new SafePointGate(ctx, options.holdLeaseMs ?? HOLD_LEASE_MS, () => {
    if (admission === undefined) schedule.release()
  })
  const sessions = new ParkedSessions(ctx, gate, lifetime.signal)
  let transfer: Promise<void> = Promise.resolve()
  const pendingRequests = new Set<Promise<void>>()
  ctx.on('connection/request', async (_request, response, next) => {
    if (admission !== undefined) {
      response.writeHead(503)
      response.end()
      return
    }
    const finished = Promise.withResolvers<void>()
    pendingRequests.add(finished.promise)
    try { await next() }
    finally { pendingRequests.delete(finished.promise); finished.resolve() }
  })

  const unlock = (): void => {
    admission?.abort(new DesktopUpdateTaskError('desktop update: admission lock was superseded', 'DESKTOP_UPDATE_LOCK_SUPERSEDED'))
    admission = undefined
    if (!gate.closed) schedule.release()
  }
  const drain = async (signal: AbortSignal): Promise<void> => {
    // A long-lived response must not consume the shell's entire IPC deadline.
    const idle = pendingRequests.size === 0
    const deadline = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => { deadline.resolve(undefined) }, idle ? IDLE_GRACE_MS : REQUEST_DRAIN_MS)
    try {
      if (idle) await deadline.promise
      else await Promise.race([Promise.all(pendingRequests), deadline.promise])
    } finally {
      clearTimeout(timer)
    }
    signal.throwIfAborted()
    if (strict && pendingRequests.size > 0) {
      throw new DesktopUpdateTaskError('desktop update: an admitted request is still running', 'DESKTOP_UPDATE_REQUESTS_PENDING')
    }
    // After the requests, which can change scheduled tasks.
    try {
      await schedule.drain()
    } catch (error) {
      if (strict) throw error
      ctx.logger.warn('desktop update: scheduled deliveries did not settle before the restart', error)
    }
    signal.throwIfAborted()
  }
  const lock = async (): Promise<void> => {
    // Checked first: a Host whose activity is unknown keeps serving requests.
    updateTaskServices(ctx)
    unlock()
    const { signal } = admission = new AbortController()
    try {
      await drain(signal)
    } catch (error) {
      // A lock that another action replaced no longer owns the admission.
      if (strict && !signal.aborted) {
        unlock()
        gate.release()
      }
      throw error
    }
  }
  /** Raised by each `release` and `unlock`, so that a `hold` still waiting for deliveries does not close the gate. */
  let releases = 0
  const release = (): void => {
    releases++
    gate.release()
  }
  const hold = async (): Promise<void> => {
    const issued = releases
    // Before the gate closes: a delivery can wait for a step that is running.
    if (strict && !schedule.active) {
      try {
        await schedule.drain()
      } catch (error) {
        schedule.release()
        throw error
      }
    }
    if (releases === issued) gate.hold()
  }
  const inTurn = (operation: () => Promise<void>): Promise<void> => {
    const done = transfer.then(operation)
    // The caller reports the failure; the next operation only waits for the end.
    transfer = done.catch(() => undefined)
    return done
  }

  return async (action) => {
    lifetime.signal.throwIfAborted()
    switch (action) {
      case 'inspect':
        break
      case 'hold':
        updateTaskServices(ctx)
        await hold()
        break
      case 'release':
        release()
        break
      case 'lock':
        await lock()
        break
      case 'unlock':
        unlock()
        release()
        break
      case 'park':
        await inTurn(async () => {
          if (admission === undefined) {
            throw new DesktopUpdateTaskError('desktop update: parking requires the admission lock', 'DESKTOP_UPDATE_NOT_LOCKED')
          }
          await sessions.park(admission.signal, strict)
        })
        break
      case 'resume':
        await inTurn(() => sessions.resume(async (resolveRoot) => { await options.adopted?.adoptJobs(resolveRoot) }))
        break
      /* v8 ignore next 2 -- the shell message is validated before dispatch */
      default:
        assertNever(action)
    }
    lifetime.signal.throwIfAborted()
    const activity = await inspectUpdateActivity(ctx, gate)
    return gate.closed ? activity : { ...activity, held: 0 }
  }
}
