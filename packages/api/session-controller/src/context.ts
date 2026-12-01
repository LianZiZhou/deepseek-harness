/** Model-context inspection: the history and request state the next model call of one Session reads. */

import type { Context } from '@deepseek-ai/cordis'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Message } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SessionContextMessage, SessionContextValue } from './types.ts'

/**
 * Read the model context of one live Session. Messages are the derived
 * history in surface order, each paired with the seq, type, and time of the
 * event that produced it and the kind of its producer source; a plugin message
 * projection (an offloaded image, say) appears as projected. The Session's
 * header origin classifies a subagent or side Session.
 * The request header is the latest logged one. The `next` preview runs a
 * side-effect-free prompt assembly, showing the system prompt and tools the
 * next step would log when they differ from the logged ones.
 * @param ctx - Host context carrying the optional system-prompt service.
 * @param agent - live Agent whose Session is read.
 * @returns the context snapshot at the Session's current last seq.
 */
export async function readSessionContext(ctx: Context, agent: Agent): Promise<SessionContextValue> {
  const session = agent.session
  // oxlint-disable-next-line typescript/no-deprecated -- Inspection reads the complete live log once.
  const events = session.snapshotEvents()
  const derived = new Map<string, Message>(session.deriveMessages().map(message => [message.id, message]))
  const messages: SessionContextMessage[] = []
  for (const seq of session.surface.nodes) {
    // Surface nodes are seqs of this log by construction.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const event = events[seq]!
    // Without projections this is the producing event's own message; empty messages send nothing.
    const original = deriveEventMessage(event)
    if (original === null) continue
    // Projections keep message identity, so every nonempty node is in the derived history.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const message = derived.get(original.id)!
    messages.push(contextMessage(seq, event, message, message !== original))
  }
  const header = session.requestHeader()
  const value: SessionContextValue = {
    cursor: events.length - 1,
    ...session.header.origin === undefined ? {} : { origin: session.header.origin },
    messages,
    ...header === undefined ? {} : { request: json(header) },
  }
  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt === undefined) return value
  // The service is optional, so its module loads only when it is composed.
  const { renderPrompt } = await import('@deepseek-ai/dsh-system-prompt')
  const assembly = await systemPrompt.assemble({ ...assembleContextFor(agent), preview: true })
  return { ...value, next: { systemPrompt: renderPrompt(assembly), tools: json(assembly.tools) } }
}

function contextMessage(seq: number, event: SessionEvent, message: Message, projected: boolean): SessionContextMessage {
  return {
    seq,
    event: event.type,
    time: event.time,
    role: message.role,
    sourceKind: message.source.kind,
    content: json(message.content),
    ...message.role === 'tool'
      ? { toolCallId: message.toolCallId, isError: message.isError === true }
      : {},
    ...projected ? { projected: true } : {},
  }
}

/** Session values are lossless JSON by the Session append contract; this re-types them for the wire. */
function json(value: object): JsonValue {
  return value as JsonValue
}
