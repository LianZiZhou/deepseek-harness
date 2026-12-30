/** Current-surface projection and byte-bounded rendering. */

import { extractTextContent } from '@deepseek-ai/dsh-llm/message'

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { SessionSurfaceSnapshot } from '@deepseek-ai/dsh-session-query'
import { TextRetainer } from '@deepseek-ai/dsh-output-retention'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { OptionalSessionSeq, SessionId } from '@deepseek-ai/dsh-session'
import { stringifyTagSafeJson } from './serialization.ts'
import type { ReferencedConversationItem } from './types.ts'

interface ProjectedItem extends ReferencedConversationItem {
  checkpoint: boolean
  originalText: string
  omittedBytes: number
}

/**
 * How much of a source its `conversation` holds: `final-message` is the agent's last message of a completed session,
 * `conversation` is the bounded conversation, and `title` is nothing.
 */
export type ReferencedContent = 'final-message' | 'conversation' | 'title'

/** Captured source fields and projected conversation. */
export interface ReferencedSessionData {
  sessionId: SessionId
  label: string
  cwd: string | null
  capturedThroughSeq: OptionalSessionSeq
  conversation: ReferencedConversationItem[]
}

/** Snapshot data serialized inside the untrusted prompt. */
export interface ReferencedSessionPreview extends ReferencedSessionData {
  included: ReferencedContent
}

/** Retention facts stored beside the durable context. */
export interface ReferenceRetentionStats {
  compacted: boolean
  originalMessages: number
  retainedMessages: number
  omittedMessages: number
  omittedBytes: number
  truncated: boolean
}

/** Project current user/assistant conversation while excluding tools, reasoning, and injected context. */
function projectSessionConversation(snapshot: SessionSurfaceSnapshot): ProjectedItem[] {
  const conversation: ProjectedItem[] = []
  for (const event of snapshot.events) {
    switch (event.type) {
      case 'user/message': {
        const checkpoint = isCompactCheckpointSource(event.data.source)
        if (!checkpoint && event.data.source.kind !== 'user') break
        const text = extractTextContent(event.data.content, { separator: '\n' })
        if (text !== '') conversation.push({ role: 'user', text, checkpoint, originalText: text, omittedBytes: 0 })
        break
      }
      case 'assistant/message': {
        const text = extractTextContent(event.data.message.content, { separator: '\n' })
        if (text !== '') conversation.push({ role: 'assistant', text, checkpoint: false, originalText: text, omittedBytes: 0 })
        break
      }
      case 'developer/message':
      case 'system/message':
      case 'tool/result':
        break
      /* v8 ignore next 2 -- SurfaceEventType is closed and every variant is handled above. */
      default:
        assertNever(event, 'session-reference surface event')
    }
  }
  return conversation
}

/** Choose the agent's last message when the newest turn completed with it, and the conversation otherwise. */
function inlineContent(snapshot: SessionSurfaceSnapshot, original: readonly ProjectedItem[]): ReferencedContent {
  return snapshot.latestTurnEnd?.kind === 'completed' && original.at(-1)?.role === 'assistant'
    ? 'final-message'
    : 'conversation'
}

/** The projected items one content choice starts from, before byte retention. */
function selectItems(original: readonly ProjectedItem[], included: ReferencedContent): ProjectedItem[] {
  switch (included) {
    case 'title': return []
    case 'final-message': return original.slice(-1)
    case 'conversation': return [...original]
    /* v8 ignore next 2 -- ReferencedContent is closed and every variant is handled above. */
    default:
      return assertNever(included, 'session-reference content')
  }
}

/**
 * Fit one projected snapshot into an exact rendered JSON-object byte cap.
 * @param snapshot - current-surface source observation.
 * @param label - host-provided display label serialized with the source.
 * @param maxBytes - maximum UTF-8 bytes for the serialized data object, or `null` to include only the title.
 * @returns full projected data, retained preview and stats, or `undefined` when fixed data cannot fit.
 */
