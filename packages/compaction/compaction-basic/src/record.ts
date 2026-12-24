/**
 * Readable text of the messages one compaction replaces, saved so that the model can look them up.
 *
 * @module @deepseek-ai/dsh-compaction-basic/record
 */

import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { contentText } from './recent-messages.ts'
import type { FileText } from './recent-messages.ts'
import { checkpointSummary, originalEvents, surfaceEvent } from './user-messages.ts'

/** Text of one assistant block; other block types carry nothing a reader could use. */
function assistantBlockText(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text
    case 'reasoning':
      return `[thinking] ${block.text}`
    case 'tool-call':
      return `[tool call] ${block.name}(${block.arguments})`
    default:
      // ContentBlockMap is merge-extensible.
      return ''
  }
}

function label(message: Message): string {
  if (message.role !== 'tool') return message.role
  return message.isError === true ? 'tool error' : 'tool result'
}

function messageText(message: Message, fileText: FileText): string {
  switch (message.role) {
    case 'assistant':
      return message.content.map(assistantBlockText).filter(text => text.length > 0).join('\n')
    case 'user':
    case 'developer':
    case 'system':
    case 'tool':
      return contentText(message.content, fileText)
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default:
      return assertNever(message, 'message role')
  }
}

/** Whether a compaction saved the messages it replaced. Its other records are those of earlier checkpoints. */
function savedOwnRecord(session: Session, { records = [], shadowedSeqs }: SessionEvent<'compaction/summary'>['data']): boolean {
  const inherited = shadowedSeqs.flatMap(seq => checkpointSummary(session, surfaceEvent(session, seq))?.data.records ?? [])
  return records.length > inherited.length
}

/** The event with the complete result, when pruning replaced the one on the surface. */
function unpruned(session: Session, event: SessionEvent): SessionEvent {
  if (event.type !== 'tool/result') return event
  const source = event.sourceEventSeqs?.map(seq => surfaceEvent(session, seq)).find(({ type }) => type === 'tool/result')
  return source === undefined ? event : unpruned(session, source)
}

/**
 * Render the surface nodes a compaction replaces, one headed section per message, with complete tool arguments
 * and results. An earlier checkpoint whose compaction saved a record is named with the files behind it; the messages
 * behind any other checkpoint are rendered here.
 * @param session - session holding the nodes.
 * @param seqs - replaced surface nodes in order.
 * @param fileText - renders an uploaded file.
 * @returns the record text.
 */
export function recordText(session: Session, seqs: readonly SessionSeq[], fileText: FileText): string {
  const sections = originalEvents(session, seqs, summary => savedOwnRecord(session, summary.data)).flatMap((event) => {
    const summary = checkpointSummary(session, event)
    if (summary !== undefined) {
      const files = (summary.data.records ?? []).map(record => `- ${record.locator}`)
      return [`===== [${event.seq}] checkpoint of the part before this record =====\n${['Saved in, oldest part first:', ...files].join('\n')}`]
    }
    const message = session.deriveEventMessage(unpruned(session, event))
    return message === null ? [] : [`===== [${event.seq}] ${label(message)} =====\n${messageText(message, fileText)}`]
  })
  return `${sections.join('\n\n')}\n`
}
