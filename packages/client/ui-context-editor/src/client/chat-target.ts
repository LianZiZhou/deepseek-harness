/** The model-history messages a Chat row presents within an edited snapshot. */

import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { EditMessage, EditSnapshot } from './model.ts'

/** The model-history message a Chat row presents. */
export type ChatEditTarget =
  /** A user, steering, context, or assistant row: one message. */
  | { readonly kind: 'message'; readonly message: EditMessage }
  /** A tool row: the call block in its assistant message and the answering result message, when logged. */
  | { readonly kind: 'call'; readonly callId: string; readonly owner: EditMessage; readonly result: EditMessage | undefined }

/**
 * Resolve the message a Chat row presents within the edited snapshot.
 * @param node - the Chat row's Node.
 * @param snapshot - the model context staged changes address.
 * @returns the row's target, or `undefined` for rows that present no model-history message the snapshot holds.
 */
export function chatEditTarget(node: ChatNode, snapshot: EditSnapshot): ChatEditTarget | undefined {
  const message = (seq: number | undefined): ChatEditTarget | undefined => {
    const found = seq === undefined ? undefined : snapshot.bySeq[seq]
    return found === undefined ? undefined : { kind: 'message', message: found }
  }
  switch (node.kind) {
    case 'user':
    case 'steering':
    case 'context':
      return message(node.data.seq)
    case 'assistant-step':
      return message(node.data.finalNode?.seq)
    case 'tool-call': {
      const callId = node.data.root.callId
      const ownerSeq = snapshot.callOwner[callId]
      const owner = ownerSeq === undefined ? undefined : snapshot.bySeq[ownerSeq]
      const resultSeq = snapshot.callResult[callId]
      return owner === undefined
        ? undefined
        : { kind: 'call', callId, owner, result: resultSeq === undefined ? undefined : snapshot.bySeq[resultSeq] }
    }
    // Other rows present notices, commands, and turn chrome rather than model-history messages.
    default:
      return undefined
  }
}

/**
 * The messages a target presents, in display order.
 * @param target - a Chat row's target.
 * @returns the message, or the call's owner and its result.
 */
export function targetMessages(target: ChatEditTarget): EditMessage[] {
  return target.kind === 'message' ? [target.message] : [target.owner, ...target.result === undefined ? [] : [target.result]]
}

/**
 * The message an insert after the row follows: the last message the row presents.
 * @param target - a Chat row's target.
 * @returns its seq.
 */
export function targetTail(target: ChatEditTarget): number {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- a target presents at least one message.
  return targetMessages(target).at(-1)!.seq
}
