// @vitest-environment jsdom
/** What the plugin registers while its access and services last, what its actions send, and that everything leaves with it. */
import { render } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import type { AccessEffect } from '@deepseek-ai/dsh-api-remote-access/client'
import { whenAllowed } from '@deepseek-ai/dsh-api-remote-access/src/client/when-allowed.ts'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import type { RunningItem } from '../src/client/running-items.ts'
import type { RunningPageInjected } from '../src/client/RunningPage.tsx'
import { TerminalOpener, type TerminalOpenerInjected } from '../src/client/TerminalOpener.tsx'
import { job, row, sessionList, sid, status, terminal } from './fixtures.client.ts'

const roots: Context[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

const SEATS = ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'conversation.session.header.actions'] as const
const OK = { ok: true, value: {} }

/** Yield the scripted frames, then stay open until cancellation. */
async function* frames<T>(signal: AbortSignal, ...values: T[]): AsyncIterable<T> {
  yield* values
  await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

interface Tab { readonly id: string; readonly kind: string; readonly contentId: string }

async function bench({ terminals = true, terminalKind = true } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true },
    'conversation.session.header.actions': { kind: 'list', scope: 'session' },
  } } as never, () => null)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const remote = {
    job: { watchRunning: vi.fn((signal: AbortSignal) => frames(signal, { type: 'running', jobs: [job('j1', { owner: sid('main') })] })), kill: vi.fn(async () => OK) },
    session: { cancel: vi.fn(async () => OK) },
    subagents: { interruptByUser: vi.fn(async () => OK) },
    terminal: { watchRunning: vi.fn((signal: AbortSignal) => frames(signal, [terminal('t1', 'main')])), close: vi.fn(async () => OK) },
  }
  const { terminal: terminalRemote, ...base } = remote
  new TestRemote(ctx, terminals ? { ...base, terminal: terminalRemote } : base)
  const allowed = createSnapshotStore(true)
  ctx.provide('remoteAccess', {
    whenAccess: (_action: string, callback: () => AccessEffect) => whenAllowed(ctx, allowed, callback, 'test access'),
  } as never)
  ctx.provide('sessions', {
    list: createSnapshotStore<SessionListState>(sessionList(row('main'), row('child', { origin: 'subagent', parentId: sid('main') }))),
    subagentAddress: (id: SessionId) => id === sid('child') ? { parentSessionId: sid('main'), childSessionId: id, mode: 'unknown' } : undefined,
  } as never)
  ctx.provide('uiSession', { sessionStatus: createSnapshotStore<SessionStatusSnapshot>(new Map([[sid('main'), status(true)], [sid('child'), status(true)]])) } as never)
  ctx.provide('uiSession:sessionStatus' as never, {} as never)
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', { openSession } as never)
  const tabs: Tab[] = []
  const bound = new Map<string, string>()
  const mounted = createSnapshotStore<SessionId | undefined>(undefined)
  const sidebar = {
    mounted, tabsIn: vi.fn(() => tabs), isExpanded: vi.fn(() => false), toggleExpanded: vi.fn(), focus: vi.fn(), closeIn: vi.fn(),
    openTab: vi.fn((kind: string) => { tabs.push({ id: `tab-${tabs.length}`, kind, contentId: `content-${tabs.length}` }) }),
  }
  if (terminals) {
    ctx.provide('sidebarRight', sidebar as never)
    ctx.provide('sidebarRightTabs', { get: (kind: string) => terminalKind ? { kind } : undefined } as never)
    ctx.provide('webTerminals', {
      boundTerminal: (_session: SessionId, content: string) => bound.get(content),
      bind: (_session: SessionId, content: string, id: string) => { bound.set(content, id) },
    } as never)
  }
  const fiber = ctx.plugin({ inject, apply })
  await fiber.await()
  const face = () => (slots.entries('main')[0]!.inject as () => Pick<RunningPageInjected, keyof RunningPageInjected>)()
  const listed = async (count: number): Promise<readonly RunningItem[]> => {
    await vi.waitFor(() => { expect(face().hooks.items.getSnapshot()).toHaveLength(count) })
    return face().hooks.items.getSnapshot()
  }
  const opener = () => (slots.entries('conversation.session.header.actions')[0]!.inject as (id: SessionId) => Pick<TerminalOpenerInjected, keyof TerminalOpenerInjected>)(sid('main'))
  return { slots, remote, allowed, openSession, sidebar, tabs, bound, mounted, fiber, face, listed, opener }
}

