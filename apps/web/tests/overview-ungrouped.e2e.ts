/** 进程内模型只回送可识别的测试标记，不调用外部服务。 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { LlmAdapter, ReasoningEffortId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, writeComposerDraft } from './support.ts'

const bundle = new URL('./fixtures/plugins/fixture-bundle/', import.meta.url)

const LONG_MODEL = 'Translator with an unusually long display name that is wider than the dialog'

class OverviewAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  /** 设置后，正文发出一半时等待它完成。 */
  gate: Promise<unknown> | undefined

  override async listModels(provider: string) {
    return ['Basic', 'Translator', LONG_MODEL].map(id => ({ provider, id, name: id }))
  }

  override async resolveModel(provider: string, model: string) {
    const route = { provider, id: model, name: model }
    if (model === 'Basic') return route
    const efforts = ['Low', 'High'].map(name => ({ id: ReasoningEffortId(name.toLowerCase()), name }))
    return { ...route, reasoning: { efforts } }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!options.purpose) this.requests.push(options)
    const text = `Local fixture reply ${this.requests.length}`
    const reasoning = 'Local fixture reasoning'
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: reasoning }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: reasoning } }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: text.slice(0, 13) }
    await this.gate
    yield { type: 'text-delta', index: 1, text: text.slice(13) }
    yield { type: 'block-end', index: 1, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function openOverview(page: Page, action = 'Translate overview') {
  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
  const panel = page.locator('[data-plugin-panel]')
  await panel.getByRole('button', { name: '@fixture/bundle', exact: true }).click()
  await panel.getByRole('tab', { name: 'Overview', exact: true }).click()
  await panel.getByRole('button', { name: action }).click()
}

it.skipIf(webSnapshotMode() === 'record')('keeps the edited label with the original bubble across reloads', async ({ onTestFinished }) => {
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    profile: { packages: [] },
  })
  onTestFinished(() => host.close())
  host.ctx.effect(() => host.ctx.llm.registerAdapter(['fixture'], new OverviewAdapter()), 'message revision fixture')
  await host.ctx.agentDefaultModel.saveSelection({ provider: 'fixture', model: 'Basic' })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.route('**/*', route => new URL(route.request().url()).origin === host.baseUrl ? route.continue() : route.abort())
  await page.goto(host.authenticatedUrl)
  await connectFreshWorkspace(page, host.workspaceCwd)
  const input = page.locator('[data-composer-input]')
  const badge = page.getByText('(edited)', { exact: true })
  await writeComposerDraft(page, input, 'Review the draft')
  await Promise.all([host.whenTurnSettled(), input.press('Enter')])
  await page.getByText('Local fixture reply 1', { exact: true }).waitFor()
  expect(await badge.count()).toBe(0)
  const edit = page.getByRole('button', { name: 'Edit message', exact: true })
  await edit.click()
  await page.waitForFunction(() => document.querySelector('[data-composer-input]')?.textContent?.includes('Review the draft'))
  await writeComposerDraft(page, input, 'Review the revised draft')
  await Promise.all([host.whenTurnSettled(), input.press('Enter')])
  const bubble = page.locator('[data-message-bubble]').filter({ hasText: 'Review the revised draft' })
  await bubble.waitFor()
  await badge.waitFor()
  expect(await bubble.innerText()).toBe('Review the revised draft')
  await page.reload()
  await bubble.waitFor()
  await badge.waitFor()
  expect(await badge.count()).toBe(1)
  await edit.click()
  expect(await input.innerText()).toBe('Review the revised draft')
  expect(tripwire).toEqual({ warnings: [], pageErrors: [] })
})

