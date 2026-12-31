/** 每个 Workspace 各留草稿，以及设置里的草稿管理：真实 Web 构建、Workspace 选择器和浏览器存储。 */
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Locator, type Page } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import {
  openSettings, saveFailureShot, startWithComposerPresetNoticeDismissed, startWithSessionPanelHidden, writeComposerDraft,
} from './support.ts'

const SETTLE = { timeout: 20_000 }
const KEPT_NOTICE = 'There’s already a draft here. What you just wrote is still in'

const composer = (page: Page): Locator => page.locator('[data-composer-input][contenteditable="true"]').first()

/** 读取某个 Session 保存的草稿文本；没有记录时为 undefined。 */
function storedText(page: Page, id: SessionId): Promise<unknown> {
  return page.evaluate((key) => {
    const record: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    const draft: unknown = typeof record === 'object' && record !== null && 'draft' in record ? record.draft : undefined
    return typeof draft === 'object' && draft !== null && 'text' in draft ? draft.text : draft
  }, `dsh.conversation.${id}`)
}

async function launch(name: string) {
  const scaffold = await launchWebScaffold()
  onTestFinished(() => scaffold.close())
  const alpha = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Alpha')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  // 两个页面共用一个浏览器上下文，才会像两个标签页那样共享存储。
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, locale: 'en-US' })
  const page = await context.newPage()
  await startWithSessionPanelHidden(page)
  await startWithComposerPresetNoticeDismissed(page)
  onTestFailed(() => saveFailureShot(page, name))
  const console = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await composer(page).waitFor()
  const beta = await scaffold.ctx.workspaceRegistry.create(await mkdtemp(join(scaffold.workspaceCwd, 'beta-')), 'Beta')
  await page.getByText('Beta', { exact: true }).first().waitFor()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  return {
    page, console, alpha, beta, settings,
    /** 在新会话的 Workspace 选择器里选择，并等输入框换到那个 Workspace 的 Session。 */
    choose: async (workspace: typeof alpha, text: string): Promise<void> => {
      const picker = page.getByRole('button', { name: 'Choose workspace', exact: true })
      await picker.click()
      await page.getByRole('menuitem', { name: workspace.title, exact: true }).click()
      await picker.getByText(workspace.title, { exact: true }).waitFor()
      await expect.poll(() => composer(page).textContent(), SETTLE).toBe(text)
    },
    openDrafts: async (): Promise<Locator> => {
      await openSettings(page, 'en')
      await settings.getByRole('navigation').getByRole('button', { name: 'Drafts', exact: true }).click()
      return settings.getByRole('region', { name: 'Saved drafts', exact: true })
    },
  }
}

