/**
 * `session.rewrite`: stops the controller-owned Agent, replaces the stored
 * log with the edited prefix, invalidates derived state, and resumes the
 * Session under the same id. `session.context` reads the derived model
 * history those edits address.
 */
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, checkSessionLog, SESSION_FORMAT_VERSION, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionHeaderMeta, SessionId, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore, { Session as StoreSession } from '@deepseek-ai/dsh-session-store'
import { SessionPersistenceRevision, type SessionInspection } from '@deepseek-ai/dsh-session-persistence'
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Test projection replacing the text of one user message.
     * @messageProjection
     */
    'test/retext': { seq: SessionSeq; text: string }
  }
}

import { readSessionContext } from '../src/context.ts'
import { createSessionTestRemote, installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

const sid = (id: string): SessionId => id as SessionId

/** A context whose Memory `sessionData` service binds detached test data. */
const detachedContext = new Context()
new MemorySessionDataService(detachedContext)

/**
 * Detached writable Session over in-memory data, for building logs to store.
 * @param id - Session identity.
 * @param projections - message interpreters the log needs.
 * @returns the unpublished Session.
 */
function detached(id: SessionId, projections?: readonly SessionMessageProjection[]): StoreSession {
  const data = new ArraySessionData(checkSessionLog(id, undefined, undefined, undefined, 'snapshot'), detachedContext.sessionData)
  return StoreSession.fromData(data, { mode: 'create', ...projections === undefined ? {} : { projections } })
}

/**
 * Enter and announce a Session over in-memory data in the store of `ctx`,
 * detached when `ctx` is disposed.
 * @param ctx - Context with a mounted Session Store.
 * @param id - Session identity.
 * @param options - seed events and header fields.
 * @returns the live Session.
 */
function mint(ctx: Context, id: SessionId, options: { seed?: readonly SessionEvent[]; meta?: SessionHeaderMeta } = {}): Session {
  const data = new ArraySessionData(checkSessionLog(id, buildSessionHeader(id, options.meta), options.seed, undefined, 'snapshot'), ctx.sessionData)
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  return session
}

interface Stored {
  meta: SessionHeader
  events: SessionEvent[]
}

/** A composed controller whose fake Agent factory resumes from an in-memory stored log. */
async function composed(options: { status?: 'idle' | 'running'; persistence?: false } = {}) {
  const ctx = new Context()
  new PersistedSessionDataService(ctx)
  await ctx.use(SessionStore)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(AgentRegistry)
  await installSessionReadTestServices(ctx)
  const stored = new Map<SessionId, Stored>()
  let revision = 0
  const write = (id: SessionId, entry: Stored): void => {
    revision += 1
    stored.set(id, entry)
  }
  const failures = { resume: new Set<SessionId>(), replace: new Set<SessionId>() }
  const replace = vi.fn(async (storage: SessionInspection) => {
    if (failures.replace.delete(storage.meta.id)) throw new Error('disk full')
    write(storage.meta.id, { meta: storage.meta, events: [...storage.events] })
  })
  const invalidate = vi.fn(async (_id: SessionId) => {})
  ctx.provide('sessionProjectionCache', { invalidate, checkpointRowsFor: () => undefined, checkpointRowsForHeader: () => undefined } as never)
  if (options.persistence !== false) ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
    list: () => Promise.resolve([...stored.values()].map(entry => entry.meta)),
    stat: (id: SessionId) => {
      const entry = stored.get(id)
      return Promise.resolve(entry === undefined ? undefined : { header: entry.meta, revision: SessionPersistenceRevision(`test:${id}:${revision}`) })
    },
    inspect: (id: SessionId) => {
      const entry = stored.get(id)
      return Promise.resolve(entry === undefined
        ? undefined
        : { meta: entry.meta, inheritedEventCount: SessionLogOffset(0), events: entry.events })
    },
    replace,
  }) as never)
  const resumes: Array<ReturnType<typeof vi.fn>> = []
  const cancels: Array<ReturnType<typeof vi.fn>> = []
  const live = (
    id: SessionId, seed: readonly SessionEvent[], meta: SessionHeader,
  ): Promise<AgentHandle> => new Promise((resolve, reject) => {
    let session: Session | undefined
    const resume = vi.fn()
    resumes.push(resume)
    const cancel = vi.fn()
    cancels.push(cancel)
    void (async () => {
      const fiber = ctx.use({
        inject: ['sessions', 'agents'],
        apply: async (inner: Context) => {
          session = mint(inner, id, {
            seed: [...seed],
            meta: {
              cwd: meta.cwd ?? '/proj',
              ...meta.origin === undefined ? {} : { origin: meta.origin },
              ...meta.parentSession === undefined ? {} : { parentSession: meta.parentSession },
            },
          })
          const agent = {} as Agent
          Object.assign(agent, {
            id, session, status: options.status ?? 'idle', ctx: inner, resume, cancel, whenIdle: () => Promise.resolve(), options: {},
            inbox: { nextTurn: [], nextStep: [] },
          })
          await registerTestAgent(inner, agent)
        },
      })
      await fiber
      const agent = ctx.agents.get(id)
      if (agent === undefined) throw new Error('fake agent was not registered')
      // Like the real write path, the stored log holds every live append once the Agent stops.
      resolve({ agent, dispose: async () => {
        const events = [...agent.session.snapshotEvents()]
        await fiber.dispose()
        write(id, { meta, events })
      } })
    })().catch(reject)
  })
  ctx.agents.setFactory({
    start: (_owner, request) => {
      if (request.kind !== 'resume') return Promise.reject(new Error('rewrite tests resume stored sessions'))
      const entry = stored.get(request.sessionId)
      if (entry === undefined || failures.resume.delete(request.sessionId)) return Promise.reject(new Error('not stored'))
      return live(request.sessionId, entry.events, entry.meta)
    },
  })
  return { ctx, stored, replace, invalidate, resumes, cancels, failures }
}

