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

/** What a message is to its receiver: a new subagent's initial task, a later agent message, or a settlement notice. */
export type SubagentDebuggerMessageType = 'task' | 'message' | 'settlement'

/** The subagent a message concerns, as the browser receives it. */
export interface SubagentDebuggerSubject {
  /** The subagent's Session id; absent for an initial task, which precedes child identity. */
  readonly id?: SessionId
  /** Model-facing name; for an initial task, the requested name or the task label. */
  readonly name: string
  /** Short task label given at creation; absent when the Host knows none. */
  readonly label?: string
  /** Backend and creation position; absent while the subagent is not resident. */
  readonly placement?: {
    /** Registered backend recorded at creation. */
    readonly provider: string
    /** Whether the subagent runs as a local Agent rather than an external execution. */
    readonly local: boolean
    /** Model-facing name of the subagent's direct creator. */
    readonly creatorName: string
    /** Creation depth below the tree root: 1 for a child of the root. */
    readonly depth: number
  }
  /** Why the subagent ended, such as `completed` or `error`; present only on a settlement notice. */
  readonly stopReason?: string
}

/** One held or observed message, as the browser receives it. */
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
  /** The subagent this message starts, addresses, or comes from. */
  readonly subagent: SubagentDebuggerSubject
  /**
   * The preferences do not hold this message and only show it: the Host has
   * already delivered it and ignores the answer. The browser answers at once.
   */
  readonly readOnly: boolean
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
     * answers, or show a read-only message the Host delivers without waiting.
     * Return a decision to claim a held message or call `next()` to deliver
     * the original. Scope-filtered dispatch keys the carrier by the tree root
     * Agent.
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
