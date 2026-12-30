/** Host schema of the stored panel arrangement. */
import { describe, expect, it } from 'vitest'
import { Config } from '../src/index.ts'

describe('ui-sidebar Config', () => {
  it('shows every entry in registration order by default and keeps stored choices', () => {
    const defaults = Config({})
    expect(defaults.panelOrder?.get()).toEqual([])
    expect(defaults.hiddenPanels?.get()).toEqual([])
    expect(defaults.showMore?.get()).toBe(true)
    const stored = Config({ panelOrder: ['b', 'a'], hiddenPanels: ['a'], showMore: false })
    expect(stored.panelOrder?.get()).toEqual(['b', 'a'])
    expect(stored.hiddenPanels?.get()).toEqual(['a'])
    expect(stored.showMore?.get()).toBe(false)
  })

  it('rejects ids that are not strings', () => {
    // @ts-expect-error -- a hand-edited patch may hold other values.
    expect(() => Config({ panelOrder: [1] })).toThrow()
  })
})