describe('apply', () => {
  it('registers the entry, its count, and the page while the Peer may read every Session\'s commands', async () => {
    const { slots, allowed, listed, remote, fiber } = await bench()
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(1)
    expect(slots.entries('main')[0]!.options).toMatchObject({ key: 'running' })
    const entry = slots.entries('sidebar.panellist')[0]!
    expect(entry.options).toMatchObject({ id: 'running', order: 12 })
    expect(resolveSlotLabel(entry.options.label)).toBe('正在运行')
    expect(slots.entries('sidebar.panellist.trailing')[0]!.options).toMatchObject({ id: 'running' })
    expect((await listed(4)).map(item => item.kind)).toEqual(['agent', 'subagent', 'command', 'terminal'])
    const [signal] = remote.job.watchRunning.mock.calls[0]!
    allowed.set(false)
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(0)
    expect(signal.aborted).toBe(true)
    allowed.set(true)
    await listed(4)
    await fiber.dispose()
    for (const seat of SEATS) expect(slots.entries(seat)).toHaveLength(0)
    expect(remote.terminal.watchRunning.mock.calls.every(([terminalSignal]) => terminalSignal.aborted)).toBe(true)
  })

  it('works without the terminal services', async () => {
    const { listed, slots, face, openSession } = await bench({ terminals: false })
    expect((await listed(3)).map(item => item.kind)).toEqual(['agent', 'subagent', 'command'])
    expect(slots.entries('conversation.session.header.actions')).toHaveLength(0)
    const gone: RunningItem = { kind: 'terminal', id: 't1', sessionId: sid('main'), name: 'gone', facts: [] }
    face().open(gone)
    expect(openSession).not.toHaveBeenCalled()
    expect(await face().stop(gone)).toBe(false)
  })

  it('opens and stops each kind through its owner', async () => {
    const { face, listed, remote, openSession } = await bench()
    const [agent, subagent, command, shell] = await listed(4) as [RunningItem, RunningItem, RunningItem, RunningItem]
    const { open, stop } = face()
    for (const item of [agent, subagent, command]) open(item)
    expect(openSession.mock.calls).toEqual([['main'], [{ parentSessionId: 'main', childSessionId: 'child', mode: 'unknown' }], ['main']])
    expect(await Promise.all([agent, subagent, command, shell].map(stop))).toEqual([true, true, true, true])
    expect(remote.session.cancel).toHaveBeenCalledWith({ sessionId: 'main' })
    expect(remote.subagents.interruptByUser).toHaveBeenCalledWith('child')
    expect(remote.job.kill).toHaveBeenCalledWith({ sessionId: 'main', jobId: 'j1' })
    expect(remote.terminal.close).toHaveBeenCalledWith('main', 't1')
    const shared: RunningItem = { kind: 'command', id: 'j2', name: 'shared', facts: [] }
    open(shared)
    expect(openSession).toHaveBeenCalledTimes(3)
    expect(await stop(shared)).toBe(false)
  })

  it('shows an opened terminal once its Session is on screen, then reuses and closes its tab', async () => {
    const { face, listed, opener, openSession, sidebar, bound, mounted, remote } = await bench()
    const shell = (await listed(4))[3]!
    face().open(shell)
    expect(openSession).toHaveBeenCalledWith('main')
    opener().reveal()
    expect(sidebar.openTab).not.toHaveBeenCalled()
    mounted.set(sid('main'))
    const { hooks, reveal } = opener()
    const props = { useRequested: bindSnapshotSelector(hooks.requested), reveal }
    render(<TerminalOpener {...props as typeof props & Parameters<typeof TerminalOpener>[0]} />)
    expect(sidebar.openTab).toHaveBeenCalledExactlyOnceWith('terminal', { params: { terminalId: 't1' } })
    expect(bound).toEqual(new Map([['content-0', 't1']]))
    reveal()
    expect(sidebar.openTab).toHaveBeenCalledOnce()

    face().open(shell)
    opener().reveal()
    expect(sidebar.openTab).toHaveBeenCalledOnce()
    expect(sidebar.toggleExpanded).toHaveBeenCalledOnce()
    expect(sidebar.focus).toHaveBeenCalledWith('tab-0')
    sidebar.isExpanded.mockReturnValue(true)
    face().open(shell)
    opener().reveal()
    expect(sidebar.toggleExpanded).toHaveBeenCalledOnce()

    expect(await face().stop(shell)).toBe(true)
    expect(sidebar.closeIn).toHaveBeenCalledWith('main', 'tab-0')
    expect(remote.terminal.close).not.toHaveBeenCalled()
  })

  it('opens only the Session when no tab kind shows terminals', async () => {
    const { face, listed, opener, openSession, sidebar, mounted } = await bench({ terminalKind: false })
    mounted.set(sid('main'))
    face().open((await listed(4))[3]!)
    opener().reveal()
    expect(openSession).toHaveBeenCalledWith('main')
    expect(sidebar.openTab).not.toHaveBeenCalled()
  })

  it('empties a set whose stream fails for good and reports it', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { allowed, remote, listed } = await bench()
    await listed(4)
    allowed.set(false)
    // A stream that ends before its first frame is a terminal failure.
    remote.job.watchRunning.mockImplementationOnce(async function* () { await Promise.resolve() } as never)
    allowed.set(true)
    await vi.waitFor(() => { expect(report).toHaveBeenCalledOnce() })
    expect((await listed(3)).some(item => item.kind === 'command')).toBe(false)
  })
})