it('keeps a draft in each workspace, lists both in settings, and deletes them together after asking', async () => {
  const { page, console, alpha, beta, settings, choose, openDrafts } = await launch('workspace-drafts')
  await openDrafts()
  const separate = settings.getByRole('switch', { name: 'Keep drafts separate per workspace', exact: true })
  expect(await separate.getAttribute('aria-checked')).toBe('false')
  await settings.getByText('No drafts', { exact: true }).waitFor()
  await separate.click()
  await expect.poll(() => separate.getAttribute('aria-checked'), SETTLE).toBe('true')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  await writeComposerDraft(page, composer(page), 'Alpha plan')
  await choose(beta, '')
  await writeComposerDraft(page, composer(page), 'Beta notes')
  await choose(alpha, 'Alpha plan')
  await choose(beta, 'Beta notes')
  await page.reload({ waitUntil: 'load' })
  await expect.poll(() => composer(page).textContent(), SETTLE).toBe('Beta notes')
  await choose(alpha, 'Alpha plan')

  const list = await openDrafts()
  const rows = list.getByRole('listitem')
  // 组的顺序与侧边栏一致，新建的 Workspace 在前。
  await expect.poll(() => list.getByRole('region').evaluateAll(groups => groups.map(group => group.getAttribute('aria-label'))), SETTLE)
    .toEqual(['Beta', 'Alpha'])
  expect(await rows.locator('button').filter({ hasText: /./u }).allTextContents())
    .toEqual([expect.stringMatching(/^Beta notes/u), expect.stringMatching(/^Alpha plan/u)])

  // 按住 Shift 点另一行，中间的一起勾选；再点一次组的复选框取消那一组。
  const mark = (index: number): Locator => rows.nth(index).locator('label')
  const toolbar = list.getByRole('toolbar', { name: 'Selected drafts', exact: true })
  await mark(0).click()
  await toolbar.getByText('1 selected', { exact: true }).waitFor()
  await mark(1).click({ modifiers: ['Shift'] })
  await toolbar.getByText('2 selected', { exact: true }).waitFor()
  // 第一次 Escape 只取消选择，设置仍然打开。
  await page.keyboard.press('Escape')
  await toolbar.waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+a')
  await toolbar.getByText('2 selected', { exact: true }).waitFor()

  await toolbar.getByRole('button', { name: 'Delete', exact: true }).click()
  const question = page.getByRole('dialog', { name: 'Delete 2 drafts?', exact: true })
  await question.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await rows.count()).toBe(2)
  await toolbar.getByRole('button', { name: 'Delete', exact: true }).click()
  await question.getByRole('button', { name: 'Delete', exact: true }).click()
  await list.getByText('No drafts', { exact: true }).waitFor()
  for (const { sessionIds } of [alpha, beta]) {
    for (const id of sessionIds) await expect.poll(() => storedText(page, id), SETTLE).toBe('')
  }

  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  // 打开着的输入框也随之清空。
  await expect.poll(() => composer(page).textContent(), SETTLE).toBe('')
  expect(console.pageErrors).toEqual([])
})

it('brings the draft along by default but never over one that is already there', async () => {
  const { page, console, alpha, beta, choose, openDrafts } = await launch('workspace-drafts-follow')
  await writeComposerDraft(page, composer(page), 'Carried text')
  await choose(beta, 'Carried text')
  await expect.poll(() => storedText(page, alpha.sessionIds[0]!), SETTLE).toBe('')
  await choose(alpha, 'Carried text')
  await choose(beta, 'Carried text')

  // 另一个标签页在 Alpha 里留下草稿，管理页随存储事件更新。
  const list = await openDrafts()
  const other = await page.context().newPage()
  await other.goto(page.url(), { waitUntil: 'load' })
  await composer(other).waitFor()
  await other.evaluate(({ key, text }) => {
    localStorage.setItem(key, JSON.stringify({ draft: { text, references: [] }, view: null, viewRequest: null }))
  }, { key: `dsh.conversation.${alpha.sessionIds[0]!}`, text: 'Written in another tab' })
  await list.getByRole('listitem').filter({ hasText: 'Written in another tab' }).waitFor()
  await other.close()
  await page.reload({ waitUntil: 'load' })
  await expect.poll(() => composer(page).textContent(), SETTLE).toBe('Carried text')

  await choose(alpha, 'Written in another tab')
  const notice = page.getByRole('status').filter({ hasText: KEPT_NOTICE })
  await notice.waitFor()
  expect(await storedText(page, beta.sessionIds[0]!)).toBe('Carried text')
  // 点工作区名回到留在那里的草稿；再切过来又有说明，关闭或编辑后收起。
  await notice.getByRole('button', { name: 'Beta', exact: true }).click()
  await expect.poll(() => composer(page).textContent(), SETTLE).toBe('Carried text')
  expect(await notice.count()).toBe(0)
  await choose(alpha, 'Written in another tab')
  await notice.getByRole('button', { name: 'Close', exact: true }).click()
  await notice.waitFor({ state: 'detached' })
  await choose(beta, 'Carried text')
  await notice.getByRole('button', { name: 'Alpha', exact: true }).waitFor()
  await composer(page).press('End')
  await page.keyboard.type('!')
  await notice.waitFor({ state: 'detached' })
  expect(console.pageErrors).toEqual([])
})
