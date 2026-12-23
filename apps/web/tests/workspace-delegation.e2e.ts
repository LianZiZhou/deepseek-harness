/** 使用本地模型驱动真实 Web 宿主的委派审批、投影和会话跳转。 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage, writeComposerDraft } from './support.ts'

const provider = 'delegation-test'
const title = 'Review API contract'
const task = 'Check the synthetic response fields.'
const reply = 'Fixture result: two response fields.'

it.skipIf(webSnapshotMode() === 'record')('links approved workspace tasks until the target moves groups', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  onTestFinished(() => scaffold.close())
  const { ctx, workspaceCwd } = scaffold

  async function workspace(name: string) {
    const path = join(workspaceCwd, name)
    await mkdir(path)
    return ctx.workspaceRegistry.create(path)
  }
  const front = await workspace('frontend')
  const back = await workspace('backend')
  const backDirectory = ctx.workspaceRegistry.environments.mainDirectory(back.defaultEnvironmentId)
  const other = await workspace('docs')
  await ctx.settings.update('ui-workspace-grouping', { groups: [
    { id: 'app', title: 'Application', workspaceIds: [front.id, back.id] },
    { id: 'other', title: 'Documentation', workspaceIds: [other.id] },
  ] })

  // 在浏览器看到已接收、发起会话空闲后再结束目标任务，避免回传与工具回执合并到同一轮。
  const release = Promise.withResolvers<undefined>()
  onTestFinished(() => { release.resolve(undefined) })
  class LocalModel extends LlmAdapter {
    override async listModels(provider: string) { return [{ provider, id: 'fixture', name: 'Fixture' }] }
    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const last = options.messages.findLast(m => m.role !== 'user' || m.source?.kind === 'user')
      if (last?.source?.kind === 'user') {
        const id = brandString<ToolCallId>(`request-${last.id}`)
        const args = JSON.stringify({ workspace_id: back.id, request_id: id, title, task })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'workspace_delegate', arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const target = options.sessionId === back.sessionIds[0]
      if (target) await release.promise
      const text = target ? reply : 'Local request processed.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], new LocalModel()))
  await ctx.agentDefaultModel.saveSelection({ provider, model: 'fixture' })

  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.route('**/*', route => new URL(route.request().url()).origin === scaffold.baseUrl ? route.continue() : route.abort())
  await page.goto(scaffold.authenticatedUrl)

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Plugins').click()
  await button('Workspace grouping').click()
  await button('Expand Application').click()
  const toggle = page.getByRole('switch', { name: /^Allow collaboration/ })
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  await toggle.click()
  await expect.poll(async () => (await ctx.workspaceGroups.forWorkspace(front.id))?.collaboration, { timeout: 10_000 }).toBe(true)
  await page.getByRole('treeitem').filter({ hasText: 'frontend' }).hover()
  await button('New session in frontend').click()

  const input = page.locator('[data-composer-input]').first()
  await input.waitFor()
  const initialOthers = [...other.sessionIds]
  const approval = page.locator('[data-approval-key]')
  for (const [index, action] of ['Reject', 'Allow once'].entries()) {
    await writeComposerDraft(page, input, `Delegate request ${index + 1}`)
    await input.press('Enter')
    await approval.waitFor()
    const details = await approval.innerText()
    expect(details).toContain(backDirectory)
    expect(details).toContain(title)
    expect(details).toContain(task)
    expect(details).toContain('Agent preset: standard')
    expect(back.sessionIds).toHaveLength(0)
    await approval.getByRole('button', { name: action, exact: true }).click()
    await approval.waitFor({ state: 'hidden' })
    if (action === 'Reject') {
      await page.getByText('Local request processed.', { exact: true }).first().waitFor()
      expect(back.sessionIds).toHaveLength(0)
    }
  }

  await button('Delegated tasks: Accepted').waitFor()
  const [source] = front.sessionIds
  const [target] = back.sessionIds
  if (!source || !target) throw new Error('Missing task session')
  expect(back.sessionIds).toHaveLength(1)
  expect(target).not.toBe(source)
  expect(ctx.agents.get(target)?.session.header.cwd).toBe(backDirectory)
  expect(ctx.agents.get(target)?.session.header.origin).toBeUndefined()
  await expect.poll(() => ctx.agents.get(source)?.status).toBe('idle')
  const group = page.locator('[data-workspace-group=app]')
  await page.getByRole('treeitem').filter({ hasText: /^backend$/ }).getByTitle('Running').waitFor()
  await group.getByText('Application', { exact: true }).click()
  await group.getByTitle('Running').waitFor()
  await group.getByText('Application', { exact: true }).click()
  release.resolve(undefined)

  const completed = button('Delegated tasks: Completed')
  const message = page.getByRole('button', { name: /^Task message received/ })
  await completed.waitFor()
  await message.click()
  const trigger = page.locator('[data-turn-trigger]')
  await trigger.getByText(reply, { exact: false }).waitFor()
  expect(await trigger.innerText()).toContain(target)

  await completed.click()
  await page.getByText(`Completed · ${title}`, { exact: true }).waitFor()
  await page.getByRole('menuitem', { name: /^To: backend ·/ }).click()
  await page.getByText(reply, { exact: true }).waitFor()
  await message.click()
  await trigger.getByText(task, { exact: false }).waitFor()
  expect(await trigger.innerText()).toContain(source)

  await page.reload()
  await completed.click()
  await page.getByRole('menuitem', { name: /^From: frontend ·/ }).click()
  await page.getByText('Delegate request 2', { exact: true }).waitFor()

  await page.getByRole('treeitem').filter({ hasText: /^backend$/ }).hover()
  await button('Workspace actions for backend').click()
  await page.getByRole('menuitem', { name: 'Move to group' }).hover()
  await page.getByRole('menuitem', { name: 'Documentation' }).click()
  await expect.poll(async () => (await ctx.workspaceGroups.forWorkspace(back.id))?.groupId).toBe('other')
  expect(ctx.workspaceGroups.offersDelegation(source)).toBe(false)
  expect(other.sessionIds).toEqual(initialOthers)
  await page.getByRole('button', { name: /^Delegated tasks:/ }).waitFor({ state: 'detached' })
  await page.reload()
  await page.locator('[data-workspace-group=other]').getByLabel('2 members').waitFor()
  expect(await page.getByRole('button', { name: /^Delegated tasks:/ }).count()).toBe(0)
  expect(tripwire).toEqual({ warnings: [], pageErrors: [] })
})