/** Store one closed two-turn conversation for `id`. */
function storeConversation(stored: Map<SessionId, Stored>, id: SessionId): SessionEvent[] {
  const session = detached(id)
  for (const turn of [1, 2]) {
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `prompt ${turn}` }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const events = [...session.snapshotEvents()]
  stored.set(id, { meta: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: '/proj', isSeeded: false, delegationDepth: 0 }, events })
  return events
}

const remote = (ctx: Context) => createSessionTestRemote(ctx, {
  defaultModelSelection: () => ({ provider: 'default-provider', model: 'default-model' }),
  cwd: '/tmp',
})

describe('session.rewrite', () => {
  it('replaces the stored log, announces the rewrite before resuming, and restarts on request', async () => {
    const { ctx, stored, replace, invalidate, resumes } = await composed()
    const id = sid('rewrite-me')
    storeConversation(stored, id)
    const order: string[] = []
    ctx.on('api-session/rewritten', () => { order.push(`rewritten:${String(ctx.agents.get(id) === undefined)}`) })
    const response = await (await remote(ctx)).rewrite({
      sessionId: id,
      expectedCursor: 5,
      throughSeq: 1,
      edits: [{ kind: 'replace-content', seq: 1, content: [{ type: 'text', text: 'edited prompt' }] }],
      resume: true,
    })

    expect(response).toEqual({ ok: true, value: { sessionId: id, cursor: 2 } })
    expect(replace).toHaveBeenCalledOnce()
    expect(invalidate).toHaveBeenCalledWith(id)
    expect(order).toEqual(['rewritten:true'])
    const rewritten = stored.get(id)?.events ?? []
    expect(rewritten.map(event => event.type)).toEqual(['turn/start', 'user/message', 'turn/end'])
    expect(rewritten[1]).toMatchObject({ data: { content: [{ type: 'text', text: 'edited prompt' }] } })
    expect(ctx.agents.get(id)).toBeDefined()
    expect(resumes.at(-1)).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('stops a controller-owned live Agent before replacing its log', async () => {
    const { ctx, stored, replace } = await composed()
    const id = sid('live-owned')
    storeConversation(stored, id)
    const first = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 5, edits: [] })
    expect(first.ok).toBe(true)
    const before = ctx.agents.get(id)
    const second = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 6, throughSeq: 2, edits: [] })
    if (!second.ok) throw second.error
    expect(second).toMatchObject({ ok: true, value: { cursor: 2 } })
    expect(replace).toHaveBeenCalledTimes(2)
    expect(ctx.agents.get(id)).not.toBe(before)
    await ctx.fiber.dispose()
  })

  it('rejects a stale cursor and leaves the stored log unchanged', async () => {
    const { ctx, stored, replace } = await composed()
    const id = sid('stale')
    const events = storeConversation(stored, id)
    const response = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 2, throughSeq: 1, edits: [] })
    expect(response).toMatchObject({ ok: false, error: { code: 'session/rewrite-conflict', details: { cursor: 5 } } })
    expect(replace).not.toHaveBeenCalled()
    expect(stored.get(id)?.events).toEqual(events)
    expect(ctx.agents.get(id)).toBeDefined()
    await ctx.fiber.dispose()
  })

  it('reports a missing or workspace-less stored log as not found and passes other read failures through', async () => {
    const { ctx, stored, replace } = await composed()
    const rewrite = async (id: SessionId) => (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 1, edits: [] })
    expect(await rewrite(sid('never-stored'))).toMatchObject({ ok: false, error: { code: 'session/not-found' } })

    const special = sid('no-cwd')
    storeConversation(stored, special)
    const entry = stored.get(special)!
    const { cwd, ...meta } = entry.meta
    expect(cwd).toBe('/proj')
    stored.set(special, { ...entry, meta })
    expect(await rewrite(special)).toMatchObject({ ok: false, error: { code: 'session/not-found' } })

    const unreadable = sid('unreadable')
    storeConversation(stored, unreadable)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(new Error('log unreadable'))
    const failed = await rewrite(unreadable)
    expect(failed).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
    if (!failed.ok) expect(failed.error.message).toMatch(/log unreadable/)
    expect(replace).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('maps an invalid edit to session/rewrite-invalid', async () => {
    const { ctx, stored } = await composed()
    const id = sid('invalid')
    storeConversation(stored, id)
    const response = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 5, edits: [{ kind: 'delete', seq: 0 }] })
    expect(response).toMatchObject({ ok: false, error: { code: 'session/rewrite-invalid', details: { code: 'NOT_A_MESSAGE', seq: 0 } } })
    await ctx.fiber.dispose()
  })

  it('refuses a running Session unless asked to interrupt it', async () => {
    const { ctx, stored, cancels } = await composed({ status: 'running' })
    const id = sid('running')
    storeConversation(stored, id)
    await (await remote(ctx)).resume({ sessionId: id })
    const refused = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 6, throughSeq: 1, edits: [] })
    expect(refused).toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
    const cancel = cancels.at(-1)
    const accepted = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 6, throughSeq: 1, edits: [], interrupt: true })
    if (!accepted.ok) throw accepted.error
    expect(accepted.ok).toBe(true)
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    await ctx.fiber.dispose()
  })

  it('refuses an invalid cut, a subagent-owned Session, and a composition without persistence', async () => {
    const { ctx, stored } = await composed()
    const id = sid('refusals')
    storeConversation(stored, id)
    expect(await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: -1, edits: [] }))
      .toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    const child = sid('subagent-child')
    const session = mint(ctx, child, { meta: { cwd: '/proj', origin: 'subagent' } })
    await registerTestAgent(ctx, { id: child, session, status: 'idle', ctx } as Agent)
    expect(await (await remote(ctx)).rewrite({ sessionId: child, expectedCursor: 0, throughSeq: 0, edits: [] }))
      .toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
    await ctx.fiber.dispose()
    const bare = await composed({ persistence: false })
    expect(await (await remote(bare.ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 1, edits: [] }))
      .toMatchObject({ ok: false, error: { code: 'session/rewrite-unavailable', details: { reason: 'no-persistence' } } })
    await bare.ctx.fiber.dispose()
  })

  it('proceeds after a concurrent resume fails and reports a failed replacement even when the restore fails', async () => {
    const { ctx, stored, failures, replace } = await composed()
    const id = sid('failures')
    storeConversation(stored, id)
    failures.resume.add(id)
    const failedOpen = (await remote(ctx)).context({ sessionId: id })
    const rewritten = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 2, edits: [] })
    expect(await failedOpen).toMatchObject({ ok: false })
    expect(rewritten).toMatchObject({ ok: true, value: { cursor: 2 } })

    const other = sid('replace-fails')
    storeConversation(stored, other)
    failures.replace.add(other)
    failures.resume.add(other)
    const response = await (await remote(ctx)).rewrite({ sessionId: other, expectedCursor: 5, throughSeq: 2, edits: [] })
    expect(response).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
    if (!response.ok) expect(response.error.message).toMatch(/disk full/)
    expect(replace).toHaveBeenCalledTimes(2)
    expect(stored.get(other)?.events).toHaveLength(6)
    await ctx.fiber.dispose()
  })

  it('ends follow streams of the rewritten Session', async () => {
    const { ctx, stored } = await composed()
    const id = sid('followed')
    storeConversation(stored, id)
    const bystander = sid('bystander')
    storeConversation(stored, bystander)
    const frames = (await remote(ctx)).follow({ address: { kind: 'session', sessionId: id } })[Symbol.asyncIterator]()
    expect((await frames.next()).value).toMatchObject({ type: 'snapshot' })
    const controller = new AbortController()
    const other = (await remote(ctx)).follow({ address: { kind: 'session', sessionId: bystander } }, controller.signal)[Symbol.asyncIterator]()
    expect((await other.next()).value).toMatchObject({ type: 'snapshot' })
    const response = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 2, edits: [] })
    if (!response.ok) throw response.error
    await expect(frames.next()).resolves.toMatchObject({ done: true })
    const pending = other.next()
    controller.abort()
    await expect(pending).resolves.toMatchObject({ done: true })
    await ctx.fiber.dispose()
  })

  it('refuses a live Agent the controller did not start', async () => {
    const { ctx, stored } = await composed()
    const id = sid('foreign')
    storeConversation(stored, id)
    const session = mint(ctx, id, { meta: { cwd: '/proj' } })
    await registerTestAgent(ctx, { id, session, status: 'idle', ctx } as Agent)
    const response = await (await remote(ctx)).rewrite({ sessionId: id, expectedCursor: 5, throughSeq: 1, edits: [] })
    expect(response).toMatchObject({ ok: false, error: { code: 'session/rewrite-unavailable', details: { reason: 'foreign-owner' } } })
    await ctx.fiber.dispose()
  })
})

