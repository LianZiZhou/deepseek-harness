/** 在隔离的 Web 配置中验证资源库和套件，不发送对话请求。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

async function openNorthLibrary(extraSkills: readonly string[] = []) {
  const scaffold = await launchWebScaffold({
    profile: { packages: [] },
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  onTestFinished(() => { expect(tripwire).toEqual({ warnings: [], pageErrors: [] }) })
  const origin = new URL(scaffold.baseUrl).origin
  await page.route(url => url.origin !== origin, route => route.abort())

  for (const project of ['North', 'South']) {
    const root = join(scaffold.workspaceCwd, project)
    const dir = join(root, project === 'North' ? '.agents' : '.dsh', 'skills', 'review')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), `---\nname: review\ndescription: ${project} review\n---\nReview the draft.\n`)
    await scaffold.ctx.workspaceRegistry.create(root, project)
  }
  const north = join(scaffold.workspaceCwd, 'North', '.dsh')
  await mkdir(north, { recursive: true })
  for (const name of extraSkills) {
    const dir = join(north, 'skills', name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: North checks for ${name}\n---\nCheck the draft.\n`)
  }
  await writeFile(join(north, 'mcp.json'), JSON.stringify({
    version: 1,
    servers: {
      reports: { transport: 'stdio', command: 'node', args: ['--version'] },
      'reports-archive': { transport: 'stdio', command: 'node', args: ['--version'] },
    },
  }))
  await writeFile(join(north, 'capabilities.json'), JSON.stringify({
    version: 1, skills: { review: 'on' },
  }))
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Library', exact: true })
  await chooseProject(page, panel, 'All projects', 'North')
  await panel.locator('[data-capability-item=review]').getByText('North review').waitFor()
  return { page, panel }
}

async function chooseProject(page: Page, panel: Locator, current: string, next: string): Promise<void> {
  await panel.getByRole('button', { name: `Project: ${current}`, exact: true }).click()
  await page.getByRole('menuitem', { name: next, exact: true }).click()
  await panel.getByRole('button', { name: `Project: ${next}`, exact: true }).waitFor()
}

/** Open a page of the Library's rail. */
async function openPage(panel: Locator, name: string): Promise<void> {
  await panel.getByRole('navigation').getByRole('button', { name: new RegExp(`^${name}`) }).click()
  await panel.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }).waitFor()
}

/** Choose how one list of the open kit changes the project's. */
async function setMode(panel: Locator, list: string, mode: string): Promise<void> {
  await panel.getByRole('radiogroup', { name: `How ${list} change` }).getByRole('radio', { name: mode, exact: true }).click()
}

/** Open the picker of the last list that names its own items. */
async function openPicker(page: Page, panel: Locator, list: string): Promise<Locator> {
  await panel.getByRole('button', { name: 'Choose', exact: true }).last().click()
  return page.getByRole('dialog', { name: list, exact: true })
}

/** One part of the result a task gets from the open kit. */
function resultOf(panel: Locator, part: string): Locator {
  return panel.getByRole('region', { name: 'Result', exact: true }).locator('dl > div')
    .filter({ has: panel.page().locator('dt', { hasText: new RegExp(`^${part}$`) }) }).locator('dd')
}

it('shows each project its own Skill of a shared name and its own switch', async () => {
  const { page, panel } = await openNorthLibrary()
  const skill = panel.locator('[data-capability-item=review]')
  const toggle = skill.getByRole('switch', { name: 'Turn review on or off' })
  await toggle.click()
  await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false')
  await chooseProject(page, panel, 'North', 'South')
  await skill.getByText('South review').waitFor()
  expect(await toggle.getAttribute('aria-checked')).toBe('true')
  await chooseProject(page, panel, 'South', 'North')
  await skill.getByText('North review').waitFor()
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
})

