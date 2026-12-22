// @vitest-environment jsdom
import { MutableSessionEventSource, type SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/src/client/contract/events.ts'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OverviewTranslations } from '../src/client/translation-runs.ts'

beforeEach(() => { vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] }) })
afterEach(() => { vi.useRealTimers() })

let seq = 0
const entry = (type: string, data: object, kind = 'event') =>
  ({ type: kind, event: { type, seq: ++seq, time: seq, data } }) as SessionEventLikeEntry
const chunk = (type: 'text-delta' | 'reasoning-delta', text: string, attemptId = 'a1') =>
  entry('assistant/live-chunk', { attemptId, turn: 1, step: 1, chunk: { type, index: 0, text } }, 'transient')
const message = (...content: object[]) => entry('assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content }, stream: [] })
const text = (value: string) => ({ type: 'text', text: value })
const end = (kind = 'completed') => entry('turn/end', { turn: 1, reason: { kind } })

function harness() {
  const runs = new OverviewTranslations()
  const session = createSnapshotStore({ removed: false, openState: 'open' })
  const begin = () => {
    const eventSource = new MutableSessionEventSource()
    const release = vi.fn()
    const open = vi.fn()
    runs.follow('key', { binding: { session, eventSource }, release } as object as SessionReference, open)
    const queue = (...entries: SessionEventLikeEntry[]) => { for (const item of entries) eventSource.append(item) }
    const push = (...entries: SessionEventLikeEntry[]) => {
      queue(...entries)
      vi.advanceTimersToNextFrame()
    }
    return { release, open, queue, push }
  }
  return { runs, session, begin, run: () => runs.store.getSnapshot().key }
}

it('streams only the reply text and releases the chat when the turn completes', () => {
  const b = harness()
  const { push, release, open } = b.begin()
  expect(b.run()).toEqual({ status: 'streaming', text: '', shown: true, open })
  push(chunk('reasoning-delta', 'Let me think'))
  expect(b.run()?.text).toBe('')
  const published = vi.fn()
  b.runs.store.subscribe(published)
  push(chunk('text-delta', '# 关'), chunk('text-delta', '于'))
  expect(published).toHaveBeenCalledOnce()
  expect(b.run()).toMatchObject({ status: 'streaming', text: '# 关于' })
  expect(release).not.toHaveBeenCalled()
  push(message({ type: 'reasoning', text: 'Let me think' }, text('# 关于\n')), end())
  expect(b.run()).toMatchObject({ status: 'done', text: '# 关于\n' })
  expect(release).toHaveBeenCalledOnce()
  push(chunk('text-delta', 'follow-up', 'a2'))
  expect(b.run()?.text).toBe('# 关于\n')
})

it('drops retried attempts and tool steps, and joins a reply continued after the output limit', () => {
  const { begin, run } = harness()
  const { push } = begin()
  push(chunk('text-delta', 'Reading the file'), message(text('Reading the file'), { type: 'tool-call' }))
  expect(run()?.text).toBe('')
  push(chunk('text-delta', 'par', 'a2'), entry('assistant/attempt', { turn: 1, step: 2, stream: [] }))
  expect(run()?.text).toBe('')
  push(chunk('text-delta', 'stale', 'a3'), chunk('text-delta', 'One, ', 'a4'), message(text('One, ')), chunk('text-delta', 'two', 'a5'))
  expect(run()?.text).toBe('One, two')
  push(message(text('two')), end())
  expect(run()).toMatchObject({ status: 'done', text: 'One, two' })
})

it('replaces a progress remark with the text block that follows it', () => {
  const { begin, run } = harness()
  const { push } = begin()
  const start = () => entry('assistant/live-chunk', {
    attemptId: 'a1', turn: 1, step: 1, chunk: { type: 'block-start', index: 0, blockType: 'text' },
  }, 'transient')
  push(start(), chunk('text-delta', 'I will translate this.'))
  expect(run()?.text).toBe('I will translate this.')
  push(start(), chunk('text-delta', '# 关于'))
  expect(run()?.text).toBe('# 关于')
  push(message(text('I will translate this.'), { type: 'reasoning', text: '' }, text('# 关于'), text('\n')), end())
  expect(run()).toMatchObject({ status: 'done', text: '# 关于' })
})

it.each([
  ['a failed turn', 'error', 'partial'],
  ['an empty reply', 'completed', ''],
])('marks %s incomplete and keeps the received text', (_name, reason, value) => {
  const { begin, run } = harness()
  const { push, release } = begin()
  push(message(text(value)), end(reason))
  expect(run()).toMatchObject({ status: 'incomplete', text: value })
  expect(release).toHaveBeenCalledOnce()
})

it.each([{ removed: true, openState: 'open' }, { removed: false, openState: 'error' }])('stops when the chat becomes unavailable: %o', (state) => {
  const b = harness()
  const { push, release } = b.begin()
  push(chunk('text-delta', 'partial'))
  b.session.set(state)
  vi.advanceTimersToNextFrame()
  expect(b.run()).toMatchObject({ status: 'incomplete', text: 'partial' })
  expect(release).toHaveBeenCalledOnce()
})

it('keeps the chosen version while text arrives and shows a new translation', () => {
  const b = harness()
  b.runs.show('key', true)
  expect(b.run()).toBeUndefined()
  const first = b.begin()
  b.runs.show('key', false)
  first.push(chunk('text-delta', 'first'))
  expect(b.run()).toMatchObject({ shown: false, text: 'first' })
  const second = b.begin()
  expect(first.release).toHaveBeenCalledOnce()
  expect(b.run()).toMatchObject({ shown: true, text: '', open: second.open })
  first.push(chunk('text-delta', 'late'))
  expect(b.run()?.text).toBe('')
})

it('releases current and late references after disposal', () => {
  const { runs, begin, run } = harness()
  const first = begin()
  first.push(chunk('text-delta', 'text'))
  first.queue(chunk('text-delta', ' pending'))
  runs.dispose()
  vi.advanceTimersToNextFrame()
  expect(first.release).toHaveBeenCalledOnce()
  expect(begin().release).toHaveBeenCalledOnce()
  expect(run()?.text).toBe('text')
})
