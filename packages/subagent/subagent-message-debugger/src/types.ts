/**
 * Client-safe types of the subagent message debugger: the forwarded
 * `subagent-debugger/intercept` waterfall that holds one message between
 * agents until the browser answers, and the decision the browser returns.
 *
 * @module @deepseek-ai/dsh-client-ui-subagent-debugger/types
 */

import type { Agent } from '@deepseek-ai/dsh-agent/types'
import type { Scoped } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Way a held message travels: from a creator toward a subagent, or back. */
export type SubagentDebuggerDirection = 'main-to-sub' | 'sub-to-main'

/** A `request` gives an agent work; a `response` is a child's settlement notice to its creator. */
export type SubagentDebuggerKind = 'request' | 'response'

/** One held message, as the browser receives it. */
export interface SubagentDebuggerInterceptRequest {
  /** Root of the subagent tree; projected to its Client Context in transit. */
  readonly agent: Agent
  /** Host-minted id of this hold, unique per Host process. */
  readonly id: string
  readonly kind: SubagentDebuggerKind
  readonly direction: SubagentDebuggerDirection
  /** The message is a new subagent's initial task; interrupting it fails the subagent's start. */
  readonly initial: boolean
  readonly senderSessionId: SessionId
  /** Model-facing name of the sender (`lead` for the root). */
  readonly senderName: string
  /** Receiving Session; absent for an initial task, which precedes the subagent's identity. */
  readonly targetSessionId?: SessionId
  /** Model-facing name of the receiver; for an initial task, the requested name or the task label. */
  readonly targetName: string
  /** Text blocks of the message joined by blank lines. */
  readonly text: string
  /** Number of non-text blocks, such as images, that are delivered unchanged. */
  readonly attachments: number
  /** Ends the hold when the sender stops waiting or the tree closes. */
  readonly signal?: AbortSignal
}

/**
 * Browser answer for one held message. `send` without `text` delivers the
 * original blocks; `send` with `text` replaces every text block with that text
 * and keeps non-text blocks after it; `interrupt` stops the message.
 */
export type SubagentDebuggerDecision =
  | { readonly action: 'send'; readonly text?: string }
  | { readonly action: 'interrupt' }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Hold one message between agents of a subagent tree until a browser
     * answers. Return a decision to claim it or call `next()` to deliver the
     * original message. Scope-filtered dispatch keys the carrier by the tree
     * root Agent.
     * @param request - the held message and its endpoints.
     * @mode waterfall
     */
    'subagent-debugger/intercept'(
      this: Scoped<Agent>,
      request: SubagentDebuggerInterceptRequest,
      next: () => Promise<SubagentDebuggerDecision>,
    ): Promise<SubagentDebuggerDecision>
  }
}
