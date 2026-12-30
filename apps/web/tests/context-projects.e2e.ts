/** 验证插件实时启用、项目设置和本地索引的隔离。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { chromium } from 'playwright'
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
  const toggle = card.getByRole('switch')
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  await card.hover()
  await toggle.click()
  await expect.poll(() => toggle.getAttribute('aria-checked'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  await card.getByRole('button', { name: 'Context mode', exact: true }).click()
  const usage = panel.getByRole('region', { name: 'Project usage' })
  const button = (name: string) => usage.getByRole('button', { name, exact: true })
  await button(alpha).waitFor()
  expect(await usage.innerText()).toContain(join(scaffold.harnessHome, 'context-mode'))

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

  const metric = (label: string) => usage.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')
  await button('Refresh').click()
  expect(await metric('Sources').innerText()).toBe('2')
  expect(await metric('Calls').innerText()).toBe('4')
  expect(await metric('Automatic replacements').innerText()).toBe('1')
  expect(await metric('Est. tokens saved').innerText()).toMatch(/^[1-9][0-9,]*$/u)
  await usage.getByText(/not measured model usage/u).waitFor()
  await usage.getByRole('tabpanel', { name: '30 days' }).waitFor()
  for (const name of ['90 days', 'All']) {
    await usage.getByRole('tab', { name, exact: true }).click()
    await usage.getByRole('tabpanel', { name }).getByText('Recorded days only').waitFor()
  }

  const filter = usage.getByRole('searchbox', { name: 'Search project paths' })
  await filter.fill(alpha.toUpperCase())
  await button(beta).waitFor({ state: 'hidden' })
  await button(alpha).click()
  await filter.clear()
  expect(await metric('Calls').innerText()).toBe('3')
  expect(await button('Use default').getAttribute('aria-pressed')).toBe('true')
  // 上游诊断会联网检查升级，离线用例只确认入口可用。
  expect(await button('Diagnostics').isEnabled()).toBe(true)
  await button('Statistics').click()
  await usage.getByText(/all-time/u).waitFor()
  await button('Off').click()
  await button(beta).click()
  expect(await metric('Calls').innerText()).toBe('1')
  expect(await metric('Automatic replacements').innerText()).toBe('0')
  expect(await button('Use default').getAttribute('aria-pressed')).toBe('true')
  expect(await button('Close report').count()).toBe(0)
  await button('On').click()
  const save = panel.getByRole('button', { name: 'Save', exact: true })
  const config = () => ctx.settings.describe().find(row => row.ns === 'context-mode')?.value
  await save.click()
  await expect.poll(config, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toMatchObject({
    projectOverrides: [{ directory: alpha, enabled: false }, { directory: beta, enabled: true }],
  })

  await expect.poll(() => button(beta).getAttribute('aria-pressed'), { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toBe('true')
  expect(await button('On').getAttribute('aria-pressed')).toBe('true')
  expect(await metric('Sources').innerText()).toBe('1')

  await page.reload()
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await panel.locator('[data-mine-group="experimental"] button[aria-expanded]').click()
  await card.getByRole('button', { name: 'Context mode', exact: true }).click()
  await button(alpha).click()
  expect(await button('Off').getAttribute('aria-pressed')).toBe('true')
  const blocked = await first('ctx_index', { content: 'blocked' })
  expect(blocked.failed).toBe(true)
  expect(blocked.text).toContain('off for this project')
  expect((await first('read', { file_path: log })).text).toContain('110: chart-quartz')
  expect((await second('ctx_search', query)).text).toContain('bluequartz in beta')
  await button('Refresh').click()
  expect(await metric('Sources').innerText()).toBe('1')
  await button('Clear').click()
  const prompt = usage.getByRole('group', { name: 'Clear' })
  expect(await prompt.innerText()).toContain(`Clear the index, stored output and usage for ${alpha} only?`)
  await button('Keep').click()
  await button('Clear').click()
  await button('Clear stored output').click()
  await usage.getByText('No data', { exact: true }).waitFor()
  expect(await button('Clear').isDisabled()).toBe(true)
  await button('Use default').click()
  await save.click()
  await expect.poll(config, { timeout: PLUGIN_TOGGLE_SETTLE_MS }).toMatchObject({
    projectOverrides: [{ directory: beta, enabled: true }],
  })
  await button(beta).click()
  expect(await metric('Sources').innerText()).toBe('1')
  expect((await second('ctx_search', query)).text).toContain('bluequartz in beta')
  expect((await first('ctx_search', localQuery)).text).toMatch(/^No hits/u)
  expect((await first('ctx_index', { content: 'restored' })).failed).toBe(false)
})
