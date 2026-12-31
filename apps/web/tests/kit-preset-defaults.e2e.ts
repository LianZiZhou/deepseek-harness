// 端到端场景：新建套装并设为一个工作区的默认值，保存前在最终结果里看到完整的新会话，保存后该工作区的新会话照此打开；
// 再把提示词预设设为同一工作区的默认值，并替换较低层带来的预设。
// 不调用模型：供应商由设置声明，只产生设置和会话的读写。
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspaceZh, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

/** 默认模型换成本场景声明的供应商。 */
const OVERLAY = fileURLToPath(new URL('./default-model.overlay.yml', import.meta.url))
const expected = (name: string): string => fileURLToPath(new URL(`./expected/kit-preset-defaults/${name}.expected.md`, import.meta.url))
const RESULT = 'section[aria-label="最终结果"]'

describe('web e2e: defaults of kits and prompt presets', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    const { ctx, workspaceCwd } = scaffold
    await ctx.settings.update('llm-pi-ai', {
      providers: {
        'origin-gateway': {
          displayName: 'Origin', api: 'openai-completions', baseURL: 'https://gateway.example/v1',
          models: [{ id: 'origin-large', name: 'Origin Large', reasoningEfforts: { low: 'low', high: 'high' } }],
        },
      },
    })
    await ctx.promptPresets.create('basics', { name: '基本要求', rules: [{ kind: 'append', text: '先说结论。' }] })
    await ctx.promptPresets.create('careful', { name: '谨慎改动', rules: [{ kind: 'append', text: '小步提交。' }] })
    const { settings, revision } = await ctx.sessionDefaults.read()
    await ctx.sessionDefaults.save({
      settings: { ...settings, user: { ...settings.user, promptPresets: { items: ['basics'], mode: 'append' } } },
      expectedRevision: revision,
    })
    const root = join(workspaceCwd, 'review')
    await mkdir(root, { recursive: true })
    await ctx.workspaceRegistry.create(root, 'review')
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspaceZh(page, workspaceCwd, 'first')
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  const library = (): Locator => page.getByRole('region', { name: '资源库', exact: true })
  const result = (): Locator => library().getByRole('region', { name: '最终结果', exact: true })
  const targets = (): Locator => library().getByRole('list', { name: '默认用于', exact: true })
  const openPage = async (name: string): Promise<void> => {
    await page.getByRole('button', { name: '资源库', exact: true }).click()
    await library().getByRole('navigation').getByRole('button', { name: new RegExp(`^${name}`) }).click()
  }
  const choose = async (field: string, value: string): Promise<void> => {
    await library().getByRole('button', { name: new RegExp(`^${field}：`) }).first().click()
    await page.getByRole('menuitem', { name: value, exact: true }).click()
  }
  const addTarget = async (name: string): Promise<void> => {
    await library().getByRole('button', { name: '添加', exact: true }).click()
    await page.getByRole('menuitem', { name, exact: true }).click()
    await targets().getByText(name, { exact: true }).waitFor()
  }
  const save = async (label: string, notice: string): Promise<void> => {
    await library().getByRole('button', { name: label, exact: true }).click()
    await page.getByText(notice, { exact: true }).waitFor()
  }

  it('opens new sessions of a workspace with the kit and prompt preset that are its defaults', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-kit-preset-defaults'))
    await openPage('场景套装')
    await library().getByRole('button', { name: '新建', exact: true }).click()
    await library().getByRole('textbox', { name: '名称', exact: true }).fill('代码评审')
    await library().getByRole('textbox', { name: 'ID', exact: true }).fill('review')
    await choose('权限', '仅可查看')
    await choose('模型', 'Origin Large')
    await choose('推理强度', 'High')
    await library().getByRole('textbox', { name: '开场文字' }).fill('按严重程度列出问题')
    await addTarget('review')
    // 来源换成工作区，说明结果已经包括最后一次修改。
    await result().getByRole('button', { name: '套装：来自review', exact: true }).waitFor()
    // 只显示一半时，标签已写明“最终结果”，标题不再出现；区域仍以它命名。
    const heading = result().getByRole('heading', { name: '最终结果', exact: true })
    await heading.waitFor()
    await page.setViewportSize({ width: 1240, height: 1000 })
    await library().getByRole('radio', { name: '最终结果', exact: true }).click()
    await result().waitFor()
    await expect.poll(() => heading.count()).toBe(0)
    await page.setViewportSize({ width: 1680, height: 1000 })
    await heading.waitFor()
    await compareOrRefreshGolden(expected('kit-result'), await captureStableAria(page, RESULT, scaffold.workspaceCwd), webSnapshotMode())
    await save('创建', '已创建 代码评审')

    await openPage('提示词预设')
    await library().getByRole('button', { name: '谨慎改动', exact: true }).click()
    await addTarget('review')
    await targets().getByRole('button', { name: '叠加在下面几层之后', exact: true }).click()
    await page.getByRole('menuitem', { name: '替换下面几层', exact: true }).click()
    await result().getByRole('img', { name: '来自全局、没有用上：被上面的一层替换', exact: true }).waitFor()
    await compareOrRefreshGolden(expected('prompt-result'), await captureStableAria(page, RESULT, scaffold.workspaceCwd), webSnapshotMode())
    await save('保存', '已保存 谨慎改动')
    // 列表随保存的设置更新，写明它在哪里是默认值。
    await library().getByRole('button', { name: '提示词预设', exact: true }).last().click()
    const listed = library().getByRole('listitem').filter({ hasText: '谨慎改动' })
    await listed.getByRole('img', { name: '默认用于：review', exact: true }).waitFor()
    // 窄屏下，标记不会把菜单和开关挤出这一行。
    await page.setViewportSize({ width: 430, height: 932 })
    const inside = async (): Promise<boolean> => {
      const [row, toggle, mark] = await Promise.all([listed, listed.getByRole('switch'), listed.getByRole('img', { name: '默认用于：review' })]
        .map(part => part.boundingBox()))
      return row != null && toggle != null && mark != null
        && mark.x + mark.width <= toggle.x && toggle.x + toggle.width <= row.x + row.width
    }
    await expect.poll(inside).toBe(true)
    await page.setViewportSize({ width: 1680, height: 1000 })

    // 该工作区里的新会话得到最终结果里显示的值。
    await page.getByText('review', { exact: true }).first().hover()
    await page.getByRole('button', { name: '在“review”中新建会话', exact: true }).click()
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
    await expect.poll(() => composer.locator('p').allInnerTexts()).toEqual(['按严重程度列出问题'])
    await expect.poll(() => page.getByRole('button', { name: /^访问模式，当前：/ }).getAttribute('aria-label')).toBe('访问模式，当前：仅可查看')
    const model = page.getByRole('button', { name: /^选择模型/ })
    await expect.poll(() => model.innerText()).toContain('Origin Large')
    await expect.poll(() => model.innerText()).toMatch(/high/i)
    const hero = page.locator('[data-slot="conversation.hero.controls"]')
    await hero.getByText('代码评审', { exact: true }).waitFor()
    await hero.getByText('谨慎改动', { exact: true }).waitFor()
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})
