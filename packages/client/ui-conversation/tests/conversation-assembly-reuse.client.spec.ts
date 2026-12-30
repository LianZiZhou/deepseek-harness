/** 会话切回只复用同一代、同一窗口的组装结果。 */
import { Context } from '@deepseek-ai/cordis'
import type { SessionEventLike, SessionLiveEventEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import { TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { UiConversation } from '../src/client/conversation/assembly.ts'
import type { ConversationTimelineSnapshot } from '../src/client/contract/conversation.ts'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ConversationViewSnapshotMap {
    'reuse-probe': readonly string[]
    'other-probe': readonly string[]
    'location-probe': ConversationTimelineSnapshot
  }
  interface ConversationTurnDataMap {
    'location-probe': number
  }
}

function turn(seq: number, value = seq): SessionLiveEventEntry {
  return { type: 'event', event: { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: value } } }
}

function register(service: UiConversation, target = 'reuse-probe') {
  const match = vi.fn((event: SessionEventLike) => event.type === 'turn/start'
    ? { id: String(event.data.turn), role: 'start' as const } : null)
  const remove = service.events.register({
    kind: target, target, match, start: () => null, update: () => null,
    buildViewNode: ({ key, kind, id }) => ({ key, kind, id, target, data: null }),
  })
  service.views.register({
    target,
    create: () => ({
      empty: [],
      replace: ({ nodes }) => nodes.map(node => node.id),
      apply: ({ upserts }) => upserts.map(node => node.id),
    }),
  })
  return { match, remove }
}

function setup() {
  const ctx = new Context()
  const sessions = new TestSessions(async (operation) => { await operation() }, ctx)
  const owner = new Context()
  onTestFinished(async () => {
    await owner.fiber.dispose()
    await sessions.disposeScopes()
    await ctx.fiber.dispose()
  })
  const service = new UiConversation(owner, sessions)
  const probe = register(service)
  register(service, 'other-probe')
  async function open(name: string, entries = [turn(1)]) {
    const id = await sessions.add({ id: name, events: entries })
    const connection = sessions.retainFor(ctx, id, { source: 'testFixture' })
    const retain = () => sessions.retainFor(ctx, id, { source: 'mainView', facets: { conversation: true } })
    const reference = retain()
    await reference.ready
    const binding = service.binding(reference.binding)
    binding.activate('reuse-probe')
    const view = binding.target('reuse-probe')
    return { id, connection, reference, retain, binding, view, initial: view.getSnapshot() }
  }
  return { ctx, owner, service, sessions, open, ...probe }
}

