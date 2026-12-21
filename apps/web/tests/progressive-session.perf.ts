/** 压缩日志的真实打开、回切和回看。耗时只报告，断言针对可见行为。 */
import { chromium, type CDPSession, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { createProgressiveSessionFixture, type ProgressiveSessionFixture } from './progressive-session-fixture.ts'
import { foldStoredSession, launchWebScaffold, seedSession, watchConsole, webSnapshotMode } from './scaffold.ts'
import { loadEarlierChatPage, newEnglishPage } from './support.ts'

const twoFrames = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => { resolve() }))
}))

// 在点击事件而非定位侧栏行时开始计时，预览不计为正式回复。
async function measureOpen(page: Page, cdp: CDPSession, fixture: ProgressiveSessionFixture) {
  const row = page.getByRole('treeitem').filter({ hasText: fixture.title }).last()
  await row.waitFor()
  const clock = await page.evaluateHandle(() => {
    let start = -1
    let last = 0
    let gap = 0
    let preview: number | null = null
    let frame = 0
    const sample = () => {
      const now = performance.now()
      gap = Math.max(gap, now - last)
      last = now
      if (preview === null && document.querySelector('[data-session-preview]')?.getClientRects().length) {
        preview = now - start
      }
      frame = requestAnimationFrame(sample)
    }
    document.addEventListener('click', () => {
      start = last = performance.now()
      frame = requestAnimationFrame(sample)
    }, { once: true, capture: true })
    return {
      elapsed: () => start < 0 ? null : performance.now() - start,
      finish() {
        cancelAnimationFrame(frame)
        return { preview, maxFrameGap: Math.max(gap, performance.now() - last), nodes: document.querySelectorAll('*').length }
      },
    }
  })
  try {
    await row.click()
    const marker = fixture.markers.assistant(fixture.turns)
    await page.waitForFunction((text) => {
      if (document.querySelector('[data-session-preview]')) return false
      const rows = document.querySelectorAll('[data-chat-flow-key]')
      const latest = Array.from(rows).reverse().find(node => node.textContent?.includes(text))
      const box = latest?.getBoundingClientRect()
      return box !== undefined && box.height > 0 && box.top < innerHeight && box.bottom > 0
    }, marker)
    const editor = page.locator('[data-composer-input][contenteditable=true]').last()
    await editor.waitFor()
    await twoFrames(page)
    const transcript = await clock.evaluate(timer => timer.elapsed())
    expect(transcript).not.toBeNull()
    await editor.press('z')
    await expect.poll(() => editor.textContent()).toBe('z')
    await twoFrames(page)
    const echo = await clock.evaluate(timer => timer.elapsed())
    const frames = await clock.evaluate(timer => timer.finish())
    await editor.press('Backspace')
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdp.send('Runtime.getHeapUsage')
    return { transcript, echo, ...frames, retainedBytes: heap.usedSize }
  } finally {
    await clock.dispose()
  }
}

it('opens, returns to and pages a tool-dense history', async () => {
  expect(webSnapshotMode()).toBe('replay')
  const host = await launchWebScaffold()
  try {
    const dense = await createProgressiveSessionFixture({
      markerPrefix: 'DENSE', title: 'Dense conversation', turns: 6,
      turnPlan: turn => ({ steps: turn === 6 ? 60 : 24, callsPerStep: 4 }),
    })
    const short = await createProgressiveSessionFixture({
      markerPrefix: 'SHORT', title: 'Short conversation', turns: 1,
      turnPlan: () => ({ steps: 1, callsPerStep: 1 }),
    })
    expect(dense.totalToolCalls).toBe(720)
    for (const fixture of [dense, short]) {
      const id = await seedSession(host, fixture.log, fixture === dense ? 'dense' : 'short')
      await foldStoredSession(host, id)
    }
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const errors = watchConsole(page)
      const cdp = await page.context().newCDPSession(page)
      await page.goto(host.authenticatedUrl)
      await page.getByRole('treeitem').first().click()
      const control = await measureOpen(page, cdp, short)
      const initial = await measureOpen(page, cdp, dense)
      await measureOpen(page, cdp, short)
      const revisit = await measureOpen(page, cdp, dense)
      const history = page.locator('[data-chat-flow-key]')
      const before = await history.count()
      await loadEarlierChatPage(page)
      await expect.poll(() => history.count()).toBeGreaterThan(before)
      await twoFrames(page)
      expect(await page.getByText(dense.markers.assistant(dense.turns), { exact: false }).count()).toBeGreaterThan(0)
      expect(errors.pageErrors).toEqual([])
      expect(errors.warnings).toEqual([])
      console.info('PERF_PROGRESSIVE', JSON.stringify({ events: dense.totalEvents, bytes: Buffer.byteLength(dense.log),
        calls: dense.totalToolCalls, control, initial, revisit, rowsBefore: before, rowsAfter: await history.count() }))
    } finally {
      await browser.close()
    }
  } finally {
    await host.close()
  }
})
