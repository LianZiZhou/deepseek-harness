/** Model-context inspection: the history and request state the next model call of one Session reads. */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Message, MessageSource } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { SessionContextMessage, SessionContextValue } from './types.ts'

/**
 * Read the model context of one live Session. Messages are the derived
 * history in surface order, each paired with the seq, type, and time of the
 * event that produced it, the kind of its producer source, and the origin of
 * its author; a plugin message projection (an offloaded image, say) appears as
 * projected. The Session's header origin classifies a subagent or side Session.
 * A message whose source names a sending Session takes that Session's header
 * origin, read from the live Session or persistence once per sender; other
 * messages take the read Session's own.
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
  const own = authorOrigin(session.header)
  const senders = new Map<SessionId, Promise<SessionContextMessage['origin']>>()
  const originOf = (message: Message): Promise<SessionContextMessage['origin']> => {
    const sender = senderOf(message.source)
    if (sender === undefined || sender === session.id) return Promise.resolve(own)
    let origin = senders.get(sender)
    if (origin === undefined) {
      origin = senderOrigin(ctx, sender)
      senders.set(sender, origin)
    }
    return origin
  }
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
    messages.push(contextMessage(seq, event, message, message !== original, await originOf(message)))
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

/** A subagent Session's author is a subagent; every other Session's author is the main agent of its tree. */
function authorOrigin(header: SessionHeader): 'main' | 'subagent' {
  return header.origin === 'subagent' ? 'subagent' : 'main'
}

/**
 * Sending Session named by a message source. Source kinds are merge-extensible,
 * so attribution reads the sender fields producers record: `senderSessionId`
 * (Agent messages and settled-child notices) or `senderId` (Team mailbox deliveries).
 */
function senderOf(source: MessageSource): SessionId | undefined {
  const sender = 'senderSessionId' in source ? source.senderSessionId : 'senderId' in source ? source.senderId : undefined
  // Durable source fields are Session ids by their producers' contracts.
  return typeof sender === 'string' ? brandString<SessionId>(sender) : undefined
}

/** Author origin of a sending Session, or `undefined` when neither the live registry nor persistence has its header. */
async function senderOrigin(ctx: Context, sender: SessionId): Promise<SessionContextMessage['origin']> {
  const header = ctx.sessions.get(sender)?.header ?? (await ctx.get('sessionPersistence')?.stat(sender))?.header
  return header === undefined ? undefined : authorOrigin(header)
}

function contextMessage(
  seq: number, event: SessionEvent, message: Message, projected: boolean, origin: SessionContextMessage['origin'],
): SessionContextMessage {
  return {
    seq,
    event: event.type,
    time: event.time,
    role: message.role,
    sourceKind: message.source.kind,
    ...origin === undefined ? {} : { origin },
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