it.skipIf(webSnapshotMode() === 'record')('keeps overview translations ungrouped through batch archiving, trash and restore', async ({ onTestFinished }) => {
  const host = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    profile: { packages: [{ dir: fileURLToPath(bundle) }] },
  })
  onTestFinished(() => host.close())
  const adapter = new OverviewAdapter()
  host.ctx.effect(() => host.ctx.llm.registerAdapter(['fixture'], adapter), 'overview fixture')
  await host.ctx.agentDefaultModel.saveSelection({ provider: 'fixture', model: 'Basic' })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.route('**/*', route => new URL(route.request().url()).origin === host.baseUrl ? route.continue() : route.abort())
  page.setDefaultTimeout(10_000)
  await page.goto(host.authenticatedUrl, { waitUntil: 'load' })
  expect(host.ctx.workspaceRegistry.list()).toEqual([])

  const dialog = page.getByRole('dialog', { name: 'Translate overview' })
  const model = dialog.getByRole('button', { name: /^Model:/ })
  const effort = dialog.getByRole('button', { name: /^Reasoning effort:/ })
  const language = dialog.getByRole('textbox', { name: 'Target language' })
  const instructions = dialog.getByRole('textbox', { name: /Additional instructions/ })
  const send = dialog.getByRole('button', { name: 'Send full text' })
  const clear = dialog.getByRole('button', { name: 'Clear saved settings' })
  await openOverview(page)
  const choose = async (name: string) => {
    await model.click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  await choose(LONG_MODEL)
  const [dialogBox, modelBox] = [await dialog.boundingBox(), await model.boundingBox()]
  expect(modelBox!.x + modelBox!.width).toBeLessThan(dialogBox!.x + dialogBox!.width)
  expect(await dialog.evaluate(node => [...node.querySelectorAll('*')].some(child =>
    getComputedStyle(child).overflowX === 'auto' && child.scrollWidth > child.clientWidth))).toBe(false)
  await choose('Translator')
  await effort.click()
  await page.getByRole('menuitem', { name: 'High' }).click()
  await choose('Basic')
  await effort.waitFor({ state: 'hidden' })
  await choose('Translator')
  expect(await effort.textContent()).toContain('Low')
  await effort.click()
  await page.getByRole('menuitem', { name: 'High' }).click()
  expect(await language.getAttribute('placeholder')).toBe('English')
  await language.fill('French')
  await instructions.fill('Keep the fixture name.')
  await dialog.getByRole('button', { name: 'Remember settings' }).click()
  await clear.waitFor()
  const panel = page.locator('[data-plugin-panel]')
  const heading = panel.getByRole('heading', { name: 'Fixture bundle', exact: true })
  const gate = Promise.withResolvers<undefined>()
  adapter.gate = gate.promise
  const firstTurn = host.whenTurnSettled()
  await send.click()
  await dialog.waitFor({ state: 'hidden' })
  await panel.getByText('Local fixture', { exact: true }).waitFor()
  await panel.getByText('Translating…', { exact: true }).waitFor()
  expect(await heading.count()).toBe(0)
  gate.resolve(undefined)
  const first = await firstTurn
  await panel.getByText('Local fixture reply 1', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Translate again' }).waitFor()
  expect(await panel.getByText('Local fixture reasoning').count()).toBe(0)
  await panel.getByRole('tab', { name: 'Original', exact: true }).click()
  await heading.waitFor()
  await panel.getByRole('tab', { name: 'Translation', exact: true }).click()
  await panel.getByText('Local fixture reply 1', { exact: true }).waitFor()
  await panel.getByRole('button', { name: 'View chat' }).click()
  await panel.waitFor({ state: 'hidden' })
  await page.getByText('Local fixture reply 1', { exact: true }).waitFor()

  await connectFreshWorkspace(page, host.workspaceCwd)
  const input = page.locator('[data-composer-input]')
  await writeComposerDraft(page, input, 'Workspace control')
  const [control] = await Promise.all([host.whenTurnSettled(), input.press('Enter')])
  await page.getByText('Local fixture reply 2', { exact: true }).waitFor()
  await openOverview(page, 'Translate again')
  await dialog.waitFor()
  expect(await model.textContent()).toContain('Translator')
  expect(await effort.textContent()).toContain('High')
  expect(await language.inputValue()).toBe('French')
  expect(await instructions.inputValue()).toBe('Keep the fixture name.')
  await clear.click()
  await clear.waitFor({ state: 'hidden' })
  const [second] = await Promise.all([host.whenTurnSettled(), send.click()])
  await page.getByText('Local fixture reply 3', { exact: true }).waitFor()

  const registry = host.ctx.workspaceRegistry
  expect(registry.list().map(workspace => workspace.sessionIds)).toEqual([[control]])
  expect(new Set([first, control, second]).size).toBe(3)
  expect(adapter.requests.map(({ sessionId, model, reasoningEffort }) => [sessionId, model, reasoningEffort])).toEqual([
    [first, 'Translator', 'high'], [control, 'Basic', undefined], [second, 'Translator', 'high'],
  ])
  const overview = await readFile(new URL('README.md', bundle), 'utf8')
  for (const request of adapter.requests.filter(item => item.model === 'Translator')) {
    const user = request.messages.find(message => message.role === 'user' && 'source' in message && message.source.kind === 'user')
    if (user?.role !== 'user') throw new Error('Missing overview request')
    const prompt = user.content.map(block => block.type === 'text' ? block.text : '').join('')
    expect(prompt).toContain('Translate the complete overview of @fixture/bundle into French.')
    expect(prompt).toContain('Keep the fixture name.')
    expect(prompt).toContain('Preserve Markdown structure, code blocks and links.')
    expect(prompt).toContain(overview.trim())
  }

  await page.locator(`[data-row-key="session:${control}"]`).click()
  await page.getByText('Local fixture reply 2', { exact: true }).waitFor()
  const menu = async (name: string) => {
    await page.getByText('Ungrouped', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  await menu('All chats')
  await page.getByRole('heading', { name: 'All chats' }).waitFor()
  const sessions = page.getByRole('tabpanel', { name: 'Sessions' })
  await sessions.getByRole('button', { name: 'Select', exact: true }).click()
  const selectAll = sessions.getByRole('checkbox', { name: 'Select all 2 matching' })
  const toolbar = sessions.getByRole('toolbar')
  const action = (name: string) => toolbar.getByRole('button', { name, exact: true })
  await selectAll.click()
  await action('Pin').click()
  await expect.poll(() => registry.pinnedSessionIds).toEqual([second, first])
  await expect.poll(() => sessions.getByText('Pinned', { exact: true }).count()).toBe(2)
  await toolbar.getByText('0 selected').waitFor()
  await selectAll.click()
  await action('Unpin').click()
  await expect.poll(() => registry.pinnedSessionIds).toEqual([])
  await toolbar.getByText('0 selected').waitFor()
  await selectAll.click()
  await action('Archive').click()
  const archive = page.getByRole('dialog', { name: 'Archive' })
  await archive.getByText('All matching chats across all pages. Chats affected: 2.').waitFor()
  await archive.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect.poll(() => new Set(registry.archivedSessionIds)).toEqual(new Set([first, second]))
  await page.getByRole('button', { name: 'Close and return to the session' }).click()
  await page.getByRole('button', { name: 'View options', exact: true }).click()
  await page.getByRole('menuitem', { name: 'All conversations (show archived)' }).click()
  await menu('Move all to trash')
  const trash = page.getByRole('dialog', { name: 'Move to trash' })
  await trash.getByText('All ungrouped chats. Chats affected: 2.').waitFor()
  await trash.getByText('This includes archived ungrouped chats.').waitFor()
  await trash.getByRole('button', { name: 'Move to trash', exact: true }).click()
  await trash.waitFor({ state: 'hidden' })
  await page.getByRole('tab', { name: 'Trash', exact: true }).click()
  await page.getByText('Sessions in the trash are deleted permanently after 30 days.').waitFor()
  expect(new Set((await registry.listTrashedSessions()).map(item => item.sessionId))).toEqual(new Set([first, second]))
  await page.getByRole('button', { name: 'Restore last ungrouped batch (2)' }).click()
  await page.getByText('The trash is empty').waitFor()
  expect(await registry.listTrashedSessions()).toEqual([])
  expect(registry.list().some(workspace => workspace.sessionIds.includes(control))).toBe(true)

  await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
  await sessions.getByRole('button', { name: 'View options' }).click()
  await page.getByRole('menuitem', { name: 'Archived only', exact: true }).click()
  await sessions.getByRole('button', { name: 'Select', exact: true }).click()
  await selectAll.click()
  await action('Unarchive').click()
  await expect.poll(() => registry.archivedSessionIds).toEqual([])
  await page.getByRole('button', { name: 'Close and return to the session' }).click()

  const group = page.getByRole('treeitem').filter({ has: page.getByText('Ungrouped', { exact: true }) })
  if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  await page.locator(`[data-row-key="session:${first}"]`).click()
  await page.getByText('Local fixture reply 1', { exact: true }).waitFor()
  expect(tripwire).toEqual({ warnings: [], pageErrors: [] })
})