describe('session.context', () => {
  it('pairs each derived message with its producing event seq at the current cursor', async () => {
    const { ctx, stored } = await composed()
    const id = sid('context')
    const events = storeConversation(stored, id)
    const response = await (await remote(ctx)).context({ sessionId: id })
    if (!response.ok) throw response.error
    expect(response.value.cursor).toBe(6)
    expect(response.value.origin).toBeUndefined()
    expect(response.value.messages).toEqual([
      { seq: 1, event: 'user/message', time: events[1]?.time, role: 'user', sourceKind: 'user', origin: 'main', content: [{ type: 'text', text: 'prompt 1' }] },
      { seq: 4, event: 'user/message', time: events[4]?.time, role: 'user', sourceKind: 'user', origin: 'main', content: [{ type: 'text', text: 'prompt 2' }] },
    ])
    expect(response.value.request).toBeUndefined()
    expect(response.value.next).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('reports system, assistant, tool, and projected messages with the request header and next-step preview', async () => {
    const { ctx, stored } = await composed()
    const retext: SessionMessageProjection<'test/retext'> = {
      type: 'test/retext',
      project: (event, context) => {
        const source = context.events[event.data.seq - context.baseSeq]
        if (source?.type !== 'user/message') throw new Error('test/retext targets a user message')
        const message: Message = { ...source.data, content: [{ type: 'text', text: event.data.text }] }
        return new Map([[event.data.seq, message]])
      },
    }
    ctx.sessions.registerMessageProjection(retext)
    ctx.provide('systemPrompt', {
      assemble: () => Promise.resolve({
        sections: [{ name: 'persona', text: 'next prompt' }], contexts: [], variables: {},
        tools: [{ name: 'bash', description: 'Run', parameters: {} }],
      }),
    } as never)
    const id = sid('rich-context')
    const session = detached(id, [retext])
    const call = ToolCallId('call-1')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', {
      turn: 1, step: 1, message: createMessage({ role: 'system', content: [{ type: 'text', text: 'be brief' }], source: { kind: 'system-prompt' } }),
    }, { surfaceOp: 'append' })
    const user = session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'ls' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'mock', model: 'mock' } } })
    session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createMessage({
        role: 'assistant', content: [{ type: 'tool-call', id: call, name: 'bash', arguments: '{}' }],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
    }, { surfaceOp: 'append' })
    session.append('tool/result', {
      turn: 1, step: 1,
      message: createMessage({ role: 'tool', toolCallId: call, source: { kind: 'tool', callId: call }, content: [{ type: 'text', text: 'a.txt' }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('test/retext', { seq: user.seq, text: 'list files' })
    session.append('step/end', { turn: 1, step: 1 })
    // An empty assistant message (a step that only reached its token cap) sends nothing.
    session.append('step/start', { turn: 1, step: 2 })
    session.append('assistant/message', {
      turn: 1, step: 2, stream: [],
      message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 2 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    stored.set(id, {
      meta: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: '/proj', isSeeded: false, delegationDepth: 0, origin: 'side', parentSession: sid('context-parent') },
      events: [...session.snapshotEvents()],
    })
    const time = (seq: number): number | undefined => session.snapshotEvents()[seq]?.time

    const response = await (await remote(ctx)).context({ sessionId: id })
    if (!response.ok) throw response.error
    expect(response.value.origin).toBe('side')
    expect(response.value.messages).toEqual([
      { seq: 2, event: 'system/message', time: time(2), role: 'system', sourceKind: 'system-prompt', origin: 'main', content: [{ type: 'text', text: 'be brief' }] },
      { seq: 3, event: 'user/message', time: time(3), role: 'user', sourceKind: 'user', origin: 'main', content: [{ type: 'text', text: 'list files' }], projected: true },
      { seq: 5, event: 'assistant/message', time: time(5), role: 'assistant', sourceKind: 'model', origin: 'main', content: [{ type: 'tool-call', id: call, name: 'bash', arguments: '{}' }] },
      { seq: 6, event: 'tool/result', time: time(6), role: 'tool', sourceKind: 'tool', origin: 'main', toolCallId: call, isError: false, content: [{ type: 'text', text: 'a.txt' }] },
    ])
    expect(response.value.request).toEqual({ config: { provider: 'mock', model: 'mock' } })
    expect(response.value.next).toEqual({ systemPrompt: 'next prompt', tools: [{ name: 'bash', description: 'Run', parameters: {} }] })
    await ctx.fiber.dispose()
  })

  it('attributes relayed messages to the sending Session\'s origin, including siblings and nested subagents', async () => {
    const { ctx, stored } = await composed()
    const header = (id: SessionId, fields: Partial<SessionHeader> = {}): SessionHeader => ({
      version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: '/proj', isSeeded: false, ...fields,
    })
    const root = sid('tree-root')
    const parent = sid('tree-parent')
    const sibling = sid('tree-sibling')
    const reader = sid('tree-reader')
    const child = sid('tree-child')
    storeConversation(stored, root)
    for (const id of [parent, sibling, child]) {
      stored.set(id, { meta: header(id, { origin: 'subagent', parentSession: root, delegationDepth: 1 }), events: [] })
    }
    // A subagent Session is owned by subagent routing, so the read goes through the context reader directly.
    const session = mint(ctx, reader, { meta: { cwd: '/proj', origin: 'subagent', parentSession: parent } })
    const relay = (text: string, source: object): void => {
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }],
        // Plugin source kinds are declared by packages this suite does not compose.
        source: source as never,
      }), { surfaceOp: 'append' })
    }
    session.append('turn/start', { turn: 1 })
    relay('task from the nested parent', { kind: 'agent-message', form: 'relay', senderSessionId: parent })
    relay('note from a sibling', { kind: 'agent-message', form: 'relay', senderSessionId: sibling })
    relay('steer from the root', { kind: 'agent-message', form: 'relay', senderSessionId: root })
    relay('child settled', { kind: 'subagent-settled', form: 'notice', summary: 'done', senderSessionId: child })
    relay('team delivery', { kind: 'team-message', teamId: 't', messageId: 'm', senderId: root, senderName: 'lead' })
    relay('from a deleted Session', { kind: 'agent-message', form: 'relay', senderSessionId: sid('gone') })
    relay('own words', { kind: 'user' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    // The root is live, so its header comes from the Session registry rather than persistence.
    stored.delete(root)
    mint(ctx, root, { meta: { cwd: '/proj' } })

    const value = await readSessionContext(ctx, { session } as Agent)
    expect(value.messages.map(message => [message.sourceKind, message.origin])).toEqual([
      ['agent-message', 'subagent'],
      ['agent-message', 'subagent'],
      ['agent-message', 'main'],
      ['subagent-settled', 'subagent'],
      ['team-message', 'main'],
      ['agent-message', undefined],
      ['user', 'subagent'],
    ])
    await ctx.fiber.dispose()
  })

  it('reports a missing Session', async () => {
    const { ctx } = await composed()
    const response = await (await remote(ctx)).context({ sessionId: sid('missing') })
    expect(response).toMatchObject({ ok: false, error: { code: 'session/not-found' } })
    await ctx.fiber.dispose()
  })
})

