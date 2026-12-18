/** Host half: which messages are held, the forwarded hold, and the browser decision. */

import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ImageBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentBeforeMessagePayload, SubagentMessageDecision } from '@deepseek-ai/dsh-subagent'
import { applyDecision, parseDecision, textOf } from '../src/decision.ts'
import { apply, Config } from '../src/index.ts'
import { DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, holdsMessage } from '../src/settings.ts'
import type { SubagentDebuggerInterceptRequest } from '../src/types.ts'

const IMAGE: ContentBlock = { type: 'image' } as Partial<ImageBlock> as ImageBlock

describe('holdsMessage', () => {
  it('holds nothing by default', () => {
    expect(holdsMessage(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, 'request', 'main-to-sub')).toBe(false)
    expect(holdsMessage(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, 'response', 'sub-to-main')).toBe(false)
  })

  it('holds a message only when its kind and direction are both selected', () => {
    const settings = { requests: true, responses: false, mainToSub: true, subToMain: false }
    expect(holdsMessage(settings, 'request', 'main-to-sub')).toBe(true)
    expect(holdsMessage(settings, 'request', 'sub-to-main')).toBe(false)
    expect(holdsMessage(settings, 'response', 'main-to-sub')).toBe(false)
  })
})

describe('decisions', () => {
  it('accepts the three decisions and rejects anything else', () => {
    expect(parseDecision({ action: 'send' })).toEqual({ action: 'send' })
    expect(parseDecision({ action: 'send', text: 'x' })).toEqual({ action: 'send', text: 'x' })
    expect(parseDecision({ action: 'interrupt' })).toEqual({ action: 'interrupt' })
    expect(() => parseDecision({ action: 'drop' })).toThrow(TypeError)
    expect(() => parseDecision({ action: 'send', text: 3 })).toThrow(TypeError)
    expect(() => parseDecision(undefined)).toThrow(TypeError)
  })

  it('replaces the text blocks and keeps the other blocks after them', () => {
    const content: ContentBlock[] = [{ type: 'text', text: 'a' }, IMAGE, { type: 'text', text: 'b' }]
    expect(textOf(content)).toEqual({ text: 'a\n\nb', attachments: 1 })
    expect(applyDecision(content, { action: 'send', text: 'edited' })).toEqual({
      kind: 'send', content: [{ type: 'text', text: 'edited' }, IMAGE],
    })
    expect(applyDecision(content, { action: 'send' })).toEqual({ kind: 'send', content })
    expect(applyDecision(content, { action: 'interrupt' })).toEqual({ kind: 'interrupt' })
  })
})

type Listener = (payload: SubagentBeforeMessagePayload, next: () => Promise<SubagentMessageDecision>) => Promise<SubagentMessageDecision>

/** Mount the Host half on a fake context whose forwarded waterfall answers with `browser`. */
function mount(
  settings: Partial<typeof DEFAULT_SUBAGENT_DEBUGGER_SETTINGS>,
  browser: (request: SubagentDebuggerInterceptRequest) => unknown,
) {
  let listener: Listener | undefined
  const held: SubagentDebuggerInterceptRequest[] = []
  const ctx = {
    fiber: {},
    inject: vi.fn(),
    on: (name: string, callback: Listener) => {
      expect(name).toBe('subagent/before-message')
      listener = callback
    },
    waterfall: (_carrier: unknown, name: string, request: SubagentDebuggerInterceptRequest) => {
      expect(name).toBe('subagent-debugger/intercept')
      held.push(request)
      return Promise.resolve(browser(request))
    },
  }
  const values = { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, ...settings }
  const config = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { get: () => value }]))
  apply(ctx as never, config as never)
  return { listener: listener!, held }
}

function payload(overrides: Partial<SubagentBeforeMessagePayload> = {}): SubagentBeforeMessagePayload {
  return {
    root: { id: 'root' } as Partial<Agent> as Agent,
    kind: 'request',
    direction: 'main-to-sub',
    initial: true,
    senderSessionId: 'root' as SessionId,
    senderName: 'lead',
    targetName: 'researcher',
    content: [{ type: 'text', text: 'TASK' }, IMAGE],
    signal: new AbortController().signal,
    ...overrides,
  }
}

describe('apply', () => {
  const ORIGINAL: SubagentMessageDecision = { kind: 'send', content: [{ type: 'text', text: 'TASK' }, IMAGE] }
  const next = () => Promise.resolve(ORIGINAL)

  it('accepts the preferences with defaults', () => {
    expect(() => Config({})).not.toThrow()
  })

  it('passes an unselected message through without holding it', async () => {
    const { listener, held } = mount({ requests: false }, () => ({ action: 'interrupt' }))
    await expect(listener(payload(), next)).resolves.toBe(ORIGINAL)
    expect(held).toHaveLength(0)
  })

  it('forwards the held message with its endpoints and text', async () => {
    const { listener, held } = mount({ requests: true }, () => ({ action: 'send' }))
    await expect(listener(payload(), next)).resolves.toBe(ORIGINAL)
    expect(held[0]).toMatchObject({
      kind: 'request', direction: 'main-to-sub', initial: true, senderName: 'lead', targetName: 'researcher',
      text: 'TASK', attachments: 1,
    })
    expect(held[0]!.agent).toEqual({ id: 'root' })
    expect('targetSessionId' in held[0]!).toBe(false)
  })

  it('delivers edited text and interrupts on request', async () => {
    const edited = mount({ requests: true }, () => ({ action: 'send', text: 'EDITED' }))
    await expect(edited.listener(payload(), next)).resolves.toEqual({ kind: 'send', content: [{ type: 'text', text: 'EDITED' }, IMAGE] })
    const stopped = mount({ responses: true }, () => ({ action: 'interrupt' }))
    await expect(stopped.listener(payload({ kind: 'response', direction: 'sub-to-main', initial: false }), next))
      .resolves.toEqual({ kind: 'interrupt' })
  })

  it('rejects an invalid browser decision', async () => {
    const { listener } = mount({ requests: true }, () => ({ action: 'drop' }))
    await expect(listener(payload(), next)).rejects.toThrow(TypeError)
  })
})
