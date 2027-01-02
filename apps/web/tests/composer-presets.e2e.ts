// 端到端场景：在设置里填写全局的聊天框，接着在资源库里填写模型层，拖动次序看到预览变化，一起保存后新会话照此打开。
// 用户删掉的开场文字在重新载入后不再出现；换用另一个模型时，模型那一层随之换掉。
// 不调用模型：供应商由设置声明，只产生设置和会话的读写。
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspaceZh, openSettings, saveFailureShot, writeComposerDraft, ZH_BROWSER_LOCALE } from './support.ts'

/** 默认模型换成本场景声明的供应商。 */
const OVERLAY = fileURLToPath(new URL('./default-model.overlay.yml', import.meta.url))
const expected = (name: string): string => fileURLToPath(new URL(`./expected/composer-presets/${name}.expected.md`, import.meta.url))

const provider = (displayName: string, models: readonly { id: string; name: string }[]) => ({
  displayName, api: 'openai-completions', baseURL: 'https://gateway.example/v1', models,
})

describe('web e2e: composer presets', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    await scaffold.ctx.settings.update('llm-pi-ai', {
      providers: {
        'origin-gateway': provider('Origin', [{ id: 'origin-large', name: 'Origin Large' }]),
        'acme-gateway': provider('Acme', [{ id: 'acme-large', name: 'Acme Large' }, { id: 'acme-small', name: 'Acme Small' }]),
      },
    })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'first')
  }, 120_000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  const dialog = (): Locator => page.getByRole('dialog', { name: '设置' })
  const library = (): Locator => page.getByRole('region', { name: '资源库', exact: true })
  /** 正在编辑的页面：先是设置，然后是资源库。 */
  let editor = dialog
  /** 预览里的控件；层的表格中同名的单元格排在它后面。 */
  const control = (field: string): Locator => editor().getByRole('button', { name: new RegExp(`^${field}：`) }).first()
  const choose = async (field: string, value: string): Promise<void> => {
    await control(field).click()
    await page.getByRole('menuitem', { name: value, exact: true }).click()
  }
  const composer = (): Locator => page.locator('[data-composer-input][contenteditable="true"]').first()
  const draft = (): Promise<string[]> => composer().locator('p').allInnerTexts()
  const permission = (): Locator => page.getByRole('button', { name: /^访问模式，当前：/ })
  const model = (): Locator => page.getByRole('button', { name: /^选择模型/ })

  it('opens new sessions with the layers set in Settings, and never returns deleted opening text', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-composer-presets'))
    await openSettings(page, 'zh')
    await dialog().getByRole('button', { name: '聊天框预设', exact: true }).click()
    await dialog().getByRole('button', { name: '各层的默认', exact: true }).waitFor()

    // 全局层。
    await choose('会话模式', '极简模式')
    await choose('权限', '仅可查看')
    await choose('模型', 'Acme Large')
    await dialog().getByRole('textbox', { name: '开场文字' }).fill('先读 README')

    // 改动带到资源库，那里可以编辑其余各层。
    await compareOrRefreshGolden(expected('settings'), await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
    await dialog().getByRole('button', { name: '各层的默认', exact: true }).click()
    await dialog().waitFor({ state: 'hidden' })
    editor = library
    await expect.poll(() => control('模型').getAttribute('aria-label')).toBe('模型：Acme Large')

    // 两个模型各有自己的权限和开场文字。
    await library().getByRole('radio', { name: '模型', exact: true }).click()
    await choose('权限', '完全权限')
    await library().getByRole('textbox', { name: '开场文字' }).fill('用大模型回答')
    await library().getByRole('button', { name: /^模型.*Acme Large$/ }).first().click()
    await page.getByRole('menuitem', { name: 'Acme Small', exact: true }).click()
    await library().getByRole('textbox', { name: '开场文字' }).fill('用小模型回答')

    // 把全局层拖到最上面：指着落点时预览已经换成全局的权限。
    await library().getByRole('radio', { name: '全局', exact: true }).click()
    await choose('预览用的模型', '跟随预设的模型')
    await expect.poll(() => control('权限').getAttribute('aria-label')).toBe('权限：完全权限')
    const top = library().getByRole('listitem', { name: 'Acme Large' })
    await library().getByLabel('移动「全局」').hover()
    await page.mouse.down()
    // 第一次移动开始拖动，第二次才产生落点。
    await top.hover({ position: { x: 60, y: 4 } })
    await top.hover({ position: { x: 62, y: 5 } })
    await expect.poll(() => control('权限').getAttribute('aria-label')).toBe('权限：仅可查看')
    await page.mouse.up()
    await expect.poll(() => library().locator('[data-library-page]').getByRole('listitem').first().getAttribute('aria-label')).toBe('全局')
    await page.mouse.move(0, 0)
    // The prompt presets of the new order load separately.
    await library().getByText('没有提示词预设', { exact: true }).waitFor()
    await library().getByRole('group', { name: '提示词预设', exact: true }).waitFor()
    await compareOrRefreshGolden(expected('page'), await captureStableAria(page, '[data-library-page]', scaffold.workspaceCwd), webSnapshotMode())

    await library().getByRole('button', { name: '保存', exact: true }).click()
    await library().getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'detached' })

    // 新工作区里的新会话。
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'second')
    await expect.poll(draft).toEqual(['用大模型回答', '先读 README'])
    await expect.poll(() => permission().getAttribute('aria-label')).toBe('访问模式，当前：仅可查看')
    await expect.poll(() => model().innerText()).toContain('Acme Large')
    await page.locator('[data-slot="conversation.hero.agentPreset"]').getByRole('button', { name: '极简模式', exact: true }).waitFor()

    // 删掉的文字不再回来。
    await writeComposerDraft(page, composer(), '')
    const warnings = tripwire.warnings.length
    await page.reload({ waitUntil: 'load' })
    acknowledgeReloadConnectionLoss(tripwire, warnings)
    await expect.poll(() => model().innerText()).toContain('Acme Large')
    await expect.poll(() => permission().getAttribute('aria-label')).toBe('访问模式，当前：仅可查看')
    expect((await draft()).join('').trim()).toBe('')

    // 换一个模型，它自己的文字接替进来。
    await model().click()
    await page.getByRole('menuitem', { name: /^模型/ }).click()
    await page.getByRole('menuitemradio', { name: 'Acme Small' }).or(page.getByRole('menuitem', { name: 'Acme Small' })).first().click()
    await expect.poll(draft).toEqual(['用小模型回答', '先读 README'])
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})
