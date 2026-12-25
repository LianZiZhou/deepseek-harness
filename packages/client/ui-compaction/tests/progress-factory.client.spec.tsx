// @vitest-environment jsdom
/** The settings page draws its previews with the progress view that this plugin registers, for as long as the plugin is mounted. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { COMPACTION_DISPLAYS } from '../src/client/contract/progress.ts'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/progress/locales.ts'
import { GROUPS, memoryForm } from './settings-harness.client.ts'

usePinnedBrowserLanguages('en-US')

const plugin = { inject: [...inject], apply }
const runtimes: SlotTestRuntime[] = []
/** Reports whether the preview at an index of the page is on screen. */
const report: ((shown: boolean) => void)[] = []

beforeEach(() => {
  report.length = 0
  vi.stubGlobal('IntersectionObserver', class {
    constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
      report.push((shown) => { act(() => { notify([{ isIntersecting: shown }]) }) })
    }
    observe(): void {}
    disconnect(): void {}
  })
})

afterEach(async () => {
  vi.useRealTimers()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
  vi.unstubAllGlobals()
})

/** The whole plugin over the real Slot renderer, with the settings section as the only surface. */
async function bench() {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('layout', { selectPanel: vi.fn() } as never)
  const form = memoryForm()
  runtime.ctx.provide('configForms', {
    get: () => form.scope, whileServed: (_namespaces: unknown, register: () => () => void) => register(),
  } as never)
  const answer = (value: object) => () => Promise.resolve({ ok: true, value })
  runtime.remote.provideNamespaces({
    models: { catalog: answer({ groups: GROUPS }) },
    compactionControl: { describeProvider: (provider: string) => answer({ provider, models: [] })() },
    compactionInsights: { read: answer({ computedAt: 1, historyDays: 30, minRequests: 50, sessions: 0, unreadSessions: 0, models: [] }) },
  })
  await runtime.root.declare({ 'settings.section': { kind: 'list', scope: 'root' } } as const,
    ({ renderSlot }) => renderSlot('settings.section', { close: () => {} }))
  const mounted = await runtime.mount(plugin)
  const view = runtime.renderRoot()
  const previews = () => [...view.container.querySelectorAll<HTMLElement>('[data-compaction-display]')]
  const shown = async () => { await vi.waitFor(() => { expect(previews()).toHaveLength(2 * COMPACTION_DISPLAYS.length + 1) }) }
  await shown()
  return { runtime, locale, mounted, previews, shown }
}

it('draws every display in the language of the page, and in the next one after a change', async () => {
  const { locale, previews } = await bench()
  const expectCopy = (copy: typeof en): void => {
    for (const display of COMPACTION_DISPLAYS) expect(screen.getByRole('radio', { name: copy[`display.${display}`] })).toBeTruthy()
    // Previews that may move start at the first stage; the ones that hold the height stand still at a later stage.
    const stages = previews().map(preview => within(preview).getByRole('status', { hidden: true }).textContent)
    expect(new Set(stages)).toEqual(new Set([copy['stage.preparing'], copy['stage.writing']]))
  }
  expectCopy(en)
  for (const preview of previews()) expect(within(preview).queryByRole('button', { hidden: true })).toBeNull()
  act(() => { locale.setLocale('zh') })
  expectCopy(zh)
})

it('moves a preview on screen without replacing its elements', async () => {
  const { previews } = await bench()
  vi.useFakeTimers()
  const chosen = previews()[0]!
  report[0]!(true)
  act(() => { vi.advanceTimersByTime(5_000) })
  expect(chosen.dataset['stage']).toBe('writing')
  act(() => { vi.advanceTimersByTime(8_000) })
  expect(chosen.dataset['stage']).toBe('done')
  expect(previews()[0]).toBe(chosen)
})

it('leaves with the plugin, stops its clock, and returns with the next mount', async () => {
  const { runtime, mounted, previews, shown } = await bench()
  vi.useFakeTimers()
  report[0]!(true)
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  await mounted.dispose()
  expect(previews()).toEqual([])
  expect(screen.queryByRole('radiogroup')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()

  await runtime.mount(plugin)
  await shown()
})
