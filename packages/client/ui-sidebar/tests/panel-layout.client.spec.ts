// @vitest-environment jsdom
/** Stored panel arrangement: merging, moving, and serialized edits. */
import { describe, expect, it, vi } from 'vitest'
import { syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { completeOrder, createPanelLayout, movePanel } from '../src/client/panel-layout.ts'
import { layoutForm } from './layout-form.client.ts'

describe('completeOrder', () => {
  it('keeps the default order without stored choices', () => {
    expect(completeOrder(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c'])
  })

  it('places a panel the stored order does not name after its default neighbor and keeps unregistered ids', () => {
    expect(completeOrder(['a', 'b', 'c'], ['c', 'removed', 'a'])).toEqual(['c', 'removed', 'a', 'b'])
    expect(completeOrder(['new', 'a', 'b'], ['b', 'a'])).toEqual(['new', 'b', 'a'])
  })

  it('drops repeated stored ids', () => {
    expect(completeOrder(['a', 'b'], ['b', 'b', 'a'])).toEqual(['b', 'a'])
  })
})

describe('movePanel', () => {
  it.each([
    ['a', 'c', 'after', ['b', 'c', 'a']],
    ['a', 'c', 'before', ['b', 'a', 'c']],
    ['c', 'a', 'before', ['c', 'a', 'b']],
    ['a', 'b', 'before', ['a', 'b', 'c']],
  ] as const)('moves %s %s %s', (id, target, side, expected) => {
    expect(movePanel(['a', 'b', 'c'], id, target, side)).toEqual(expected)
  })

  it('returns the same order for a missing or identical target', () => {
    const order = ['a', 'b']
    expect(movePanel(order, 'a', 'a', 'after')).toBe(order)
    expect(movePanel(order, 'a', 'x', 'after')).toBe(order)
    expect(movePanel(order, 'x', 'a', 'after')).toBe(order)
  })
})

describe('createPanelLayout', () => {
  it('shows the synced values until the settings form answers', () => {
    const form = layoutForm()
    const layout = createPanelLayout(syncedConfig({ panelOrder: ['b'], hiddenPanels: ['a'], showMore: false }), form.scope)
    const stop = layout.start()
    expect(layout.state.getSnapshot()).toEqual({
      panelOrder: ['b'], hiddenPanels: ['a'], showMore: false, editable: false, customized: false,
    })
    form.publish({
      status: 'ready', writable: true, user: { hiddenPanels: ['c'] },
      value: { panelOrder: [], hiddenPanels: ['c'], showMore: true },
    })
    expect(layout.state.getSnapshot()).toEqual({
      panelOrder: [], hiddenPanels: ['c'], showMore: true, editable: true, customized: true,
    })
    stop()
    expect(form.listenerCount()).toBe(0)
  })

  it('applies an edit at once and writes only the changed field', async () => {
    const form = layoutForm({})
    const layout = createPanelLayout(syncedConfig({}), form.scope)
    layout.start()
    const saved = layout.edit({ hiddenPanels: ['a'] })
    expect(layout.state.getSnapshot().hiddenPanels).toEqual(['a'])
    expect(await saved).toBe(true)
    expect(form.mutate.mock.calls).toEqual([[[{ op: 'set', path: ['hiddenPanels'], value: ['a'] }]]])
    expect(await layout.edit({ hiddenPanels: ['a'] })).toBe(true)
    expect(form.mutate).toHaveBeenCalledOnce()
  })

  it('writes the reversal of an edit that has not settled', async () => {
    const form = layoutForm({})
    const settle: ((saved: boolean) => void)[] = []
    form.mutate.mockImplementation(() => new Promise((resolve) => { settle.push(resolve) }))
    const layout = createPanelLayout(syncedConfig({}), form.scope)
    layout.start()
    const first = layout.edit({ showMore: false })
    const second = layout.edit({ showMore: true })
    expect(form.mutate.mock.calls.map(([ops]) => ops)).toEqual([
      [{ op: 'set', path: ['showMore'], value: false }],
      [{ op: 'set', path: ['showMore'], value: true }],
    ])
    settle[0]!(true)
    await first
    expect(layout.state.getSnapshot().showMore).toBe(true)
    settle[1]!(true)
    await second
    expect(layout.state.getSnapshot().showMore).toBe(true)
  })

  it('returns to the stored arrangement when the Host refuses or cannot be reached', async () => {
    const form = layoutForm({ hiddenPanels: ['a'] })
    const layout = createPanelLayout(syncedConfig({}), form.scope)
    layout.start()
    form.mutate.mockResolvedValueOnce(false)
    expect(await layout.edit({ hiddenPanels: [] })).toBe(false)
    expect(layout.state.getSnapshot().hiddenPanels).toEqual(['a'])
    form.mutate.mockRejectedValueOnce(new Error('offline'))
    await expect(layout.edit({ hiddenPanels: [] })).rejects.toThrow('offline')
    expect(layout.state.getSnapshot().hiddenPanels).toEqual(['a'])
  })

  it('keeps edits in the page while the Host stores none', async () => {
    const form = layoutForm()
    const layout = createPanelLayout(syncedConfig({}), form.scope)
    layout.start()
    expect(await layout.edit({ hiddenPanels: ['a'] })).toBe(true)
    expect(form.mutate).not.toHaveBeenCalled()
    expect(layout.state.getSnapshot()).toMatchObject({ hiddenPanels: ['a'], editable: false, customized: true })
    expect(await layout.reset()).toBe(true)
    expect(layout.state.getSnapshot()).toMatchObject({ hiddenPanels: [], customized: false })
  })

  it('clears every stored field on reset', async () => {
    const form = layoutForm({ panelOrder: ['b'], hiddenPanels: ['a'], showMore: false })
    const layout = createPanelLayout(syncedConfig({}), form.scope)
    layout.start()
    const listener = vi.fn()
    layout.state.subscribe(listener)
    expect(await layout.reset()).toBe(true)
    expect(form.mutate.mock.calls[0]![0].map(op => [op.op, op.path[0]]))
      .toEqual([['unset', 'panelOrder'], ['unset', 'hiddenPanels'], ['unset', 'showMore']])
    expect(layout.state.getSnapshot()).toEqual({
      panelOrder: [], hiddenPanels: [], showMore: true, editable: true, customized: false,
    })
    expect(listener).toHaveBeenCalledOnce()
  })
})
