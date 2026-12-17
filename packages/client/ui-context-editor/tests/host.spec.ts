/** Host half: the preferences schema and the settings presentation it requests. */
import { describe, expect, it, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'

describe('ui-context-editor Host', () => {
  it('accepts the preferences with defaults and rejects an unknown deletion policy', () => {
    expect(() => Config({})).not.toThrow()
    expect(() => Config({ toolResults: 'never' as never })).toThrow()
  })

  it('presents its settings without auto-applying them', () => {
    const configure = vi.fn(() => () => {})
    const fiber = {}
    const child = { effect: (register: () => unknown) => register(), settings: { configure } }
    apply({ fiber, inject: (_names: string[], callback: (scope: typeof child) => void) => { callback(child) } } as never)
    expect(configure).toHaveBeenCalledExactlyOnceWith({ auto: false }, fiber)
  })
})