export function retainReferencedSession(
  snapshot: SessionSurfaceSnapshot,
  label: string,
  maxBytes: number | null,
): { data: ReferencedSessionPreview; fullData: ReferencedSessionData; stats: ReferenceRetentionStats } | undefined {
  const original = projectSessionConversation(snapshot)
  const included = maxBytes === null ? 'title' : inlineContent(snapshot, original)
  const retained = selectItems(original, included)
  const capture = {
    sessionId: snapshot.session.id,
    label,
    cwd: snapshot.session.cwd ?? null,
    capturedThroughSeq: snapshot.capturedThroughSeq === null
      ? null
      : SessionSeq(snapshot.capturedThroughSeq),
  }
  const preview = (items: readonly ProjectedItem[]): ReferencedSessionPreview => (
    { ...capture, included, conversation: conversationOf(items) }
  )
  const sizeOf = (items: readonly ProjectedItem[]): number => Buffer.byteLength(stringifyTagSafeJson(preview(items)), 'utf8')
  if (maxBytes !== null && !fitItems(retained, maxBytes, sizeOf)) return undefined

  const originalBytes = original.reduce((sum, item) => sum + Buffer.byteLength(item.originalText, 'utf8'), 0)
  const keptBytes = retained.reduce((sum, item) => sum + Buffer.byteLength(item.originalText, 'utf8') - item.omittedBytes, 0)
  const omittedMessages = original.length - retained.length
  const omittedBytes = originalBytes - keptBytes
  return {
    data: preview(retained),
    fullData: { ...capture, conversation: conversationOf(original) },
    stats: {
      compacted: original.some(item => item.checkpoint),
      originalMessages: original.length,
      retainedMessages: retained.length,
      omittedMessages,
      omittedBytes,
      truncated: omittedMessages > 0 || omittedBytes > 0,
    },
  }
}

function conversationOf(items: readonly ProjectedItem[]): ReferencedConversationItem[] {
  return items.map(({ role, text }) => ({ role, text }))
}

/**
 * Drop older non-checkpoint items, then shorten the longest texts, until the rendered size fits.
 * @param retained - items to reduce in place.
 * @param maxBytes - maximum rendered size.
 * @param sizeOf - rendered size of a candidate item list.
 * @returns whether the items fit.
 */
function fitItems(
  retained: ProjectedItem[],
  maxBytes: number,
  sizeOf: (items: readonly ProjectedItem[]) => number,
): boolean {
  const size = (): number => sizeOf(retained)
  while (size() > maxBytes) {
    const newestIndex = retained.length - 1
    const dropIndex = retained.findIndex((item, index) => !item.checkpoint && index !== newestIndex)
    if (dropIndex < 0) break
    retained.splice(dropIndex, 1)
  }

  while (size() > maxBytes) {
    let longestIndex = -1
    let longestBytes = 0
    for (const [index, item] of retained.entries()) {
      const bytes = Buffer.byteLength(item.text, 'utf8')
      if (bytes > longestBytes) {
        longestBytes = bytes
        longestIndex = index
      }
    }
    if (longestIndex < 0 || longestBytes === 0) return false
    const overflow = size() - maxBytes
    const target = Math.max(0, longestBytes - overflow)
    const item = retained[longestIndex]
    /* v8 ignore next 3 -- longestIndex was selected from this exact array's entries. */
    if (item === undefined) {
      throw new Error('session-reference retention selected a missing longest message')
    }
    const shortened = truncateWithNotice(item.originalText, target)
    /* v8 ignore next -- strictly lowering the byte target must change a complete-string retention result. */
    if (shortened.text === retained[longestIndex]?.text) return false
    retained[longestIndex] = { ...item, text: shortened.text, omittedBytes: shortened.omittedBytes }
  }

  return true
}

function truncateWithNotice(text: string, maxOutputBytes: number): { text: string; omittedBytes: number } {
  /* v8 ignore next -- callers invoke this only with a target smaller than the selected original text. */
  if (Buffer.byteLength(text, 'utf8') <= maxOutputBytes) return { text, omittedBytes: 0 }
  let low = 0
  let high = maxOutputBytes
  let best = { text: '', omittedBytes: Buffer.byteLength(text, 'utf8') }
  while (low <= high) {
    const retainedBytes = Math.floor((low + high) / 2)
    const headBytes = Math.ceil(retainedBytes / 2)
    const tailBytes = Math.floor(retainedBytes / 2)
    const retainer = new TextRetainer({ kind: 'headTail', headBytes, tailBytes })
    retainer.push(text)
    const result = retainer.finish()
    // The complete source string was pushed before `finish()`, so omission is exact.
    /* v8 ignore next 3 -- complete-string TextRetainer input cannot report a lower bound. */
    if (result.omittedBytes.kind !== 'exact') {
      throw new Error('session-reference retention did not report exact omitted bytes')
    }
    const omitted = result.omittedBytes.count
    const candidate = `${result.text}\n[… omitted ${omitted} UTF-8 bytes …]`
    if (Buffer.byteLength(candidate, 'utf8') <= maxOutputBytes) {
      best = { text: candidate, omittedBytes: omitted }
      low = retainedBytes + 1
    } else {
      high = retainedBytes - 1
    }
  }
  return best
}
