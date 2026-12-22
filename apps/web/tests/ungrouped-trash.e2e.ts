// Trash stored, never-opened ungrouped Sessions in one batch; every connected
// sidebar drops their rows without a reload. This flow makes no model calls.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

// Another scenario's committed fixture, reused read-only: any cold Session row serves.
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))

it('removes batch-trashed ungrouped Sessions from every connected sidebar', async ({ onTestFinished }) => {
  const host = await launchWebScaffold({})
  onTestFinished(() => host.close())
  const seed = await readFile(SEED, 'utf8')
  const ids = [
    await seedSession(host, seed, 'session-ungrouped-trash-a'),
    await seedSession(host, seed, 'session-ungrouped-trash-b'),
  ]
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const pages = [await newEnglishPage(browser), await newEnglishPage(browser)] as const
  const tripwires = pages.map(page => watchConsole(page))
  for (const page of pages) {
    await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
    const header = page.getByText('Ungrouped', { exact: true })
    await header.waitFor()
    const group = page.getByRole('treeitem').filter({ has: header })
    if (await group.getAttribute('aria-expanded') === 'false') await group.click()
    for (const id of ids) await page.locator(`[data-row-key="session:${id}"]`).waitFor()
  }

  const [page] = pages
  await page.getByText('Ungrouped', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move all to trash', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Move to trash' })
  await dialog.getByRole('button', { name: 'Move to trash', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  expect(new Set((await host.ctx.workspaceRegistry.listTrashedSessions()).map(item => item.sessionId))).toEqual(new Set(ids))
  for (const connected of pages) {
    for (const id of ids) await connected.locator(`[data-row-key="session:${id}"]`).waitFor({ state: 'detached', timeout: 10_000 })
  }
  expect(tripwires).toEqual(pages.map(() => ({ warnings: [], pageErrors: [] })))
})
