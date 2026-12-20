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
const edit = (seq: number, text: string, messageId: string = SENT) => ({
  kind: 'context', data: { seq, content: [], source: { kind: 'message-edit', form: 'notice', summary: '', messageId, text } },
})

it('reads the newest revision of the message, ignoring other messages and malformed notices', () => {
  expect(currentMessageText(store([user]), SENT)).toBe('first')
  expect(currentMessageText(store([edit(5, 'third'), user, edit(3, 'second'), edit(9, 'other', 'elsewhere')]), SENT)).toBe('third')
  expect(currentMessageText(store([user, { kind: 'context', data: { seq: 4, source: { kind: 'message-edit', messageId: SENT } } }]), SENT))
    .toBe('first')
})

it('reports a message outside the loaded window as unknown', () => {
  expect(currentMessageText(store([edit(5, 'third')]), SENT)).toBeUndefined()
})
