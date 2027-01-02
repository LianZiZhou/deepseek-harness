/** 验证插件实时启用、项目设置和本地索引的隔离。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { chromium, type Locator } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage, PLUGIN_TOGGLE_SETTLE_MS } from './support.ts'

it('manages separate context indexes from the live plugin settings', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    profile: { packages: [] },
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  await page.route('**/*', route => new URL(route.request().url()).origin === scaffold.baseUrl ? route.continue() : route.abort())
  const { ctx, workspaceCwd } = scaffold
  const alpha = join(workspaceCwd, 'alpha')
  const beta = join(workspaceCwd, 'beta')
  for (const directory of [alpha, beta]) {
    await mkdir(directory)
    await ctx.workspaceRegistry.create(directory)
  }
  page.setDefaultTimeout(PLUGIN_TOGGLE_SETTLE_MS)
  await page.goto(scaffold.authenticatedUrl)
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  await panel.locator('[data-mine-group="experimental"] button[aria-expanded]').click()
  const card = panel.locator('[data-plugin-package="@deepseek-ai/dsh-context-mode-bundle"]')
  await card.getByRole('button').first().click()
  const detail = panel.locator('[data-plugin-detail="@deepseek-ai/dsh-context-mode-bundle"]')
  const toggle = detail.getByRole('switch').first()
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  await toggle.click()
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  const usage = detail.getByRole('region', { name: 'Usage', exact: true })
  const projects = detail.getByRole('region', { name: 'Projects', exact: true })
  /** One project's list item with its main button, switch, and details. */
  const projectRow = (directory: string) => {
    const row = projects.getByRole('listitem').filter({ has: page.locator(`button[title="${directory}"]`) })
    return {
      row,
      main: row.locator(`button[title="${directory}"]`),
      enabled: row.getByRole('switch'),
      button: (name: string) => row.getByRole('button', { name, exact: true }),
    }
  }
  const alphaRow = projectRow(alpha)
  const betaRow = projectRow(beta)
  const unused = projects.getByRole('button', { name: /^Unused projects/u })
  await unused.click()
  await alphaRow.main.waitFor()
  await betaRow.main.waitFor()
  expect(await detail.innerText()).toContain(join(scaffold.harnessHome, 'context-mode'))

  // 通过宿主的工具流水线创建数据，不向模型发送消息。
  async function project(directory: string) {
    const { sessionId } = await ctx.sessionController.create({ cwd: directory })
    const agent = ctx.agents.get(sessionId)
    if (!agent) throw new Error('Missing project agent')
    let sequence = 0
    return async (name: 'ctx_index' | 'ctx_search' | 'read', args: Record<string, unknown>) => {
      const result = await executeToolFixture(ctx, {
        agent, name, arguments: args, callId: brandString<ToolCallId>(`${sessionId}-${++sequence}`),
        signal: AbortSignal.timeout(15_000),
      })
      return { failed: result.isError, text: result.content.map(block => block.type === 'text' ? block.text : '').join('') }
    }
  }
  const first = await project(alpha)
  const second = await project(beta)
  const log = join(alpha, 'sample.txt')
  await writeFile(log, 'chart-quartz repeated text with separate lines for automatic indexing\n'.repeat(110))
  expect((await first('read', { file_path: log })).text).toContain('ctx_search')
  const localQuery = { queries: ['quartz'], scope: 'project' }
  expect((await first('ctx_search', localQuery)).text).toContain('chart-quartz')
  expect((await second('ctx_index', { content: 'bluequartz in beta', source: 'notes' })).failed).toBe(false)
  const query = { queries: ['bluequartz'], scope: 'project' }
  expect((await first('ctx_search', query)).text).toMatch(/^No hits/u)

  const metric = (scope: Locator, label: string) =>
    scope.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')
  const refresh = usage.getByRole('button', { name: 'Refresh', exact: true })
  await refresh.click()
  await usage.getByRole('tabpanel', { name: '30 days' }).waitFor()
  await expect.poll(() => metric(usage, 'Calls').innerText()).toBe('4')
  expect(await metric(usage, 'Replacements').innerText()).toBe('1')
  await usage.getByText(/^≈ [1-9][0-9.]*K? tokens$/u).waitFor()
  await usage.getByRole('button', { name: 'How this is counted', exact: true }).click()
  await page.getByText(/not measured model usage/u).first().waitFor()
  for (const name of ['90 days', 'All']) {
    await usage.getByRole('tab', { name, exact: true }).click()
    await usage.getByRole('tabpanel', { name }).waitFor()
    expect(await metric(usage, 'Calls').innerText()).toBe('4')
  }

  await alphaRow.main.click()
  expect(await metric(alphaRow.row, 'Calls').innerText()).toBe('3')
  expect(await metric(alphaRow.row, 'Sources').innerText()).toBe('1')
  // A project without its own setting offers no way back to the default.
  expect(await alphaRow.button('Follow default').count()).toBe(0)
  // 上游诊断会联网检查升级，离线用例只确认入口可用。
  expect(await alphaRow.button('Diagnostics').isEnabled()).toBe(true)
  await alphaRow.button('Statistics').click()
  const report = page.getByRole('dialog', { name: 'Statistics · alpha', exact: true })
  await report.getByText(/all-time/u).waitFor()
  await report.getByRole('button', { name: 'Close', exact: true }).click()
  await report.waitFor({ state: 'hidden' })
  await alphaRow.enabled.click()
  await alphaRow.button('Follow default').waitFor()
  await betaRow.main.click()
  expect(await metric(betaRow.row, 'Calls').innerText()).toBe('1')
  expect(await metric(betaRow.row, 'Replacements').innerText()).toBe('0')
  expect(await betaRow.button('Follow default').count()).toBe(0)
  // The switch stores the project's own choice, so switching off and on again keeps it on whatever the default is.
  await betaRow.enabled.click()
  await betaRow.enabled.click()
  const save = panel.getByRole('button', { name: 'Save', exact: true })
  const config = () => ctx.settings.describe().find(row => row.ns === 'context-mode')?.value
  await save.click()
  await expect.poll(config, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toMatchObject({
    projectOverrides: [{ directory: alpha, enabled: false }, { directory: beta, enabled: true }],
  })

  await betaRow.row.getByText('Always on for this project, whatever the default is.', { exact: true }).waitFor()
  expect(await betaRow.enabled.getAttribute('aria-checked')).toBe('true')
  expect(await metric(betaRow.row, 'Sources').innerText()).toBe('1')

  await page.reload()
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await panel.locator('[data-mine-group="experimental"] button[aria-expanded]').click()
  await card.getByRole('button').first().click()
  await alphaRow.main.click()
  expect(await alphaRow.enabled.getAttribute('aria-checked')).toBe('false')
  const blocked = await first('ctx_index', { content: 'blocked' })
  expect(blocked.failed).toBe(true)
  expect(blocked.text).toContain('off for this project')
  expect((await first('read', { file_path: log })).text).toContain('110: chart-quartz')
  expect((await second('ctx_search', query)).text).toContain('bluequartz in beta')
  await refresh.click()
  expect(await metric(alphaRow.row, 'Sources').innerText()).toBe('1')
  await alphaRow.button('Clear data').click()
  const prompt = page.getByRole('dialog', { name: 'Clear data for alpha?', exact: true })
  expect(await prompt.innerText()).toContain(`This removes the index, stored output, and usage of ${alpha}.`)
  await prompt.getByRole('button', { name: 'Cancel', exact: true }).click()
  await alphaRow.button('Clear data').click()
  await prompt.getByRole('button', { name: 'Clear', exact: true }).click()
  await alphaRow.row.getByText('No usage recorded yet.', { exact: true }).waitFor()
  expect(await alphaRow.button('Clear data').count()).toBe(0)
  await alphaRow.button('Follow default').click()
  await save.click()
  await expect.poll(config, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toMatchObject({
    projectOverrides: [{ directory: beta, enabled: true }],
  })
  await betaRow.main.click()
  expect(await metric(betaRow.row, 'Sources').innerText()).toBe('1')
  expect((await second('ctx_search', query)).text).toContain('bluequartz in beta')
  expect((await first('ctx_search', localQuery)).text).toMatch(/^No hits/u)
  expect((await first('ctx_index', { content: 'restored' })).failed).toBe(false)
})
