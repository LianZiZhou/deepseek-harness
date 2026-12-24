/** Shows the terminal the user opened from the running page once its Session is on screen. */

import { useEffect, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { RunningTerminal } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'

/** A terminal waiting for its Session to be displayed. */
export type RequestedTerminal = Pick<RunningTerminal, 'id' | 'sessionId'>

/** The plugin owns tab placement; the component only ties it to the displayed Session. */
export interface TerminalOpenerInjected {
  readonly hooks: { readonly requested: ObservableSnapshot<RequestedTerminal | undefined> }
  /** Show the requested terminal in this Session's Sidebar and drop the request. */
  readonly reveal: () => void
}

/**
 * Reveal a requested terminal from the Session header, whose commit is the first at which the Session's Sidebar
 * accepts tabs.
 * @param props - the request and its action.
 * @returns nothing; the effect is the whole component.
 */
export function TerminalOpener({ useRequested, reveal }: PropsRuntime<'conversation.session.header.actions'> & InjectFace<TerminalOpenerInjected>): ReactNode {
  const requested = useRequested(value => value)
  useEffect(() => { if (requested !== undefined) reveal() }, [requested, reveal])
  return null
}
