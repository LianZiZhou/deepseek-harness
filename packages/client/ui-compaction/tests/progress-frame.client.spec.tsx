// @vitest-environment jsdom
/** The registered layer over real Chat rows: which compaction it shows, when it holds a stream, and what it stores. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionControlSettings, CompactionProgressFrame, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CompactionFrameInjected } from '../src/client/progress/CompactionFrame.tsx'
import { applyProgress } from '../src/client/progress/index.ts'
import { DONE, ScriptedStream, WRITING } from './progress-harness.client.ts'

usePinnedBrowserLanguages('en-US')

const ROOT = 'session-1' as SessionId
const SETTINGS: CompactionControlSettings = {
  summaryProvider: '', summaryModel: '', summaryEffort: '', summaryFallback: true, prompt: '', compactAt: '', providers: {},
  keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true, display: 'bar',
}
const SNAPSHOT: CompactionProgressFrame = { kind: 'snapshot', run: WRITING, text: '## Goal\n', thinking: '' }

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

function row(kind: string, id: string, data: object): ChatNode {
  return { key: `${kind}:${id}`, id, kind, data } as never
}

const automatic = (id: string, status = 'running') => row('compaction', id, { kind: 'compaction-progress', status })
const landed = row('compaction', WRITING.compactionId, { kind: 'compaction', seq: 9 })
const manual = (commandId: string, outcome: object | null = null) =>
  row('manual-compaction', commandId, { command: { commandId, outcome }, compaction: null })

async function bench(first: ChatNode) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const streams: ScriptedStream[] = []
  runtime.remote.provideNamespaces({ compactionControl: {
    follow: (sessionId: string, signal: AbortSignal) => {
      const stream = new ScriptedStream(sessionId, signal)
      streams.push(stream)
      return stream.read()
    },
  } })
  const form = stubConfigForm<CompactionControlSettings>()
  runtime.ctx.provide('configForms', { get: (id: string) => id === 'compaction-control' ? form.scope : undefined } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  locale.register('common', { en: commonEn, zh: commonZh })
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.sessions.add({ id: ROOT, summary: { title: 'R', displayTitle: 'R', cwd: '/proj' } })
  const session = runtime.sessions.retain(ROOT)
  await session.ready

  const node = createSnapshotStore<ChatNode>(first)
  const useNode = bindSnapshotSelector(node)
  let listRenders = 0
  await runtime.root.declare({ 'conversation.chat.node.frame': { kind: 'hoc', scope: 'session' } } as const, ({ renderSlot, SessionProvider }) => {
    const current = useNode(value => value)
    listRenders += 1
    return (
      <SessionProvider session={session}>
        {renderSlot('conversation.chat.node.frame', { node: current, flowKey: current.key, groupPart: undefined }, {
          children: <p>native row</p>,
        })}
      </SessionProvider>
    )
  })
  const plugin = await runtime.mount({
    inject: ['slots', 'sessions', 'locale', 'remote', 'remote:compactionControl', 'configForms'], apply: applyProgress,
  })
  const view = runtime.renderRoot()
  const send = async (stream: ScriptedStream, ...frames: CompactionProgressFrame[]): Promise<void> => {
    await act(async () => {
      stream.push(...frames)
      await Promise.resolve()
    })
  }
  return {
    runtime, streams, form, plugin, view, send, listRenders: () => listRenders,
    show: (next: ChatNode) => { act(() => { node.set(next) }) },
    card: () => view.container.querySelector<HTMLElement>('[data-compaction-display]'),
  }
}

describe('compaction rows', () => {
  it('keeps the native row until a frame of its compaction arrives, then shows the card in its place', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    expect(b.streams.map(stream => stream.sessionId)).toEqual([ROOT])
    expect(b.view.getByText('native row')).toBeTruthy()
    await b.send(b.streams[0]!, { kind: 'idle' })
    expect(b.card()).toBeNull()

    const before = b.listRenders()
    await b.send(b.streams[0]!, SNAPSHOT)
    await vi.waitFor(() => { expect(b.card()).not.toBeNull() })
    expect(b.view.queryByText('native row')).toBeNull()
    await b.send(b.streams[0]!, { kind: 'delta', run: WRITING, text: 'Ship it', thinking: '' })
    await vi.waitFor(() => { expect(b.card()?.textContent).toContain('Ship it') })
    expect(b.listRenders()).toBe(before)
  })

  it('shows only the run of its own compaction', async () => {
    const b = await bench(automatic('another-compaction'))
    await b.send(b.streams[0]!, SNAPSHOT)
    expect(b.card()).toBeNull()
    expect(b.view.getByText('native row')).toBeTruthy()
  })

  it('matches a manual compaction by the command that started it', async () => {
    const b = await bench(manual('command-1'))
    await b.send(b.streams[0]!, SNAPSHOT)
    expect(b.card()).toBeNull()
    const run = { ...WRITING, trigger: 'manual', sourceCommandId: 'command-1' as NonNullable<CompactionRunStatus['sourceCommandId']> } as const
    await b.send(b.streams[0]!, { ...SNAPSHOT, run })
    await vi.waitFor(() => { expect(b.card()?.textContent).toContain('Manual') })
  })

  it.each([
    ['a settled automatic compaction', automatic(WRITING.compactionId, 'ended')],
    ['a landed checkpoint', landed],
    ['a finished command', manual('command-1', { kind: 'success' })],
    ['any other row', row('user-message', 'm1', {})],
  ])('opens no stream for %s', async (_name, node) => {
    const b = await bench(node)
    expect(b.streams).toHaveLength(0)
    expect(b.view.getByText('native row')).toBeTruthy()
  })

  it('closes the stream when the compaction lands, and with the row', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    await b.send(b.streams[0]!, SNAPSHOT)
    b.show(landed)
    expect(b.streams[0]!.signal.aborted).toBe(true)
    expect(b.view.getByText('native row')).toBeTruthy()

    b.show(automatic('compaction-2'))
    expect(b.streams).toHaveLength(2)
    expect(b.card()).toBeNull()
    b.view.unmount()
    expect(b.streams[1]!.signal.aborted).toBe(true)
  })

  it('continues from the snapshot of the next Host generation', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    await b.send(b.streams[0]!, SNAPSHOT)
    await vi.waitFor(() => { expect(b.card()).not.toBeNull() })
    await act(async () => { b.streams[0]!.end() })
    await vi.waitFor(() => { expect(b.streams).toHaveLength(2) })
    expect(b.card()).not.toBeNull()
    await b.send(b.streams[1]!, { ...SNAPSHOT, run: DONE, text: '## Result\n' })
    await vi.waitFor(() => { expect(b.card()?.textContent).toContain('Compaction complete') })
    expect(b.view.getByRole('region', { name: 'Summary text' }).textContent).toBe('Result')
  })

  it('returns to the native row when the Host refuses the stream', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    const info = vi.spyOn(b.runtime.ctx.logger, 'info').mockImplementation(() => {})
    await b.send(b.streams[0]!, SNAPSHOT)
    await act(async () => { b.streams[0]!.end(new Error('forbidden')) })
    await vi.waitFor(() => { expect(b.view.getByText('native row')).toBeTruthy() })
    expect(b.card()).toBeNull()
    expect(info).toHaveBeenCalled()
  })

  it('advances the elapsed time between frames and stops with the run', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    const elapsed = () => b.card()?.querySelector('[data-compaction-elapsed]')?.textContent
    await b.send(b.streams[0]!, SNAPSHOT)
    expect(elapsed()).toBe('4s')
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(elapsed()).toBe('7s')
    await b.send(b.streams[0]!, { kind: 'delta', run: DONE, text: '', thinking: '' })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(elapsed()).toBe('12s')
  })
})

describe('display setting', () => {
  it('shows the stored display, and live text before the settings arrive', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    await b.send(b.streams[0]!, SNAPSHOT)
    await vi.waitFor(() => { expect(b.card()?.dataset.compactionDisplay).toBe('stream') })
    expect(b.view.queryByRole('button', { name: 'Progress display' })).toBeNull()
    act(() => { b.form.publish({ status: 'ready', value: SETTINGS, writable: true }) })
    expect(b.card()?.dataset.compactionDisplay).toBe('bar')
    act(() => { b.form.publish({ writable: false }) })
    expect(b.view.queryByRole('button', { name: 'Progress display' })).toBeNull()
  })

  it('stores the display chosen in the card and reports a refusal', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    const warn = vi.spyOn(b.runtime.ctx.logger, 'warn').mockImplementation(() => {})
    await b.send(b.streams[0]!, SNAPSHOT)
    act(() => { b.form.publish({ status: 'ready', value: SETTINGS, writable: true }) })
    const choose = async (name: string): Promise<void> => {
      fireEvent.click(b.view.getByRole('button', { name: 'Progress display' }))
      fireEvent.click(await screen.findByRole('menuitem', { name }))
    }
    await choose('Steps')
    expect(b.form.set).toHaveBeenCalledExactlyOnceWith('display', 'steps')
    expect(warn).not.toHaveBeenCalled()
    b.form.set.mockResolvedValueOnce(false)
    await choose('Single line')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(1) })
    b.form.set.mockRejectedValueOnce(new Error('disconnected'))
    await choose('Token meters')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(2) })
  })
})

describe('lifecycle', () => {
  it('shares one run per Session between its rows', async () => {
    const b = await bench(landed)
    const [entry] = b.runtime.slots.entries('conversation.chat.node.frame')
    const inject: (sessionId: SessionId) => CompactionFrameInjected = entry!.inject as never
    expect(inject(ROOT).hooks.compactionRun).toBe(inject(ROOT).hooks.compactionRun)
    expect(() => inject('missing' as SessionId)).toThrow(/unavailable/)
  })

  it('restores the native rows and closes the stream when the plugin leaves', async () => {
    const b = await bench(automatic(WRITING.compactionId))
    await b.send(b.streams[0]!, SNAPSHOT)
    await vi.waitFor(() => { expect(b.card()).not.toBeNull() })
    await b.plugin.dispose()
    expect(b.view.getByText('native row')).toBeTruthy()
    expect(b.streams[0]!.signal.aborted).toBe(true)
    expect(b.runtime.slots.entries('conversation.chat.node.frame')).toHaveLength(0)
  })
})
