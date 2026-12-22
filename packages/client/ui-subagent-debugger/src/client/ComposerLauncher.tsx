/**
 * The launcher in a started Session: a row at the top of the composer area.
 * The row is part of that area's height, so the transcript, the
 * back-to-bottom button, and the Session panel make room for it. Every other
 * page shows the floating launcher of {@link DebuggerWindow}.
 */

import { useCallback, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconWindowOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { DebuggerWindowInjected } from './DebuggerWindow.tsx'
import { launcherOf } from './launcher.ts'
import css from './ComposerLauncher.module.css'

/** Launcher state, the window opener, and the report that hides the floating launcher. */
export interface ComposerLauncherInjected extends Pick<DebuggerWindowInjected, 'setOpen'> {
  hooks: Pick<DebuggerWindowInjected['hooks'], 'debugger' | 'debuggerPopup'>
  /**
   * Report whether the composer area of the main Conversation holds the launcher.
   * @param docked - whether it does.
   */
  setDocked: (docked: boolean) => void
}

/** Props of the `conversation.input.dock` entry. */
export type ComposerLauncherProps =
  PropsRuntime<'conversation.input.dock'> & PropsLocale<'subagentDebugger'> & InjectFace<ComposerLauncherInjected>

/**
 * Find the composer area that holds a dock entry.
 * @param entry - an element rendered in the dock, or null after unmount.
 * @returns the area, or null for a Conversation embedded in the right sidebar.
 */
function mainComposerSeat(entry: HTMLElement | null): HTMLElement | null {
  const seat = entry?.closest<HTMLElement>('[data-composer-seat]') ?? null
  return seat?.closest('[data-conversation-variant="embedded"]') == null ? seat : null
}

/**
 * Render the launcher row while the window is closed and has something to show.
 * It renders into the composer area rather than the dock, because an approval, a
 * question, or a subagent's read-only notice hides the dock and the messages keep waiting.
 * @param props - window state, popup state, Session access, actions, and locale.
 * @returns an anchor that locates the composer area, and the row.
 */
export function ComposerLauncher(
  { useSession, useDebugger, useDebuggerPopup, setOpen, setDocked, t }: ComposerLauncherProps,
): ReactNode {
  const [seat, setSeat] = useState<HTMLElement | null>(null)
  const locate = useCallback((entry: HTMLElement | null) => { setSeat(mainComposerSeat(entry)) }, [])
  // The new-task screen centers its composer; the floating launcher stays clear of it.
  const started = useSession(session => !session.blank)
  const docked = started && seat !== null
  useLayoutEffect(() => {
    if (!docked) return
    setDocked(true)
    return () => { setDocked(false) }
  }, [docked, setDocked])
  const state = useDebugger(value => value)
  const popup = useDebuggerPopup(value => value)
  const launcher = launcherOf(state, popup, t)
  const reopen = useCallback(() => { setOpen(true) }, [setOpen])
  return (
    <>
      <span ref={locate} hidden />
      {docked && launcher !== undefined && createPortal(
        <div className={css.dock}>
          <button type="button" className={css.bar} onClick={reopen}>
            <StateDot state={launcher.waiting ? 'warning' : 'idle'} />
            <span className={css.label}>{launcher.label}</span>
            <IconWindowOutlineRegular size={14} className={css.icon} />
          </button>
        </div>,
        seat,
      )}
    </>
  )
}
