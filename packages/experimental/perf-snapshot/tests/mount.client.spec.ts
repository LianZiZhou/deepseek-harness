/** The Remote, the tab type, and the tab body appear together and are withdrawn together. */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inject, mountPerformancePage } from '../src/client/mount.ts'
import { PerformanceTab } from '../src/client/PerformanceTab.tsx'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-perf-snapshot', descriptors: [] }

beforeEach(() => { vi.stubGlobal('window', { clearInterval: () => {}, PerformanceObserver: { supportedEntryTypes: [] } }) })
afterEach(() => { vi.unstubAllGlobals() })

it('registers one tab kind with its body and withdraws both before the Remote', async () => {
  const ctx = new Context()
  const order: string[] = []
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return async () => { order.push('remote') }
    }
  }
  new Remote()
  ctx.provide('remote:perfSnapshot', { report: vi.fn() })
  ctx.provide('locale', new LocaleRuntime(ctx))
  const register = vi.fn((_kind: { readonly id: string; readonly kind: string }) => () => { order.push('tab') })
  ctx.provide('sidebarRightTabs', { register } as never)
  await ctx.use(SlotRegistry)
  ctx.slots.register({ name: 'root', children: { 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'root' } } } as never, () => null)
  const plugin = ctx.use({ inject: [...inject], apply: (scope: Context) => mountPerformancePage(scope, REMOTE) })
  await plugin
  expect(register.mock.calls[0]?.[0]).toMatchObject({ id: '@deepseek-ai/dsh-perf-snapshot', kind: 'performance' })
  expect(ctx.slots.entries('sidebar.right.pane.tab')).toMatchObject([{ component: PerformanceTab, options: { key: '@deepseek-ai/dsh-perf-snapshot' } }])
  await plugin.dispose()
  expect(ctx.slots.entries('sidebar.right.pane.tab')).toEqual([])
  expect(order).toEqual(['tab', 'remote'])
  await ctx.fiber.dispose()
})
