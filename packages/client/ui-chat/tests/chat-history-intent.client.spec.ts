// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { ChatNavigation, type ChatNavigationInput } from '../src/client/chat/use-chat-navigation.ts'
import { ChatReading } from '../src/client/chat/use-chat-reading.ts'
import { ChatViewport } from '../src/client/chat/use-chat-viewport.ts'
import { ScrollFollow } from '../src/client/chat/use-scroll-follow.ts'

function fixture({ historyShort = false, followingTail = false } = {}) {
  const viewport = new ChatViewport()
  vi.spyOn(viewport, 'confirmHistoryStart').mockReturnValue(true)
  const mode = vi.spyOn(viewport, 'historyConsumption').mockReturnValue('native')
  const reading = new ChatReading(viewport, { read: () => null, save: () => {} }, {
    initialized: true, followingTail, activeTurn: 1,
  }, () => {}, new ScrollFollow(followingTail, 24))
  const loadOlder = vi.fn()
  const consumeOlder = vi.fn(() => true)
  const onIntent = vi.fn()
  const onFilling = vi.fn()
  let input: ChatNavigationInput = {
    isOpen: true, firstSeq: SessionSeq(20), hasMore: true, loadingOlder: false,
    historyLoadStatus: 'idle', historyShort, loadOlder, consumeOlder, loadThrough: async () => {},
  }
  const navigation = new ChatNavigation(viewport, reading, input, () => {}, onIntent, onFilling)
  const check = () => {
    navigation.requestHistoryCheck()
    vi.advanceTimersByTime(20)
  }
  const update = (next: Partial<ChatNavigationInput>) => {
    input = { ...input, ...next }
    navigation.setInput(input)
  }
  const ready = () => { update({ historyLoadStatus: 'pendingConsumption' }) }
  return { viewport, navigation, reading, mode, loadOlder, consumeOlder, onIntent, onFilling, check, update, ready }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('history consumption intent', () => {
  it.each(['motion', 'pointer', 'unavailable'] as const)('leaves an automatic page for a click after %s', (blocker) => {
    const h = fixture()
    h.check()
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.ready()
    h.mode.mockReturnValue(blocker)
    h.check()
    expect(h.onIntent).toHaveBeenLastCalledWith('none')
    h.mode.mockReturnValue('native')
    h.ready()
    h.check()
    h.check()
    expect(h.consumeOlder).not.toHaveBeenCalled()
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.navigation.loadEarlier()
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it.each(['touch', 'inner-scroll'] as const)('continues automatic consumption after %s ends', (blocker) => {
    const h = fixture()
    h.check()
    h.ready()
    h.mode.mockReturnValue(blocker)
    h.check()
    expect(h.onIntent).toHaveBeenLastCalledWith('auto')
    expect(h.consumeOlder).not.toHaveBeenCalled()
    h.mode.mockReturnValue('native')
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it.each(['motion', 'touch', 'pointer', 'inner-scroll', 'unavailable'] as const)(
    'uses baseline manual paging for a cached page without consulting the automatic %s gate', (blocker) => {
      const h = fixture()
      h.ready()
      h.mode.mockReturnValue(blocker)
      const begin = vi.spyOn(h.viewport, 'beginManualPaging')
      h.navigation.loadEarlier()
      h.check()
      expect(h.mode).not.toHaveBeenCalled()
      expect(begin).toHaveBeenCalledOnce()
      expect(h.loadOlder).not.toHaveBeenCalled()
      expect(h.consumeOlder).toHaveBeenCalledOnce()
      expect(h.onIntent).toHaveBeenLastCalledWith('none')
      h.navigation.dispose()
    },
  )

  it('joins a pending automatic request when clicked and consumes once after it returns', () => {
    const h = fixture()
    h.check()
    h.navigation.loadEarlier()
    h.check()
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.ready()
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    expect(h.onIntent).toHaveBeenLastCalledWith('none')
    h.navigation.dispose()
  })

  it.each(['touch', 'inner-scroll'] as const)('keeps %s ahead of an active motion blocker', (input) => {
    const viewport = new ChatViewport()
    const root = document.createElement('div')
    const inner = document.createElement('div')
    inner.dataset.stepProcessBody = ''
    root.append(inner)
    document.body.append(root)
    viewport.attach(root, root)
    vi.spyOn(viewport.motion, 'active').mockReturnValue(true)
    if (input === 'touch') root.dispatchEvent(new Event('touchstart', { bubbles: true }))
    else inner.dispatchEvent(new Event('scroll'))
    expect(viewport.historyConsumption()).toBe(input)
    viewport.detach()
    root.remove()
  })

  it('does not consume a cached page on a fresh view until clicked', () => {
    const h = fixture()
    h.ready()
    h.check()
    expect(h.consumeOlder).not.toHaveBeenCalled()
    h.navigation.loadEarlier()
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })
})

describe('automatic fill of the opening window', () => {
  it('loads and consumes one page at a time until the window holds an ordinary page', () => {
    const h = fixture({ historyShort: true, followingTail: true })
    h.navigation.requestHistoryCheck()
    expect(h.onFilling).toHaveBeenLastCalledWith(true)
    expect(h.loadOlder).not.toHaveBeenCalled()
    vi.advanceTimersByTime(20)
    expect(h.loadOlder).toHaveBeenCalledExactlyOnceWith({ fill: true })
    h.check()
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.ready()
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.update({ historyLoadStatus: 'idle' })
    h.check()
    expect(h.loadOlder).toHaveBeenCalledTimes(2)
    h.ready()
    h.check()
    h.update({ historyLoadStatus: 'idle', historyShort: false })
    h.check()
    expect(h.onFilling).toHaveBeenLastCalledWith(false)
    expect(h.loadOlder).toHaveBeenCalledTimes(2)
    expect(h.consumeOlder).toHaveBeenCalledTimes(2)
    expect(h.onIntent).not.toHaveBeenCalled()
    h.navigation.dispose()
  })

  it('goes on while the transcript leaves room in its viewport', () => {
    const h = fixture({ followingTail: true })
    const underfilled = vi.spyOn(h.viewport, 'underfilled').mockReturnValue(true)
    h.check()
    expect(h.loadOlder).toHaveBeenCalledExactlyOnceWith({ fill: true })
    h.ready()
    h.check()
    underfilled.mockReturnValue(false)
    h.update({ historyLoadStatus: 'idle' })
    h.check()
    expect(h.onFilling).toHaveBeenLastCalledWith(false)
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it.each([{ hasMore: false }, { historyLoadStatus: 'error' as const }])('stops at %o', (end) => {
    const h = fixture({ historyShort: true, followingTail: true })
    h.check()
    h.update(end)
    h.check()
    expect(h.onFilling).toHaveBeenLastCalledWith(false)
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it('holds the row a reader looks at when a page arrives above it', () => {
    const h = fixture({ historyShort: true })
    h.mode.mockReturnValue('preserve')
    const hold = vi.spyOn(h.viewport, 'beginPreserving')
    vi.spyOn(h.viewport, 'preserving', 'get').mockReturnValue(true)
    h.check()
    h.ready()
    h.check()
    expect(hold).toHaveBeenCalledOnce()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it.each(['touch', 'pointer', 'inner-scroll', 'motion'] as const)('waits for %s to end before it consumes a page', (blocker) => {
    const h = fixture({ historyShort: true })
    h.check()
    h.ready()
    h.mode.mockReturnValue(blocker)
    h.check()
    expect(h.consumeOlder).not.toHaveBeenCalled()
    expect(h.onFilling).toHaveBeenLastCalledWith(true)
    h.mode.mockReturnValue('native')
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it('hands the waiting page to the button where the browser does not report the end of a scroll', () => {
    const reported = Object.getOwnPropertyDescriptor(window, 'onscrollend')
    Reflect.deleteProperty(window, 'onscrollend')
    onTestFinished(() => { if (reported !== undefined) Object.defineProperty(window, 'onscrollend', reported) })
    const h = fixture({ historyShort: true })
    h.check()
    h.ready()
    h.mode.mockReturnValue('unavailable')
    h.check()
    expect(h.onFilling).toHaveBeenLastCalledWith(false)
    h.mode.mockReturnValue('native')
    h.check()
    expect(h.consumeOlder).not.toHaveBeenCalled()
    h.navigation.loadEarlier()
    h.check()
    expect(h.consumeOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it('takes no step until typing has paused', () => {
    const h = fixture({ historyShort: true, followingTail: true })
    h.navigation.requestHistoryCheck()
    h.navigation.readerTyped()
    vi.advanceTimersByTime(200)
    h.navigation.readerTyped()
    vi.advanceTimersByTime(299)
    expect(h.loadOlder).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30)
    expect(h.loadOlder).toHaveBeenCalledOnce()
    h.navigation.dispose()
  })

  it('leaves no pending step behind when the view closes', () => {
    const h = fixture({ historyShort: true, followingTail: true })
    h.navigation.requestHistoryCheck()
    h.navigation.dispose()
    vi.advanceTimersByTime(1000)
    expect(h.loadOlder).not.toHaveBeenCalled()
  })
})
