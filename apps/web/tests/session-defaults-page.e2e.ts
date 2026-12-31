// 端到端场景：在资源库的“新会话默认”页给分组和工作区选择套装、技能和 MCP 服务器，拖动次序后一起保存，
// 然后在该工作区新建会话，核对它的每一项都与页面显示的相同。不调用模型。
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

/** 默认模型换成本场景声明的供应商。 */
const OVERLAY = fileURLToPath(new URL('./default-model.overlay.yml', import.meta.url))
const EXPECTED = fileURLToPath(new URL('./expected/session-defaults-page/page.expected.md', import.meta.url))
const SKILLS = ['code-review', 'release-notes', 'web-design']
const SERVERS = ['browser', 'sentry']
const SWITCHES = [['skill', '技能', SKILLS], ['mcp', 'MCP 服务器', SERVERS]] as const

describe('web e2e: session defaults page', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ extraOverlayPath: OVERLAY })
    const { ctx } = scaffold
    await ctx.settings.update('llm-pi-ai', {
      providers: {
        'origin-gateway': {
          displayName: 'Origin', api: 'openai-completions', baseURL: 'https://gateway.example/v1',
          models: ['Origin Large', 'Origin Small'].map(name => ({
            id: name.toLowerCase().replace(' ', '-'), name, reasoningEfforts: { low: 'low', high: 'high' },
          })),
        },
      },
    })
    const root = join(scaffold.workspaceCwd, 'shop')
    for (const name of SKILLS) {
      const directory = join(root, '.dsh', 'skills', name)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nCheck.\n`)
    }
    await writeFile(join(root, '.dsh', 'mcp.json'), JSON.stringify({
      version: 1, servers: Object.fromEntries(SERVERS.map(name => [name, { transport: 'stdio', command: 'node', args: ['--version'] }])),
    }))
    const { id: workspaceId } = await ctx.workspaceRegistry.create(root, 'shop')
    const { servers } = await ctx.capabilityLibrary.projectMcp({ workspaceId })
    await ctx.capabilityLibrary.trustProjectMcp({ workspaceId, servers: servers.map(({ name, hash }) => ({ name, hash })) })
    await ctx.settings.update('ui-workspace-grouping', {
      groups: [{ id: 'front', title: '前端', collaboration: false, workspaceIds: [workspaceId], sessionIds: [] }],
    })
    await ctx.promptPresets.create('careful', { name: '谨慎改动', rules: [{ kind: 'append', text: '改动前先说明。' }] })
    await ctx.promptPresets.create('tone', { name: '中文优先', rules: [{ kind: 'append', text: '用中文回答。' }] })
    await ctx.scenarioKits.save('review', {
      name: '前端评审', description: '', permission: 'read-only', startText: { text: '按严重程度列出问题', mode: 'append' },
      promptTemplates: ['careful'], skills: { mode: 'add', items: ['web-design'] },
    })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl)
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  const library = (): Locator => page.getByRole('region', { name: '资源库', exact: true })
  const editor = (): Locator => library().locator('[data-library-page]')
  /** 预览里的控件；层的表格中同名的单元格排在它后面。 */
  const control = (field: string): Locator => editor().getByRole('button', { name: new RegExp(`^${field}：`) }).first()
  const choose = async (field: string, value: string): Promise<void> => {
    await control(field).click()
    await page.getByRole('menuitem', { name: value }).click()
  }
  const pickLayer = async (name: string): Promise<void> => { await editor().getByRole('radio', { name, exact: true }).click() }
  const chip = (name: string): Locator => editor().getByRole('switch', { name, exact: true })
  const toggle = async (name: string, checked: boolean): Promise<void> => {
    await chip(name).click()
    await expect.poll(() => chip(name).getAttribute('aria-checked')).toBe(String(checked))
  }
  /** 页面上一组开关的状态。 */
  const shown = async (group: string, names: readonly string[]): Promise<Record<string, boolean>> =>
    Object.fromEntries(await Promise.all(names.map(async name => [
      name, await editor().getByRole('group', { name: group, exact: true }).getByRole('switch', { name, exact: true }).getAttribute('aria-checked') === 'true',
    ] as const)))

  it('opens a new session with exactly what the page showed', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-session-defaults-page'))
    await page.getByRole('button', { name: '资源库', exact: true }).click()
    await library().getByRole('navigation').getByRole('button', { name: /^新会话默认/ }).click()

    await pickLayer('全局')
    await choose('会话模式', '极简模式')
    await choose('权限', '完全权限')

    await pickLayer('分组')
    await choose('套装', '前端评审')
    await toggle('code-review', false)
    await toggle('browser', false)

    // 工作区在分组之上，先盖住分组的开关。
    await pickLayer('工作区')
    await choose('模型', 'Origin Small')
    await choose('推理强度', 'High')
    await toggle('code-review', true)
    await toggle('release-notes', false)
    // 套装列出的技能在各层的开关之上。
    await chip('web-design').click()
    await expect.poll(() => editor().getByText('套装 · 前端').count()).toBeGreaterThan(0)
    await toggle('sentry', false)

    // 分组拖到工作区之上后，分组的开关生效。
    await editor().getByLabel('移动「前端」').hover()
    await page.mouse.down()
    const above = editor().getByRole('listitem', { name: 'shop', exact: true })
    // 第一次移动开始拖动，第二次才产生落点。
    await above.hover({ position: { x: 60, y: 4 } })
    await above.hover({ position: { x: 62, y: 5 } })
    await page.mouse.up()
    await expect.poll(() => chip('code-review').getAttribute('aria-checked')).toBe('false')
    await page.mouse.move(0, 0)
    await compareOrRefreshGolden(EXPECTED, await captureStableAria(page, '[data-library-page]', scaffold.workspaceCwd), webSnapshotMode())
    const promised = await Promise.all(SWITCHES.map(([, group, names]) => shown(group, names)))
    expect(promised).toEqual([
      { 'code-review': false, 'release-notes': false, 'web-design': true },
      { browser: false, sentry: false },
    ])

    await editor().getByRole('button', { name: '保存', exact: true }).click()
    await editor().getByRole('button', { name: '保存', exact: true }).waitFor({ state: 'detached' })

    await page.getByText('shop', { exact: true }).first().hover()
    await page.getByRole('button', { name: '在“shop”中新建会话', exact: true }).click()
    const composer = page.locator('[data-composer-input][contenteditable="true"]').first()
    await expect.poll(() => composer.locator('p').allInnerTexts()).toEqual(['按严重程度列出问题'])
    await expect.poll(() => page.getByRole('button', { name: /^访问模式，当前：/ }).getAttribute('aria-label')).toBe('访问模式，当前：仅可查看')
    const model = page.getByRole('button', { name: /^选择模型/ })
    await expect.poll(() => model.innerText()).toMatch(/Origin Small[^]*high/i)
    const hero = page.locator('[data-slot="conversation.hero.controls"]')
    await page.locator('[data-slot="conversation.hero.agentPreset"]').getByRole('button', { name: '极简模式', exact: true }).waitFor()
    for (const name of ['前端评审', '谨慎改动']) await hero.getByText(name, { exact: true }).waitFor()

    const sessionId = await page.locator('[data-conversation-session]').filter({ has: composer }).getAttribute('data-conversation-session')
    const agent = scaffold.ctx.agents.list().find(({ session }) => session.id === sessionId)
    if (agent === undefined) throw new Error('the new Session has no running Agent')
    const effective = await scaffold.ctx.capabilityLibrary.effective(agent.session)
    const used = SWITCHES.map(([kind, , names]) => Object.fromEntries(names.map(name => [name, effective.enabled({ kind, name })])))
    expect(used).toEqual(promised)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  }, 90_000)
})