describe('workspace/session-release', () => {
  it('cancels and disposes the Agent the controller started, and leaves a foreign Agent', async () => {
    const { ctx, stored, cancels } = await composed({ status: 'running' })
    const id = sid('trashed')
    storeConversation(stored, id)
    await (await remote(ctx)).resume({ sessionId: id })
    expect(ctx.agents.get(id)).toBeDefined()
    await ctx.parallel('workspace/session-release', { sessionId: id })
    expect(cancels.at(-1)).toHaveBeenCalledWith({ kind: 'user' })
    expect(ctx.agents.get(id)).toBeUndefined()

    const foreign = sid('foreign-release')
    const session = mint(ctx, foreign, { meta: { cwd: '/proj' } })
    await registerTestAgent(ctx, { id: foreign, session, status: 'idle', ctx } as Agent)
    await ctx.parallel('workspace/session-release', { sessionId: foreign })
    expect(ctx.agents.get(foreign)).toBeDefined()
    await ctx.fiber.dispose()
  })
})

describe('idle Agent release', () => {
  const idleMs = 600_000
  const controlled = (ctx: Context, idleAgentReleaseMs = idleMs) => createSessionTestRemote(ctx, {
    defaultModelSelection: () => ({ provider: 'default-provider', model: 'default-model' }),
    cwd: '/tmp',
    idleAgentReleaseMs,
  })
  const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 20) })
  /** Advance past the idle time and let the asynchronous check finish. */
  const idle = async (ms = idleMs + 120_000) => {
    for (let passed = 0; passed < ms; passed += 60_000) {
      vi.advanceTimersByTime(60_000)
      await settle()
    }
  }
  const fakeClock = () => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }) }
  afterEach(() => { vi.useRealTimers() })

  it('stops an unused Agent, keeps its Session listed, and resumes it on the next use', async () => {
    fakeClock()
    const { ctx, stored } = await composed()
    const id = sid('released')
    storeConversation(stored, id)
    const removed: SessionId[] = []
    ctx.on('api-session/removed', (sessionId) => { removed.push(sessionId) })
    const session = await controlled(ctx)
    await session.resume({ sessionId: id })
    const before = ctx.agents.get(id)
    expect(before).toBeDefined()

    await idle(idleMs - 60_000)
    expect(ctx.agents.get(id)).toBe(before)
    await idle()
    expect(ctx.agents.get(id)).toBeUndefined()
    expect(ctx.sessions.get(id)).toBeUndefined()
    expect(removed).toEqual([])
    const listed = await session.list({})
    if (!listed.ok) throw listed.error
    expect(JSON.stringify(listed.value)).toContain(id)

    // The closed conversation has no turn to continue, but the request still brings the Agent back.
    await session.resume({ sessionId: id })
    expect(ctx.agents.get(id)).toBeDefined()
    expect(ctx.agents.get(id)).not.toBe(before)
    await ctx.fiber.dispose()
  })

  it('keeps a followed Session and releases it once the follow ends', async () => {
    fakeClock()
    const { ctx, stored } = await composed()
    const id = sid('followed')
    storeConversation(stored, id)
    const session = await controlled(ctx)
    await session.resume({ sessionId: id })
    const abort = new AbortController()
    const follow = session.follow({ address: { kind: 'session', sessionId: id }, activate: true }, abort.signal)[Symbol.asyncIterator]()
    await follow.next()
    const waiting = follow.next().catch((aborted: unknown) => aborted)

    await idle()
    expect(ctx.agents.get(id)).toBeDefined()
    abort.abort()
    await waiting
    await follow.return?.()
    await idle()
    expect(ctx.agents.get(id)).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('keeps Agents that are working, hold input, own Session work or a sidebar terminal, or have a live subagent', async () => {
    fakeClock()
    const { ctx, stored } = await composed()
    const [running, queued, active, maintained, parent, shell] = [
      sid('running'), sid('queued'), sid('active'), sid('maintained'), sid('parent'), sid('shell'),
    ]
    const ids = [running, queued, active, maintained, parent, shell]
    const terminals = [{ id: 'terminal' }]
    ctx.provide('terminalController', { list: (id: SessionId) => id === shell ? terminals : [] } as never)
    const session = await controlled(ctx)
    for (const id of ids) {
      storeConversation(stored, id)
      await session.resume({ sessionId: id })
    }
    Object.assign(ctx.agents.get(running)!, { status: 'running' })
    Object.assign(ctx.agents.get(queued)!, { inbox: { nextTurn: [{}], nextStep: [] } })
    ctx.on('workspace/session-activity', async (request, next) => [
      ...await next(), ...request.sessionId === active ? [{ kind: 'job', items: [] } as never] : [],
    ])
    Object.assign(ctx.agents.get(maintained)!, { whenIdle: () => new Promise(() => {}) })
    const child = sid('child')
    await registerTestAgent(ctx, {
      id: child, session: mint(ctx, child, { meta: { cwd: '/proj', origin: 'subagent', parentSession: parent } }), status: 'idle', ctx,
    } as Agent)

    await idle()
    for (const id of ids) expect(ctx.agents.get(id), id).toBeDefined()

    Object.assign(ctx.agents.get(running)!, { status: 'idle' })
    terminals.length = 0
    await idle()
    expect(ctx.agents.get(running)).toBeUndefined()
    expect(ctx.agents.get(shell)).toBeUndefined()
    // The controller did not start the child.
    expect(ctx.agents.get(child)).toBeDefined()
    await ctx.fiber.dispose()
  })

  it('keeps an Agent with a planned cache refresh or idle compaction', async () => {
    fakeClock()
    const { ctx, stored } = await composed()
    const id = sid('planned')
    storeConversation(stored, id)
    let pending = true
    ctx.provide('idleContext', { pending: (sessionId: SessionId) => pending && sessionId === id } as never)
    const session = await controlled(ctx)
    await session.resume({ sessionId: id })
    await idle()
    expect(ctx.agents.get(id)).toBeDefined()
    pending = false
    await idle()
    expect(ctx.agents.get(id)).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('keeps every Agent when the release time is 0', async () => {
    fakeClock()
    const { ctx, stored } = await composed()
    const id = sid('kept')
    storeConversation(stored, id)
    await (await controlled(ctx, 0)).resume({ sessionId: id })
    await idle()
    expect(ctx.agents.get(id)).toBeDefined()
    await ctx.fiber.dispose()
  })
})