describe('released Conversation assembly', () => {
  it('publishes empty views on release and restores the same nodes without replaying matches', async () => {
    const { open, match, sessions } = setup()
    const a = await open('a', [turn(1), turn(2)])
    const notify = vi.fn()
    const unsubscribe = a.view.subscribe(notify)
    expect(a.initial).toEqual(['1', '2'])
    a.reference.release()
    expect(a.view.getSnapshot()).toEqual([])
    expect(a.binding.openTurn.getSnapshot()).toBeUndefined()
    expect(notify).toHaveBeenCalledOnce()
    const other = a.binding.target('other-probe')
    const stop = other.subscribe(() => {})
    expect(other.getSnapshot()).toEqual([])
    a.retain()
    expect(match).toHaveBeenCalledTimes(2)
    expect(a.view.getSnapshot()).toBe(a.initial)
    expect(other.getSnapshot()).toEqual(['1', '2'])
    expect(a.binding.openTurn.getSnapshot()).toBe(2)
    await sessions.appendEvent(a.id, turn(3))
    expect(match).toHaveBeenCalledTimes(3)
    expect(a.binding.openTurn.getSnapshot()).toBe(3)
    stop()
    unsubscribe()
  })

  it('reuses identical entries across revisions but not replacements at the same sequence numbers', async () => {
    const { open, match, sessions } = setup()
    const first = turn(1)
    const a = await open('a', [first])
    a.reference.release()
    await sessions.replaceEvents(a.id, [first])
    const next = a.retain()
    expect(a.view.getSnapshot()).toBe(a.initial)
    expect(match).toHaveBeenCalledOnce()
    next.release()
    await sessions.replaceEvents(a.id, [turn(1, 7)])
    expect(match).toHaveBeenCalledOnce()
    expect(a.view.getSnapshot()).toEqual([])
    a.retain()
    expect(a.view.getSnapshot()).toEqual(['7'])
    expect(match).toHaveBeenCalledTimes(2)
  })

  it('replays after paging state or inherited history selection changes', async () => {
    const { open, match, sessions } = setup()
    const entries: SessionLiveEventEntry[] = [turn(1), {
      type: 'event', event: { type: 'session/end-seed', seq: SessionSeq(2), time: 2, data: { inherited: true } },
    }, turn(3)]
    const a = await open('a', entries)
    a.reference.release()
    await sessions.replaceEvents(a.id, entries, true)
    const next = a.retain()
    expect(match).toHaveBeenCalledTimes(6)
    next.release()
    a.binding.setInheritedHistoryFolded(true)
    a.retain()
    expect(a.view.getSnapshot()).toEqual(['3'])
    expect(a.binding.snapshot.getSnapshot().inheritedHistoryFolded).toBe(true)
  })

  it.each(['before', 'after'])('invalidates definitions removed %s release before the queued rebuild', async (timing) => {
    const { open, remove } = setup()
    const a = await open('a')
    if (timing === 'before') remove()
    a.reference.release()
    if (timing === 'after') remove()
    a.retain()
    expect(a.view.getSnapshot()).toEqual([])
  })

  it('keeps only the last two releases, including a revisited Session', async () => {
    const { open, match } = setup()
    const a = await open('a')
    const b = await open('b')
    const c = await open('c')
    a.reference.release()
    b.reference.release()
    a.retain().release()
    c.reference.release()
    a.retain()
    c.retain()
    expect(a.view.getSnapshot()).toBe(a.initial)
    expect(c.view.getSnapshot()).toBe(c.initial)
    expect(match).toHaveBeenCalledTimes(3)
    b.retain()
    expect(b.view.getSnapshot()).not.toBe(b.initial)
    expect(match).toHaveBeenCalledTimes(4)
  })

  it.each([[512, 512], [513, 1026]])('bounds retained work for a %i-entry window', async (size, calls) => {
    const { open, match } = setup()
    const a = await open('a', Array.from({ length: size }, (_, i) => turn(i + 1)))
    a.reference.release()
    a.retain()
    expect(match).toHaveBeenCalledTimes(calls)
  })

  it('clears and restores previously observed turn data with the facet', async () => {
    const { service, open, match } = setup()
    service.events.register({
      kind: 'location-probe',
      match: event => event.type === 'turn/start' ? { id: 'first', role: 'start' } : null,
      start: () => null, update: () => null,
      buildLocationData: (_, scope) => scope === 'turn'
        ? { kind: 'turn', turn: 1, key: 'location-probe', value: 42 } : null,
    })
    service.views.register({
      target: 'location-probe',
      create: () => ({
        empty: { turnOrder: [], turns: new Map() },
        replace: ({ timeline }) => timeline, apply: ({ timeline }) => timeline,
      }),
    })
    const a = await open('a')
    a.binding.activate('location-probe')
    const timeline = a.binding.target('location-probe').getSnapshot()
    const source = timeline?.turns.get(1)?.data.source('location-probe')
    expect(source?.getSnapshot()).toBe(42)
    a.reference.release()
    expect(source?.getSnapshot()).toBeUndefined()
    a.retain()
    expect(source?.getSnapshot()).toBe(42)
    expect(match).toHaveBeenCalledOnce()
  })

  it('forgets the fold when only a disconnected draft remains', async () => {
    const { ctx, sessions, open, match } = setup()
    const a = await open('a')
    sessions.retainFor(ctx, a.id, { source: 'testFixture', connection: false })
    a.reference.release()
    a.connection.release()
    a.retain()
    expect(match).toHaveBeenCalledTimes(2)
  })

  it('releases subscriptions with the service and never shares folds with a new instance', async () => {
    const { ctx, owner, sessions, open, match } = setup()
    const a = await open('a')
    a.reference.release()
    await owner.fiber.dispose()
    const next = new UiConversation(ctx, sessions)
    const replacement = register(next)
    const binding = next.binding(a.id)
    a.retain()
    expect(a.view.getSnapshot()).toEqual([])
    expect(match).toHaveBeenCalledOnce()
    expect(binding.openTurn.getSnapshot()).toBe(1)
    expect(replacement.match).toHaveBeenCalledOnce()
  })
})
