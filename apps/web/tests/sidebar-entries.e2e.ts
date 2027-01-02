/** Sidebar entry order and visibility are edited in General settings and survive a reload. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold, type WebConsoleTripwire } from './scaffold.ts'
import { newEnglishPage, openSettings, saveFailureShot } from './support.ts'

describe('sidebar entry customization', () => {
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  let page: Page
  let tripwire: WebConsoleTripwire

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  })

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  // The open Settings dialog covers the sidebar, so the queries include hidden elements.
  const nav = () => page.getByRole('navigation', { name: 'Global panels', includeHidden: true })
  /** Entry names in sidebar order, without the unpin actions. */
  const shown = async (): Promise<(string | null)[]> =>
    (await nav().getByRole('button', { includeHidden: true }).evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))))
      .filter(name => !name?.startsWith('Unpin '))
  const openGroup = async () => {
    await openSettings(page, 'en')
    const list = page.getByRole('list', { name: 'Sidebar entries' })
    await list.waitFor()
    await list.scrollIntoViewIfNeeded()
    return list
  }

  it('reorders, hides, and restores entries', async () => {
    onTestFailed(() => saveFailureShot(page, 'sidebar-entries'))
    await nav().getByRole('button', { name: 'More', exact: true }).waitFor()
    const initial = await shown()
    expect(initial[0]).toBe('Plugins')
    expect(initial.at(-1)).toBe('More')
    const last = initial.at(-2) as string

    let list = await openGroup()
    // Drop above the first row's middle, so the last entry lands first.
    await list.getByRole('listitem').filter({ hasText: last }).dragTo(
      list.getByRole('listitem').filter({ hasText: 'Plugins' }).first(), { targetPosition: { x: 80, y: 6 } })
    const moved = [last, ...initial.filter(name => name !== last)]
    await expect.poll(shown).toEqual(moved)

    const grip = list.getByRole('button', { name: /^Reorder Plugins, 2 of / })
    await grip.press('ArrowUp')
    await expect.poll(shown).toEqual(['Plugins', last, ...initial.slice(1).filter(name => name !== last)])
    expect(await list.getByRole('button', { name: /^Reorder Plugins, 1 of / }).evaluate(node => node === document.activeElement)).toBe(true)

    await list.getByRole('switch', { name: 'Show Plugins in the sidebar' }).click()
    await list.getByRole('switch', { name: 'Show More in the sidebar' }).click()
    const arranged = moved.filter(name => name !== 'Plugins' && name !== 'More')
    await expect.poll(shown).toEqual(arranged)
    // The page shows a change before the Host stores it, and a reload drops the writes still queued.
    await expect.poll(() => scaffold?.ctx.settings.describe().find(row => row.ns === 'ui-sidebar')?.value)
      .toMatchObject({ hiddenPanels: [expect.any(String)], showMore: false })

    await page.reload({ waitUntil: 'load' })
    await nav().getByRole('button', { name: last, exact: true }).waitFor()
    await expect.poll(shown).toEqual(arranged)

    list = await openGroup()
    await page.getByRole('button', { name: 'Reset to default', exact: true }).click()
    await expect.poll(shown).toEqual(initial)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