it('creates a kit from the project\'s Skills and MCP servers and keeps it after a reload', async () => {
  const { page, panel } = await openNorthLibrary([
    'audit-code', 'audit-docs', 'code-examples-with-a-very-long-name-that-wraps-on-narrow-displays',
  ])
  await openPage(panel, 'Scenario kits')
  await panel.getByRole('button', { name: 'New', exact: true }).click()
  const create = panel.getByRole('button', { name: 'Create', exact: true })
  expect(await create.isDisabled()).toBe(true)
  await panel.getByText('Give the kit an ID', { exact: true }).waitFor()
  await panel.getByRole('textbox', { name: 'ID', exact: true }).fill('audit')
  await panel.getByRole('textbox', { name: 'Name', exact: true }).fill('Audit')

  await setMode(panel, 'Skills', 'Only these')
  let picker = await openPicker(page, panel, 'Skills')
  const query = picker.getByRole('searchbox')
  await query.fill('review')
  await picker.getByRole('checkbox', { name: 'review', exact: true }).check()
  await query.fill('north audit')
  expect(await picker.locator('[data-capability-item]').count()).toBe(2)
  await picker.getByRole('button', { name: 'Select all', exact: true }).click()
  await picker.getByText('3 selected').waitFor()
  await query.fill('audit-docs')
  await picker.getByRole('button', { name: 'Deselect results' }).click()
  await picker.getByText('2 selected').waitFor()
  await picker.getByRole('button', { name: 'Done' }).last().click()
  await setMode(panel, 'MCP servers', 'Add')
  picker = await openPicker(page, panel, 'MCP servers')
  await picker.getByRole('searchbox').fill('reports')
  await picker.getByRole('button', { name: 'Select all', exact: true }).click()
  await picker.getByText('2 selected').waitFor()
  await picker.getByRole('button', { name: 'Done' }).last().click()

  await expect.poll(() => resultOf(panel, 'Skills').innerText()).toMatch(/^Only these\s+review\s+audit-code$/)
  await expect.poll(() => resultOf(panel, 'MCP servers').innerText()).toMatch(/^Add\s+reports\s+reports-archive$/)
  await create.click()
  await page.getByText('Created Audit', { exact: true }).waitFor()

  await page.reload()
  await page.getByRole('button', { name: 'Library', exact: true }).click()
  await openPage(panel, 'Scenario kits')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await panel.getByRole('button', { name: 'Audit', exact: true }).click()
  await panel.getByRole('list', { name: 'Skills' }).waitFor()
  expect(await panel.getByRole('list', { name: 'Skills' }).getByRole('listitem').allInnerTexts()).toEqual(['review', 'audit-code'])
  expect(await panel.getByRole('list', { name: 'MCP servers' }).getByRole('listitem').allInnerTexts()).toEqual(['reports', 'reports-archive'])
  picker = await openPicker(page, panel, 'MCP servers')
  await picker.getByRole('button', { name: 'Done' }).last().click()
  expect(await panel.evaluate(root => [...root.querySelectorAll('section, ul, li, label')]
    .filter(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX !== 'hidden')
    .map(node => `${node.className} ${String(node.scrollWidth)} > ${String(node.clientWidth)}`))).toEqual([])
  await panel.getByRole('radio', { name: 'Result', exact: true }).click()
  await resultOf(panel, 'Skills').getByText('audit-code', { exact: true }).waitFor()
})

