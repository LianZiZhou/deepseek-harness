/** Host half: which messages are held, the forwarded hold, and the browser decision. */

import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ImageBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentBeforeMessagePayload, SubagentMessageDecision } from '@deepseek-ai/dsh-subagent'
import { applyDecision, parseDecision, textOf } from '../src/decision.ts'
import { apply, Config } from '../src/index.ts'
import { coversSession } from '../src/scope.ts'
import { DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, messageTypeOf, treatmentOf } from '../src/settings.ts'
import type { SubagentDebuggerInterceptRequest } from '../src/types.ts'

const IMAGE: ContentBlock = { type: 'image' } as Partial<ImageBlock> as ImageBlock

describe('treatmentOf', () => {
  it('holds and shows nothing by default', () => {
    expect(treatmentOf(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, 'task', 'main-to-sub')).toBe('skip')
    expect(treatmentOf(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, 'settlement', 'sub-to-main')).toBe('skip')
  })

  it('holds a message only when its type and direction are both selected', () => {
    const settings = { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, agentMessages: true, subToMain: false }
    expect(treatmentOf(settings, 'message', 'main-to-sub')).toBe('hold')
    expect(treatmentOf(settings, 'message', 'sub-to-main')).toBe('skip')
    expect(treatmentOf(settings, 'task', 'main-to-sub')).toBe('skip')
    expect(treatmentOf(settings, 'settlement', 'sub-to-main')).toBe('skip')
  })

  it('shows every message that is not held when asked', () => {
    const settings = { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, settlements: true, showUnheld: true }
    expect(treatmentOf(settings, 'settlement', 'sub-to-main')).toBe('hold')
    expect(treatmentOf(settings, 'task', 'main-to-sub')).toBe('show')
  })

  it('classifies initial tasks, agent messages, and settlement notices', () => {
    expect(messageTypeOf('request', true)).toBe('task')
    expect(messageTypeOf('request', false)).toBe('message')
    expect(messageTypeOf('response', false)).toBe('settlement')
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
  services: Record<string, unknown> = {},
) {
  let listener: Listener | undefined
  const held: SubagentDebuggerInterceptRequest[] = []
  const ctx = {
    fiber: {},
    inject: vi.fn(),
    get: (name: string) => services[name],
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
    subagent: { name: 'researcher', label: 'Research', placement: { provider: 'spawn', local: true, creatorName: 'lead', depth: 1 } },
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
    expect(() => Config({ scope: 'selected', scopeGroupIds: ['g'], scopeWorkspaceIds: ['w'], newSessionsSince: 1 } as never)).not.toThrow()
    expect(() => Config({ scope: 'none' } as never)).toThrow()
  })

  it('passes an unselected message through without holding it', async () => {
    const { listener, held } = mount({ initialTasks: false }, () => ({ action: 'interrupt' }))
    await expect(listener(payload(), next)).resolves.toBe(ORIGINAL)
    expect(held).toHaveLength(0)
  })

  it('forwards the held message with its endpoints and text', async () => {
    const { listener, held } = mount({ initialTasks: true }, () => ({ action: 'send' }))
    await expect(listener(payload(), next)).resolves.toBe(ORIGINAL)
    expect(held[0]).toMatchObject({
      kind: 'request', direction: 'main-to-sub', initial: true, senderName: 'lead', targetName: 'researcher',
      text: 'TASK', attachments: 1, readOnly: false,
      subagent: { name: 'researcher', label: 'Research', placement: { provider: 'spawn', depth: 1 } },
    })
    expect(held[0]!.agent).toEqual({ id: 'root' })
    expect('targetSessionId' in held[0]!).toBe(false)
  })

  it('delivers edited text and interrupts on request', async () => {
    const edited = mount({ initialTasks: true }, () => ({ action: 'send', text: 'EDITED' }))
    await expect(edited.listener(payload(), next)).resolves.toEqual({ kind: 'send', content: [{ type: 'text', text: 'EDITED' }, IMAGE] })
    const stopped = mount({ settlements: true }, () => ({ action: 'interrupt' }))
    await expect(stopped.listener(payload({ kind: 'response', direction: 'sub-to-main', initial: false }), next))
      .resolves.toEqual({ kind: 'interrupt' })
  })

  it('shows an unheld message read-only without waiting for the browser', async () => {
    const answered = Promise.withResolvers<unknown>()
    const { listener, held } = mount({ showUnheld: true }, () => answered.promise)
    await expect(listener(payload(), next)).resolves.toBe(ORIGINAL)
    expect(held[0]).toMatchObject({ readOnly: true, text: 'TASK' })
    answered.resolve({ action: 'interrupt' })
  })

  it('rejects an invalid browser decision', async () => {
    const { listener } = mount({ initialTasks: true }, () => ({ action: 'drop' }))
    await expect(listener(payload(), next)).rejects.toThrow(TypeError)
  })

  it('delivers a message outside the scope without holding or showing it', async () => {
    const { listener, held } = mount({ initialTasks: true, showUnheld: true, scope: 'selected' }, () => ({ action: 'interrupt' }))
    await expect(listener(payload({ root: rootOf(session()) }), next)).resolves.toBe(ORIGINAL)
    expect(held).toHaveLength(0)
  })
})

type LogEntry = readonly [type: string, time: number]

/** One main Session as the scope reads it. */
function session(options: {
  origin?: 'rewind'
  createdAt?: number
  inherited?: readonly LogEntry[]
  own?: readonly LogEntry[]
} = {}): Session {
  const inherited = options.inherited ?? []
  const log = [...inherited, ...options.own ?? []].map(([type, time]) => ({ type, time }))
  return {
    id: 'root',
    header: { createdAt: options.createdAt ?? 0, ...options.origin === undefined ? {} : { origin: options.origin } },
    inheritedEventCount: inherited.length,
    readEvents: (from = 0) => Promise.resolve(log.slice(from)),
  } as Partial<Record<keyof Session, unknown>> as Session
}

function rootOf(main: Session): Agent {
  return { id: 'root', session: main } as Partial<Agent> as Agent
}

describe('coversSession', () => {
  /** Whether `settings` cover the main Session, which belongs to the given Workspace and group. */
  function covers(
    settings: Partial<typeof DEFAULT_SUBAGENT_DEBUGGER_SETTINGS>, main = session(), place: { workspace?: string; group?: string } = {},
  ): Promise<boolean> {
    const services: Record<string, unknown> = {
      workspaceRegistry: { list: () => [{ id: 'other', sessionIds: [] }, ...place.workspace === undefined ? [] : [{ id: place.workspace, sessionIds: ['root'] }]] },
      workspaceGroups: { forSession: () => Promise.resolve(place.group === undefined ? undefined : { groupId: place.group }) },
    }
    return coversSession({ get: (name: string) => services[name] } as never, { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, ...settings }, main)
  }

  it('covers every Session by default', async () => {
    await expect(covers({})).resolves.toBe(true)
  })

  it('covers no Session while nothing is selected', async () => {
    await expect(covers({ scope: 'selected' }, session(), { workspace: 'w1', group: 'g1' })).resolves.toBe(false)
  })

  it('covers the Sessions of selected Workspaces and groups', async () => {
    const place = { workspace: 'w1', group: 'g1' }
    await expect(covers({ scope: 'selected', scopeWorkspaceIds: ['w1'] }, session(), place)).resolves.toBe(true)
    await expect(covers({ scope: 'selected', scopeWorkspaceIds: ['w2'] }, session(), place)).resolves.toBe(false)
    await expect(covers({ scope: 'selected', scopeGroupIds: ['g1'] }, session(), place)).resolves.toBe(true)
    await expect(covers({ scope: 'selected', scopeGroupIds: ['g2'] }, session(), place)).resolves.toBe(false)
    await expect(covers({ scope: 'selected', scopeGroupIds: ['g1'] }, session(), { workspace: 'w1' })).resolves.toBe(false)
  })

  it('covers Sessions outside every Workspace only when they are selected', async () => {
    const outside = { scope: 'selected', scopeOutsideWorkspaces: true } as const
    await expect(covers(outside)).resolves.toBe(true)
    await expect(covers(outside, session(), { workspace: 'w1' })).resolves.toBe(false)
    await expect(covers({ scope: 'selected', scopeGroupIds: ['g1'] }, session(), { group: 'g1' })).resolves.toBe(true)
  })

  it('counts a Session as outside Workspaces in a deployment without them', async () => {
    const settings = { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, scope: 'selected', scopeGroupIds: ['g1'] } as const
    const ctx = { get: () => undefined } as never
    await expect(coversSession(ctx, settings, session())).resolves.toBe(false)
    await expect(coversSession(ctx, { ...settings, scopeOutsideWorkspaces: true }, session())).resolves.toBe(true)
  })

  it('covers new Sessions by their first turn, not by when a reused blank Session was created', async () => {
    const since = { newSessionsSince: 100 }
    await expect(covers(since, session({ createdAt: 50, own: [['session/title', 60], ['turn/start', 100]] }))).resolves.toBe(true)
    await expect(covers(since, session({ createdAt: 50, own: [['turn/start', 99], ['turn/start', 120]] }))).resolves.toBe(false)
    await expect(covers(since, session({ createdAt: 120 }))).resolves.toBe(true)
  })

  it('treats a fork as a new Session and a rewind child as its source', async () => {
    const since = { newSessionsSince: 100 }
    const log = { createdAt: 110, inherited: [['turn/start', 50]], own: [['turn/start', 120]] } as const
    await expect(covers(since, session(log))).resolves.toBe(true)
    await expect(covers(since, session({ ...log, origin: 'rewind' }))).resolves.toBe(false)
  })

  it('requires both the place and the start when both are limited', async () => {
    const settings = { scope: 'selected', scopeWorkspaceIds: ['w1'], newSessionsSince: 100 } as const
    await expect(covers(settings, session({ own: [['turn/start', 100]] }), { workspace: 'w1' })).resolves.toBe(true)
    await expect(covers(settings, session({ own: [['turn/start', 99]] }), { workspace: 'w1' })).resolves.toBe(false)
    await expect(covers(settings, session({ own: [['turn/start', 100]] }), { workspace: 'w2' })).resolves.toBe(false)
  })
})
