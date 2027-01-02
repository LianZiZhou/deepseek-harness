/** Applying chat edits replaces the open transcript in place, without a reload. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { fixtureUserPrompts, launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage, pinBrowserClock, pinHostClock, WEB_FIXTURE_TIME } from './support.ts'

// Borrowed read-only: any settled user and assistant pair serves.
const SEED = fileURLToPath(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url))

it('removes a deleted message from the open chat once the edits are applied', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const raw = await readFile(SEED, 'utf8')
  const prompt = fixtureUserPrompts(raw)[0]
  if (prompt === undefined) throw new Error('the borrowed recording has no prompt')
  await seedSession(scaffold, raw, 'chat-edit-apply-web-e2e', undefined, { createdAt: WEB_FIXTURE_TIME - 90_000 })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const hostClock = pinHostClock()
  onTestFinished(() => { hostClock.mockRestore() })
  await pinBrowserClock(page)
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('treeitem').first().click()
  await page.getByRole('treeitem').nth(1).click()
  const message = page.locator('[data-chat-flow-kind="user"]').filter({ hasText: prompt })
  const reply = page.getByText('DONE', { exact: true })
  await message.waitFor()
  await reply.waitFor()

  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Edit conversation' }).click()
  await message.hover()
  await message.getByRole('button', { name: /^Delete/u }).first().click()
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  const confirm = page.getByRole('dialog')
  await confirm.getByRole('checkbox').click()
  await confirm.getByRole('button', { name: 'Apply', exact: true }).click()

  await message.waitFor({ state: 'detached' })
  await reply.waitFor()
  expect(tripwire.pageErrors).toEqual([])
})
