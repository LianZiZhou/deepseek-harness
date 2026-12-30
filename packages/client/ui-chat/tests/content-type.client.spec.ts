import { describe, expect, it } from 'vitest'
import { activityContentType, chatContentType } from '../src/client/contract/content-type.ts'
import type { ChatNode } from '../src/client/contract/chat-nodes.ts'

const node = (kind: string, data: unknown = {}): ChatNode => ({ kind, data }) as ChatNode

describe('Chat content types', () => {
  it.each([
    ['context', 'context'], ['system-prompt', 'system-prompt'], ['compaction', 'compaction'],
    ['manual-compaction', 'compaction'], ['command', 'command'], ['turn-trigger', 'notice'], ['model-retry', 'retry'],
    ['user', undefined], ['steering', undefined], ['turn-error', undefined], ['turn-process', undefined],
    ['turn-tail', undefined], ['question-reply', undefined],
  ])('classifies a %s row as %s', (kind, type) => {
    expect(chatContentType(node(kind))).toBe(type)
  })

  it('separates the reasoning row of an Assistant step from its reply', () => {
    expect(chatContentType(node('assistant-step'), 'reasoning')).toBe('reasoning')
    expect(chatContentType(node('assistant-step'), 'response')).toBeUndefined()
  })

  it('separates subagent delegation from other tool calls in every lifecycle state', () => {
    expect(chatContentType(node('tool-call', { root: { name: 'bash' } }))).toBe('tool')
    expect(chatContentType(node('tool-call', { root: { name: 'subagent' } }))).toBe('subagent')
    expect(chatContentType(node('tool-call', { root: { kind: 'tool-result', call: { name: 'subagent_codex' } } }))).toBe('subagent')
    expect(chatContentType(node('tool-call', { root: { kind: 'tool-result', call: null } }))).toBe('tool')
  })

  it('maps header activities to the type whose rows they count', () => {
    expect(activityContentType('context')).toBe('context')
    expect(activityContentType('subagents')).toBe('subagent')
    expect(activityContentType('commands')).toBe('tool')
  })
})