it('filters the picker without losing choices and asks before it drops a draft', async () => {
  const { page, panel } = await openNorthLibrary(['audit-code', 'audit-docs'])
  await openPage(panel, 'Scenario kits')
  await panel.getByRole('button', { name: 'New', exact: true }).click()
  await panel.getByRole('textbox', { name: 'ID', exact: true }).fill('checks')
  await panel.getByRole('textbox', { name: 'Name', exact: true }).fill('Checks')
  await setMode(panel, 'Skills', 'Only these')
  const picker = await openPicker(page, panel, 'Skills')
  const items = picker.locator('[data-capability-item]')
  await picker.getByRole('tab', { name: 'Found locally' }).click()
  await picker.getByRole('checkbox', { name: 'review', exact: true }).check()
  await picker.getByRole('tab', { name: 'All', exact: true }).click()
  await picker.getByRole('button', { name: /^Source:/ }).click()
  await page.getByRole('menuitem', { name: /North.*[.]dsh/ }).click()
  expect(await items.count()).toBe(2)
  const series = picker.getByRole('checkbox', { name: /^Select / })
  await series.check()
  await picker.getByText('3 selected').waitFor()
  await series.uncheck()
  await picker.getByText('1 selected').waitFor()
  await picker.getByRole('button', { name: /^Source:/ }).click()
  await page.getByRole('menuitem', { name: 'All', exact: true }).click()
  await picker.getByRole('searchbox').fill('north audit')
  await picker.getByRole('button', { name: 'Select all', exact: true }).click()
  await picker.getByRole('button', { name: 'Collapse all' }).click()
  expect(await items.count()).toBe(0)
  await picker.getByRole('button', { name: 'Expand all' }).click()
  await picker.getByRole('checkbox', { name: 'audit-docs' }).uncheck()
  await picker.getByRole('button', { name: 'Invert' }).click()
  await picker.getByRole('searchbox').fill('')
  await picker.getByRole('checkbox', { name: 'Selected only' }).check()
  expect(await items.count()).toBe(2)
  expect(await picker.getByRole('checkbox', { name: 'audit-docs' }).isChecked()).toBe(true)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  expect(await panel.getByRole('list', { name: 'Skills' }).getByRole('listitem').allInnerTexts()).toEqual(['review', 'audit-docs'])

  const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?' })
  await panel.getByRole('button', { name: 'Scenario kits', exact: true }).last().click()
  await leave.getByRole('button', { name: 'Keep editing' }).last().click()
  expect(await panel.getByRole('textbox', { name: 'Name', exact: true }).inputValue()).toBe('Checks')
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await leave.getByRole('button', { name: 'Discard', exact: true }).click()
  await panel.getByRole('button', { name: 'New', exact: true }).waitFor()
  expect(await panel.getByRole('button', { name: 'Checks', exact: true }).count()).toBe(0)
})

it('expands a shared dependency once and follows the inclusion order', async () => {
  const { page, panel } = await openNorthLibrary()
  await panel.locator('[data-capability-item=review]').getByRole('switch').click()
  await openPage(panel, 'Scenario kits')
  await panel.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Import', exact: true }).click()
  const importer = page.getByRole('dialog', { name: 'Import kits' })
  await importer.getByRole('textbox').fill([
    'kits:',
    '  base: { name: Base }',
    '  front: { name: Front, includes: [base], skills: { mode: add, items: [review] } }',
    '  back: { name: Back, includes: [base], skills: { mode: only, items: [review] } }',
    '  full: { name: Full, includes: [front], mcp: { mode: add, items: [reports] } }',
  ].join('\n'))
  await importer.getByRole('button', { name: 'Import', exact: true }).click()
  await importer.getByText('Imported 4', { exact: true }).waitFor()
  await importer.getByRole('button', { name: 'Close', exact: true }).last().click()

  await panel.getByRole('button', { name: 'Base', exact: true }).click()
  await panel.getByRole('button', { name: 'Add kit' }).click()
  expect(await page.getByRole('menuitem', { name: /^(Base|Front|Back|Full)$/ }).count()).toBe(0)
  await page.keyboard.press('Escape')
  await panel.getByRole('button', { name: 'Scenario kits', exact: true }).last().click()

  await panel.getByRole('button', { name: 'Full', exact: true }).click()
  await panel.getByRole('button', { name: 'Add kit' }).click()
  await page.getByRole('menuitem', { name: 'Back', exact: true }).click()
  const result = panel.getByRole('region', { name: 'Result', exact: true })
  await result.getByRole('alert').filter({ hasText: 'choose skills.mode explicitly (front: add, back: only)' }).waitFor()
  await setMode(panel, 'Skills', 'Only these')
  const order = resultOf(panel, 'Application order').getByRole('listitem')
  await expect.poll(() => order.allInnerTexts()).toEqual(['Base', 'Front', 'Back', 'Full'])
  await result.getByText('Included kits Base counts once, from Front, Back', { exact: true }).waitFor()
  await result.getByText('Skills review counts once, from Front, Back', { exact: true }).waitFor()
  const warning = await result.getByRole('status').innerText()
  expect(warning).toContain('Off in the library before applying: Skill review')
  expect(warning).toContain('Project MCP servers awaiting trust: reports')

  await panel.getByRole('button', { name: 'Reorder Back' }).press('ArrowUp')
  await expect.poll(() => order.allInnerTexts()).toEqual(['Base', 'Back', 'Front', 'Full'])
  await panel.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Saved Full', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Scenario kits', exact: true }).last().click()
  await panel.getByText('Includes Back, Front', { exact: true }).waitFor()
})
