/** 真实压缩日志和冷检查点；仅延迟浏览器的正式订阅，以便检查首屏交接。 */
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { createProgressiveSessionFixture } from './progressive-session-fixture.ts'
import { foldStoredSession, launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('shows a stored reply while opening, then hands off to the live transcript', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const fixture = await createProgressiveSessionFixture({
      markerPrefix: 'HANDOFF', title: 'Review recent changes', turns: 2,
      turnPlan: () => ({ steps: 2, callsPerStep: 1 }),
    })
    const id = await seedSession(scaffold, fixture.log, 'preview-handoff')
    await foldStoredSession(scaffold, id)
    const marker = fixture.markers.assistant(fixture.turns)
    const saved = await scaffold.ctx.sessionController.preview(id, new AbortController().signal)
    expect(saved?.text).toContain(marker)
    expect(scaffold.ctx.agents.get(id) === undefined).toBe(true)
    const browser = await chromium.launch()
    const resume = Promise.withResolvers<undefined>()
    try {
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(15_000)
      const errors = watchConsole(page)
      await page.routeWebSocket('**/api/remote.mux', (socket) => {
        const server = socket.connectToServer()
        socket.onMessage(async (message) => {
          const frame = JSON.parse(String(message)) as { type: string; endpoint?: string }
          if (frame.type === 'open' && frame.endpoint === 'session/follow') await resume.promise
          server.send(message)
        })
      })
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('treeitem').first().click()
      const row = page.getByRole('treeitem').nth(1)
      await row.click()
      const preview = page.locator('[data-session-preview]')
      await preview.waitFor()
      expect(await preview.textContent()).toContain(marker)
      expect(await preview.locator('a,button,input').count()).toBe(0)
      resume.resolve(undefined)
      await page.locator('[data-chat-flow-key]').filter({ hasText: marker }).last().waitFor()
      expect(await preview.count()).toBe(0)
      const input = page.locator('[data-composer-input][contenteditable=true]').last()
      await input.fill('Continue review')
      expect(await input.textContent()).toContain('Continue review')
      expect(errors.pageErrors).toEqual([])
      expect(errors.warnings).toEqual([])
    } finally {
      resume.resolve(undefined)
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
