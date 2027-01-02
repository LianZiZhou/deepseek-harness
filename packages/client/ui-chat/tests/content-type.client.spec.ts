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
    expect(chatContentType(node('tool-call', { root: { name: 'bash', subCalls: [] } }))).toBe('tool')
    expect(chatContentType(node('tool-call', { root: { name: 'subagent', subCalls: [] } }))).toBe('subagent')
    expect(chatContentType(node('tool-call', { root: { kind: 'tool-result', call: { name: 'subagent_codex' }, subCalls: [] } }))).toBe('subagent')
    expect(chatContentType(node('tool-call', { root: { kind: 'tool-result', call: null, subCalls: [] } }))).toBe('tool')
  })

  it.each([
    ['no subcalls', [], 'tool'],
    ['only delegations', [{ name: 'subagent' }, { kind: 'tool-result', call: { name: 'subagent_codex' } }], 'subagent'],
    ['a delegation beside another call', [{ name: 'subagent' }, { name: 'bash' }], 'tool'],
    ['a subcall whose call is missing', [{ name: 'subagent' }, { kind: 'tool-result', call: null }], 'tool'],
  ])('classifies a program with %s', (_label, subCalls, type) => {
    expect(chatContentType(node('tool-call', { root: { name: 'run_code', subCalls } }))).toBe(type)
    expect(chatContentType(node('tool-call', { root: { kind: 'tool-result', call: { name: 'run_code' }, subCalls } }))).toBe(type)
  })

  it('maps header activities to the type whose rows they count', () => {
    expect(activityContentType('context')).toBe('context')
    expect(activityContentType('subagents')).toBe('subagent')
    expect(activityContentType('commands')).toBe('tool')
  })
})
