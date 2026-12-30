/** The assembled Web app imports several exported Session ZIP files into the workspace that the user chooses. */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage, openSettings, saveFailureShot } from './support.ts'

const FIXTURE = fileURLToPath(new URL('../../../snapshots/web/autolink-cjk-punctuation/session.v4.jsonl', import.meta.url))
const LONG_NAME = `${'a-very-long-session-export-file-name-'.repeat(4)}.zip`

it('imports exported ZIP files into the chosen workspace and reports a refused file', async () => {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const targetPath = join(scaffold.workspaceCwd, 'import-target')
  await mkdir(targetPath)
  const target = await scaffold.ctx.workspaceRegistry.create(targetPath)
  const fixture = await readFile(FIXTURE, 'utf8')
  const files: { name: string; mimeType: string; buffer: Buffer }[] = []
  for (const [id, name] of [['export-one', 'one.zip'], ['export-two', LONG_NAME]] as const) {
    await seedSession(scaffold, fixture, id)
    const response = await scaffold.hostFetch(`/api/session.export?sessionId=${id}`)
    expect(response.status).toBe(200)
    files.push({ name, mimeType: 'application/zip', buffer: Buffer.from(await response.arrayBuffer()) })
  }
  files.push({ name: 'damaged.zip', mimeType: 'application/zip', buffer: Buffer.from('not a ZIP') })

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-session-log-import'))
  const screenshots = process.env.DSH_SESSION_IMPORT_SCREENSHOTS
  const shot = async (name: string): Promise<void> => {
    if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`) })
  }
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await openSettings(page, 'en')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await shot('row')
  await settings.getByText('Import sessions', { exact: true }).locator('xpath=ancestor::*[.//button][1]').getByRole('button').click()

  const dialog = page.getByRole('dialog', { name: 'Import sessions', exact: true })
  const submit = dialog.getByRole('button', { name: 'Import', exact: true })
  expect(await submit.isDisabled()).toBe(true)
  await dialog.locator('input[type="file"]').setInputFiles(files)
  await dialog.locator('button[aria-haspopup="menu"]').click()
  await shot('picker')
  await page.getByText('import-target', { exact: true }).last().click()
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), 'a long file name stays inside the dialog').toBe(true)
  await shot('ready')
  if (screenshots) {
    await page.setViewportSize({ width: 390, height: 800 })
    await shot('ready-narrow')
    await page.setViewportSize({ width: 1200, height: 900 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await shot('ready-dark')
  }
  const existing = new Set(target.sessionIds)
  await submit.click()
  await dialog.getByText('Imported 2 of 3 files into “import-target”.', { exact: true }).waitFor({ timeout: 20_000 })
  await dialog.getByText('damaged.zip').waitFor()
  await shot('summary')

  // The home composer keeps its own blank Session in the only workspace.
  const imported = target.sessionIds.filter(id => !existing.has(id))
  expect(imported).toHaveLength(2)
  expect(imported).not.toContain('export-one')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await shot('list')
  const conversation = page.getByRole('treeitem').filter({ has: page.getByText('Meeting demo', { exact: true }) }).first()
  await conversation.click()
  await page.getByText('How should I prepare the meeting demo?', { exact: true }).first().waitFor({ timeout: 20_000 })
  await shot('opened')
  expect(tripwire.pageErrors).toEqual([])
}, 120_000)
