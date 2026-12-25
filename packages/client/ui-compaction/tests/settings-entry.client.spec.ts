/** The package entries: an inert Host half, and a browser half that mounts progress, settings, and the idle surfaces together. */

import { expect, it, vi } from 'vitest'

const progress = vi.hoisted(() => vi.fn())
const settings = vi.hoisted(() => vi.fn())
const idle = vi.hoisted(() => vi.fn())
vi.mock('../src/client/progress/index.ts', () => ({ applyProgress: progress }))
vi.mock('../src/client/settings/index.ts', () => ({ applySettings: settings }))
vi.mock('../src/client/settings/idle/index.ts', () => ({ applyIdle: idle }))

const { apply, inject } = await import('../src/client/index.ts')
const { apply: hostApply } = await import('../src/index.ts')

it('keeps the Host Loader entry inert', () => {
  expect(hostApply).not.toThrow()
})

it('mounts every module on the services it declares', () => {
  const ctx = {} as Parameters<typeof apply>[0]
  apply(ctx)
  expect(progress).toHaveBeenCalledExactlyOnceWith(ctx)
  expect(settings).toHaveBeenCalledExactlyOnceWith(ctx)
  expect(idle).toHaveBeenCalledExactlyOnceWith(ctx)
  expect(inject).toEqual(['slots', 'sessions', 'locale', 'remote', 'remote:compactionControl', 'configForms'])
})
