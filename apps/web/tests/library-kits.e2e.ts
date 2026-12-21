/** 在隔离的 Web 配置中验证资源库和套件，不发送对话请求。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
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
  const panel = page.getByRole('region', { name: 'Library' })
  await panel.getByRole('button', { name: 'Project: All projects' }).click()
  await page.getByRole('menuitem', { name: 'North' }).click()
  await panel.getByText('North review').waitFor()
  const skill = panel.locator('[data-capability-item=review]')
  await skill.getByRole('button', { name: 'More actions for review' }).click()
  await page.getByRole('menuitem', { name: 'Off in North' }).click()
  await skill.getByText('North: Unavailable').waitFor()
  return { page, panel, skill }
}

it('isolates same-name skills by project and keeps trust separate from the project switch', async () => {
  const { page, panel, skill } = await openNorthLibrary()
  expect(await skill.innerText()).toContain('Private: Off · Shared: On')
  await panel.getByRole('button', { name: 'Source: All' }).click()
  await page.getByRole('menuitem', { name: /North/ }).click()
  expect(await panel.locator('[data-capability-item]').count()).toBe(1)
  await panel.getByRole('tab', { name: 'In library' }).click()
  expect(await skill.count()).toBe(0)
  await panel.getByRole('tab', { name: 'Found locally' }).click()
  await panel.getByRole('button', { name: 'Select', exact: true }).click()
  await skill.getByRole('checkbox', { name: 'Select review' }).click()
  await panel.getByText('1 selected').waitFor()
  await panel.getByRole('button', { name: 'Project: North' }).click()
  await page.getByRole('menuitem', { name: 'South' }).click()
  await skill.getByText('South review').waitFor()
  expect(await skill.innerText()).toContain('South: Available')
  await panel.getByRole('button', { name: 'Select', exact: true }).click()
  expect(await skill.getByRole('checkbox', { name: 'Select review' }).isChecked()).toBe(false)
  await panel.getByRole('button', { name: 'Done' }).click()

  await skill.getByRole('button', { name: 'More actions for review' }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await panel.getByText('Trash 1').click()
  await panel.getByText(/South[\\/]\.dsh[\\/]skills[\\/]review$/).waitFor()
  expect(await skill.count()).toBe(0)
  await panel.getByRole('button', { name: 'Restore' }).click()
  await skill.getByText('South review').waitFor()
  await panel.getByRole('button', { name: 'Project: South' }).click()
  await page.getByRole('menuitem', { name: 'North' }).click()
  await skill.getByText('North: Unavailable').waitFor()

  await panel.getByRole('button', { name: /MCP servers/ }).click()
  const reports = panel.locator('[data-capability-item=reports]')
  await reports.getByRole('button', { name: 'More actions for reports' }).click()
  await page.getByRole('menuitem', { name: 'On in North' }).click()
  await reports.getByText('On in North', { exact: true }).waitFor()
  const state = await reports.innerText()
  expect(state).toContain('North: Unavailable')
  expect(state).toContain('Not trusted')
  expect(state).toContain('Disconnected')
})

it('searches the selected project and saves independent Skill and MCP selections', async () => {
  const { page, panel } = await openNorthLibrary([
    'audit-code', 'audit-docs', 'code-examples-with-a-very-long-name-that-wraps-on-narrow-displays',
  ])
  await panel.getByRole('button', { name: 'Scenario kits' }).click()
  await panel.getByRole('button', { name: 'New kit' }).click()
  const dialog = page.getByRole('dialog', { name: /^(New kit|Edit Audit)$/ })
  await dialog.getByRole('textbox', { name: 'ID', exact: true }).fill('audit')
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Audit')
  await dialog.getByRole('tablist', { name: 'Skills' }).getByRole('tab', { name: 'Only these' }).click()
  const skills = dialog.getByRole('group', { name: 'Skills', exact: true })
  const query = skills.getByRole('searchbox')
  await query.fill('review')
  await query.press('Enter')
  await skills.getByRole('checkbox', { name: 'review', exact: true }).check()
  await query.fill('north audit')
  expect(await skills.getByRole('checkbox').count()).toBe(2)
  await skills.getByRole('button', { name: 'Select all results' }).click()
  await skills.getByText('3 selected').waitFor()
  await query.fill('audit-docs')
  await skills.getByRole('button', { name: 'Deselect results' }).click()
  await query.fill('audit')
  expect(await skills.getByRole('checkbox', { name: 'audit-docs' }).isChecked()).toBe(false)
  expect(await skills.getByRole('checkbox', { name: 'audit-code' }).isChecked()).toBe(true)
  await dialog.getByRole('tablist', { name: 'MCP servers' }).getByRole('tab', { name: 'Add to the project' }).click()
  const servers = dialog.getByRole('group', { name: 'MCP servers', exact: true })
  await servers.getByRole('searchbox').fill('reports')
  await servers.getByRole('button', { name: 'Select all results' }).click()
  await servers.getByText('2 selected').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await query.fill('very-long')
  await skills.getByRole('checkbox', { name: /very-long/ }).waitFor()
  expect(await dialog.evaluate(root => [...root.querySelectorAll('label, [role=tab], [role=group]')]
    .every(el => el.scrollWidth <= el.clientWidth))).toBe(true)
  await dialog.getByRole('button', { name: 'Preview' }).click()
  const preview = dialog.getByRole('status')
  await preview.getByText('Only these: review, audit-code', { exact: true }).waitFor()
  await preview.getByText('Add to the project: reports, reports-archive', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await panel.getByRole('button', { name: 'Edit: Audit' }).click()
  expect(await skills.getByRole('checkbox', { name: 'review', exact: true }).isChecked()).toBe(true)
  expect(await skills.getByRole('checkbox', { name: 'audit-code' }).isChecked()).toBe(true)
  expect(await skills.getByRole('checkbox', { name: 'audit-docs' }).isChecked()).toBe(false)
  expect(await servers.getByRole('checkbox', { name: 'reports-archive' }).isChecked()).toBe(true)
})

it('keeps draft choices across a full page, grouped filters, preview and the dialog', async () => {
  const { page, panel } = await openNorthLibrary(['audit-code', 'audit-docs'])
  await panel.getByRole('button', { name: 'Collapse all' }).click()
  expect(await panel.locator('[data-capability-item]').count()).toBe(0)
  await panel.getByRole('button', { name: 'Expand all' }).click()
  await panel.locator('[data-capability-item=review]').waitFor()
  await panel.getByRole('button', { name: 'Scenario kits' }).click()
  await panel.getByRole('button', { name: 'New kit' }).click()
  const dialog = page.getByRole('dialog', { name: 'New kit' })
  await dialog.getByRole('textbox', { name: 'ID', exact: true }).fill('checks')
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Checks')
  await dialog.getByRole('button', { name: 'Full screen' }).click()
  const nav = dialog.getByRole('navigation')
  await nav.getByRole('button', { name: /Skills/ }).click()
  await dialog.getByRole('tab', { name: 'Only these' }).click()
  const skills = dialog.getByRole('group', { name: 'Skills', exact: true })
  await skills.getByRole('tab', { name: 'Found locally' }).click()
  await skills.getByRole('checkbox', { name: 'review', exact: true }).check()
  await skills.getByRole('tab', { name: 'All', exact: true }).click()
  const source = skills.getByRole('button', { name: /^Source:/ })
  await source.click()
  await page.getByRole('menuitem', { name: /North.*[.]dsh/ }).click()
  expect(await skills.locator('[data-capability-item]').count()).toBe(2)
  const series = skills.getByRole('checkbox', { name: 'Select skills', exact: true })
  await series.check()
  await skills.getByText('3 selected').waitFor()
  await series.uncheck()
  await skills.getByText('1 selected').waitFor()
  await source.click()
  await page.getByRole('menuitem', { name: 'All', exact: true }).click()
  await skills.getByRole('searchbox').fill('north audit')
  await skills.getByRole('button', { name: 'Select all', exact: true }).click()
  await skills.getByText('3 selected').waitFor()
  await skills.getByRole('button', { name: 'Collapse all' }).click()
  expect(await skills.getByRole('checkbox', { name: 'audit-docs' }).count()).toBe(0)
  await skills.getByRole('button', { name: 'Expand all' }).click()
  await skills.getByRole('checkbox', { name: 'audit-docs' }).uncheck()
  await skills.getByRole('button', { name: 'Invert' }).click()
  await skills.getByRole('searchbox').fill('')
  await skills.getByRole('checkbox', { name: 'Selected only' }).check()
  expect(await skills.locator('[data-capability-item]').count()).toBe(2)
  expect(await skills.getByRole('checkbox', { name: 'review', exact: true }).isChecked()).toBe(true)
  expect(await skills.getByRole('checkbox', { name: 'audit-docs' }).isChecked()).toBe(true)
  await skills.getByRole('checkbox', { name: 'Selected only' }).uncheck()
  await skills.getByRole('searchbox').fill('audit')
  await page.keyboard.press('Escape')
  expect(await skills.getByRole('searchbox').inputValue()).toBe('audit')
  expect(await dialog.getByRole('textbox', { name: 'Name', exact: true }).inputValue()).toBe('Checks')
  await dialog.getByRole('button', { name: 'Expand MCP servers' }).click()
  await dialog.getByRole('tab', { name: 'Add to the project' }).click()
  const servers = dialog.getByRole('group', { name: 'MCP servers', exact: true })
  await servers.getByRole('searchbox').fill('reports')
  await servers.getByRole('button', { name: 'Select all', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await servers.getByRole('checkbox', { name: 'reports-archive' }).scrollIntoViewIfNeeded()
  expect(await dialog.evaluate(node => node.clientWidth === window.innerWidth && node.scrollWidth <= node.clientWidth)).toBe(true)
  await nav.getByRole('button', { name: 'Preview' }).click()
  await dialog.getByText('Only these: review, audit-docs', { exact: true }).waitFor()
  await dialog.getByText('Add to the project: reports, reports-archive', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Back to dialog' }).click()
  expect(await servers.getByRole('searchbox').inputValue()).toBe('reports')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await panel.getByRole('button', { name: 'Edit: Checks' }).waitFor()
})

it('expands a shared dependency once and follows the inclusion order', async () => {
  const { page, panel } = await openNorthLibrary()
  await panel.getByRole('button', { name: 'Scenario kits' }).click()
  await panel.getByRole('button', { name: 'Import' }).click()
  const dialog = page.getByRole('dialog', { name: /^(Import kits|Edit )/ })
  await dialog.getByRole('textbox').fill([
    'kits:',
    '  base: { name: Base }',
    '  front: { name: Front, includes: [base], skills: { mode: add, items: [review] } }',
    '  back: { name: Back, includes: [base], skills: { mode: only, items: [review] } }',
    '  full: { name: Full, includes: [front], mcp: { mode: add, items: [reports] } }',
  ].join('\n'))
  await dialog.getByRole('button', { name: 'Import', exact: true }).click()
  expect(await dialog.getByRole('status').innerText()).toBe('Imported 4')
  await page.keyboard.press('Escape')

  await panel.getByRole('button', { name: 'Edit: Base' }).click()
  await dialog.getByRole('button', { name: 'Add a kit' }).click()
  const choices = page.getByRole('menu')
  await choices.waitFor()
  expect(await choices.getByRole('menuitem', { name: /^(Base|Front|Back|Full)$/ }).count()).toBe(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  await panel.getByRole('button', { name: 'Edit: Full' }).click()
  await dialog.getByRole('button', { name: 'Add a kit' }).click()
  await page.getByRole('menuitem', { name: 'Back' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  expect(await dialog.getByRole('alert').innerText()).toContain('choose skills.mode explicitly (front: add, back: only)')
  await dialog.getByRole('tablist', { name: 'Skills' }).getByRole('tab', { name: 'Only these' }).click()
  await dialog.getByRole('button', { name: 'Preview' }).click()
  const preview = dialog.getByRole('status')
  await preview.getByText('Application order: base → front → back → full').waitFor()
  const summary = await preview.innerText()
  expect(summary).not.toContain('Missing:')
  expect(summary).toContain('Included kits: base counted once · Sources: front, back')
  expect(summary).toContain('Skills: review counted once · Sources: front, back')
  expect(summary).toContain('Off in the library before applying: Skill review')
  expect(summary).toContain('Project MCP servers awaiting trust: reports')
  await preview.getByText('Only these: review', { exact: true }).waitFor()

  await page.setViewportSize({ width: 500, height: 800 })
  await dialog.getByRole('button', { name: 'Move up: Back' }).click()
  await dialog.getByRole('button', { name: 'Preview' }).click()
  await preview.getByText('Application order: base → back → front → full').waitFor()
  await preview.scrollIntoViewIfNeeded()
  expect(await preview.evaluate((node) => {
    const { top, bottom } = node.getBoundingClientRect()
    return top >= 0 && bottom <= window.innerHeight
  })).toBe(true)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await panel.getByText('Extends Back', { exact: true }).waitFor()

  await panel.getByRole('button', { name: 'Edit: Full' }).click()
  await dialog.getByRole('button', { name: 'Preview' }).click()
  await preview.getByText('Application order: base → back → front → full').waitFor()
})
