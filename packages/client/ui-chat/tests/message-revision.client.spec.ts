/** The sent-message edit action starts from the message's latest revision. */
import { expect, it } from 'vitest'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { ChatConversationViewNode } from '../src/client/contract/chat-nodes.ts'
import type { ChatNodeStore } from '../src/client/contract/snapshot.ts'
import { currentMessageText } from '../src/client/chat/MessageRevision.tsx'

const SENT = 'sent' as MessageId

function store(nodes: readonly { kind: string; data: unknown }[]): Pick<ChatNodeStore, 'values'> {
  const viewNodes = nodes.map((node, index): ChatConversationViewNode => ({
    ...node, key: `node-${index}`, id: `node-${index}`, target: 'chat', anchorSeq: index,
    location: { kind: 'session' }, visibility: 'visible',
  }))
  return { values: () => viewNodes }
}

const user = { kind: 'user', data: { messageId: SENT, seq: 1, content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } } }
it('puts the displayed revision back in the composer instead of the original text', () => {
  expect(currentMessageText(store([user]), SENT)).toBe('first')
  const updated = { ...user, data: { ...user.data, revisedText: 'third' } }
  expect(currentMessageText(store([updated]), SENT)).toBe('third')
})

it('does not edit a message outside the loaded window', () => {
  expect(currentMessageText(store([]), SENT)).toBeUndefined()
})
