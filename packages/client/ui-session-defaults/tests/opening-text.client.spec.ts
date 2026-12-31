// @vitest-environment jsdom
/** 开场文字何时放进输入框、何时跟着变，以及用户碰过之后不再回来。 */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DraftInitializationOptions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionStart } from '@deepseek-ai/dsh-session-defaults/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { followOpeningText } from '../src/client/opening-text.ts'

const S = brandString<SessionId>('s1')
const OTHER = brandString<SessionId>('s2')
const KEY = `dsh.session-defaults.opening-text.${S}`

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

/** 会话列表、投影和输入框的替身；`reload` 之后只剩浏览器保存的内容。 */
function bench(start?: SessionStart | null  ) {
  const list = createSnapshotStore<{ byId: Record<string, { id: SessionId; blank: boolean }> }>({ byId: {} })
  const projection = createSnapshotStore<{ value: SessionStart | null | undefined }>({ value: start })
  const drafts = new Map<unknown, string>()
  let blocked = false
  const bindings = new Map<SessionId, object>()
  const bind = (id: SessionId): void => {
    bindings.set(id, { sessionId: id, ctx: id, session: { projections: { faceOf: () => ({
      getSnapshot: () => projection.getSnapshot().value, subscribe: (listener: () => void) => projection.subscribe(listener),
    }) } } })
  }
  const initialize = vi.fn((binding: { sessionId: SessionId }, { prompt = '', whenDraftExists }: DraftInitializationOptions) => {
    if (blocked) return 'blocked'
    if (whenDraftExists === 'keep' && (drafts.get(binding.sessionId) ?? '') !== '') return 'preserved'
    drafts.set(binding.sessionId, prompt)
    return 'applied'
  })
  let placed: ((id: SessionId) => string | undefined) | undefined
  const ctx = {
    sessions: { list, binding: (id: SessionId) => bindings.get(id) },
    conversation: { input: {
      for: (session: unknown) => ({ state: { getSnapshot: () => ({ draft: drafts.get(session) ?? '' }) } }),
      requestDraftInitialization: initialize,
      registerPlacedText: (read: (id: SessionId) => string | undefined) => {
        placed = read
        return () => { placed = undefined }
      },
    } },
  } as never as Context
  const show = (blank = true, id = S): void => { list.set({ byId: { ...list.getSnapshot().byId, [id]: { id, blank } } }) }
  bind(S)
  let stop = followOpeningText(ctx)
  return {
    initialize, bind, show, list,
    text: () => drafts.get(S) ?? '',
    type: (text: string) => { drafts.set(S, text) },
    resolve: (value: SessionStart | null | undefined) => { projection.set({ value }) },
    block: (value: boolean) => { blocked = value },
    placed: () => placed?.(S),
    stop: () => { stop() },
    reload: () => { stop(); stop = followOpeningText(ctx) },
  }
}

describe('followOpeningText', () => {
  it('puts the text into a blank Session once its presets are known', () => {
    const page = bench()
    page.show()
    expect(page.text()).toBe('')
    page.resolve({ startText: 'Hello' })
    expect(page.text()).toBe('Hello')
    expect(page.placed()).toBe('Hello')
    page.show()
    page.resolve({ startText: 'Hello' })
    expect(page.initialize).toHaveBeenCalledOnce()
  })

  it('leaves a draft the user already wrote', () => {
    const page = bench({ startText: 'Hello' })
    page.type('mine')
    page.show()
    expect(page.text()).toBe('mine')
    expect(page.placed()).toBeUndefined()
  })

  it('replaces untouched text when the presets change, and removes it when none is left', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.resolve({ startText: 'Model text' })
    expect(page.text()).toBe('Model text')
    page.resolve({})
    expect(page.text()).toBe('')
    page.resolve({ startText: 'Hello' })
    expect(page.text()).toBe('Hello')
  })

  it('never brings back text the user deleted, also after a reload', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.type('')
    page.reload()
    expect(page.text()).toBe('')
    page.resolve({ startText: 'Other' })
    expect(page.text()).toBe('Other')
    page.resolve({ startText: 'Hello' })
    expect(page.text()).toBe('')
    page.reload()
    expect(page.text()).toBe('')
  })

  it('leaves edited text alone when the presets change', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.type('Hello there')
    page.resolve({ startText: 'Other' })
    expect(page.text()).toBe('Hello there')
    expect(page.placed()).toBeUndefined()
  })

  it('tries again after a composer that could not take the text', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.block(true)
    page.resolve({ startText: 'Other' })
    expect(page.text()).toBe('Hello')
    page.block(false)
    page.resolve({ startText: 'Third' })
    expect(page.text()).toBe('Third')
  })

  it('forgets a Session once it starts', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    expect(localStorage.getItem(KEY)).not.toBeNull()
    page.show(false)
    expect(localStorage.getItem(KEY)).toBeNull()
    page.resolve({ startText: 'Other' })
    expect(page.text()).toBe('Hello')
  })

  it('forgets a Session whose presets no longer apply', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.resolve(null)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('follows a replaced Session connection, waits for one that is missing, and keeps the memory of a removed one', () => {
    const page = bench({ startText: 'Hello' })
    page.show(true, OTHER)
    expect(page.initialize).not.toHaveBeenCalled()
    page.show()
    page.bind(S)
    page.show()
    page.resolve({ startText: 'Other' })
    expect(page.initialize).toHaveBeenCalledTimes(2)
    page.list.set({ byId: {} })
    expect(localStorage.getItem(KEY)).not.toBeNull()
    page.resolve({ startText: 'Third' })
    expect(page.text()).toBe('Other')
  })

  it('stops with the plugin and leaves the text as the draft', () => {
    const page = bench({ startText: 'Hello' })
    page.show()
    page.stop()
    page.resolve({ startText: 'Other' })
    expect(page.text()).toBe('Hello')
    expect(page.placed()).toBeUndefined()
  })

  it.each(['{', 'null', '{"last":"x"}'])('ignores a damaged record %s', (raw) => {
    localStorage.setItem(KEY, raw)
    const page = bench({ startText: 'Hello' })
    page.show()
    expect(page.text()).toBe('Hello')
  })

  it('still fills the composer when the browser refuses storage', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('denied') })
    }
    const page = bench({ startText: 'Hello' })
    page.show()
    expect(page.text()).toBe('Hello')
    page.show(false)
  })
})
