/** Built workspace chrome with a controlled Desktop carrier; no Electron or installer is exercised. */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Locator, type Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import type {
  DesktopUpdateActivity, DesktopUpdateBridge, DesktopUpdatePreferences, DesktopUpdatePresentation,
} from '@deepseek-ai/dsh-client-ui-settings-general/types'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { DesktopUpdateState } from '../../desktop/src/ipc.ts'
import { presentDesktopUpdates } from '../../desktop/src/update-presentation.ts'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, openSettings, writeComposerDraft } from './support.ts'

/** Calls the page made through the bridge, and the subscription that pushes states to it. */
interface CarrierFixture {
  publish(state: DesktopUpdatePresentation): void
  readonly calls: { runtime: number; core: number; checks: number; restarts: number; preferences: Partial<DesktopUpdatePreferences>[] }
  readonly listeners: Set<(state: DesktopUpdatePresentation) => void>
}
type FixtureWindow = Window & typeof globalThis & { updateFixture: CarrierFixture }

const HOT_VERSION = '0.4.0-nightly.20261223'
const CORE_VERSION = '0.4.1'
const PREFERENCES: DesktopUpdatePreferences = {
  runtimePolicy: 'manual', corePolicy: 'manual', idle: 'quiet',
  awayMinutes: 10, nightStartHour: 2, nightEndHour: 6, composerHint: true,
}
/** Present updater states as the main process does; a kind that is left out has no update. */
function present({ runtime = { phase: 'idle' }, core = { phase: 'idle' }, preferences, activity }: {
  readonly runtime?: DesktopUpdateState
  readonly core?: DesktopUpdateState
  readonly preferences?: Partial<DesktopUpdatePreferences>
  readonly activity?: DesktopUpdateActivity
}): DesktopUpdatePresentation {
  return presentDesktopUpdates({
    runtime: { current: '0.4.0', state: runtime },
    core: { current: '0.4.0', state: core },
    preferences: { ...PREFERENCES, ...preferences },
    ...activity === undefined ? {} : { activity },
  })
}

const HOT_WAITING = present({
  runtime: { phase: 'waiting', version: HOT_VERSION },
  preferences: { runtimePolicy: 'automatic' },
  activity: { agents: 2, held: 0, tasks: 1, terminals: false },
})

/** Install the preload API before the page loads; every state change afterwards comes from the test. */
async function installCarrier(page: Page): Promise<void> {
  await page.addInitScript((initial: DesktopUpdatePresentation) => {
    let current = initial
    const listeners: CarrierFixture['listeners'] = new Set()
    const calls: CarrierFixture['calls'] = { runtime: 0, core: 0, checks: 0, restarts: 0, preferences: [] }
    const publish = (state: DesktopUpdatePresentation) => {
      current = state
      for (const listener of listeners) listener(state)
    }
    const updates: DesktopUpdateBridge = {
      status: async () => current,
      check: async () => { calls.checks += 1 },
      open: async (kind) => { calls[kind] += 1 },
      restart: async () => { calls.restarts += 1 },
      setPreferences: async (patch) => {
        calls.preferences.push(patch)
        if (current.preferences !== undefined) publish({ ...current, preferences: { ...current.preferences, ...patch } })
      },
      subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    Object.assign(window, { updateFixture: { publish, calls, listeners }, dshDesktop: { protocolVersion: 1, updates } })
  }, present({}))
}

function publish(page: Page, state: DesktopUpdatePresentation): Promise<void> {
  return page.evaluate((value) => { (window as FixtureWindow).updateFixture.publish(value) }, state)
}

function calls(page: Page): Promise<CarrierFixture['calls']> {
  return page.evaluate(() => (window as FixtureWindow).updateFixture.calls)
}

function listenerCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as FixtureWindow).updateFixture.listeners.size)
}

async function evidenceDirectory(name: string): Promise<string> {
  const root = fileURLToPath(new URL('../../desktop/.desktop-build/qualification/', import.meta.url))
  await mkdir(root, { recursive: true })
  return mkdtemp(join(root, `${name}-`))
}

/** The tooltip fades in, so its copy counts only once it is opaque. */
async function visibleTooltip(tooltip: Locator): Promise<void> {
  await expect.poll(() => tooltip.evaluateAll(elements => elements.map(element => getComputedStyle(element).opacity))).toEqual(['1'])
}

async function box(target: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const bounds = await target.boundingBox()
  if (bounds === null) throw new Error(`no layout box for ${String(target)}`)
  return bounds
}

const COPY = {
  'zh-CN': {
    hotAvailable: '下载热更新', coreAvailable: '新版本', retry: '重试更新', hotReady: '立即应用', coreReady: '安装并重启', waiting: '待更新',
    downloadFailed: '下载更新失败，请重试。', waitingFor: '等待空闲：2 个 Agent、1 个后台任务',
    collapse: '收起侧边栏', expand: '打开侧边栏', panel: '版本与更新', hot: '热更新', core: '核心更新',
    check: '检查更新', download: '下载', autoDownload: '自动下载', autoApply: '空闲时自动应用', autoInstall: '空闲时自动安装',
    idle: '空闲条件', quiet: '全部任务结束后', safePoint: 'Agent 完成当前步骤后', away: '离开电脑后', awayTime: '无操作时长', halfHour: '30 分钟',
  },
  'en-US': {
    hotAvailable: 'Download hot update', coreAvailable: 'Update', retry: 'Retry update', hotReady: 'Apply now', coreReady: 'Install and Restart',
    waiting: 'Update pending',
    downloadFailed: 'Could not download the update. Please try again.', waitingFor: 'Waiting for idle: 2 agents, 1 background task',
    collapse: 'Collapse sidebar', expand: 'Open sidebar', panel: 'Version and updates', hot: 'Hot update', core: 'Core update',
    check: 'Check for updates', download: 'Download', autoDownload: 'Download automatically',
    autoApply: 'Apply automatically when idle', autoInstall: 'Install automatically when idle',
    idle: 'Idle condition', quiet: 'Nothing is running', safePoint: 'Agents finish their current step', away: 'You step away',
    awayTime: 'Time without input', halfHour: '30 minutes',
  },
} as const

describe('web e2e: Desktop update workspace chrome', () => {
  it.each(['zh-CN', 'en-US'] as const)('renders both update kinds and routes explicit actions in %s', async (locale) => {
    const copy = COPY[locale]
    const scaffold = await launchWebScaffold({})
    try {
      const browser = await chromium.launch()
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale })
        await installCarrier(page)
        const tripwire = watchConsole(page)
        const evidence = await evidenceDirectory(`workspace-updates-${locale}`)
        try {
          await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
          await page.waitForSelector('[class*="frame"]')
          await expect.poll(() => listenerCount(page)).toBe(1)
          const button = (name: string) => page.getByRole('button', { name, exact: true })

          // The carrier exposes semantic states; Web copy follows its own locale.
          await publish(page, present({ core: { phase: 'available', version: CORE_VERSION } }))
          const update = button(copy.coreAvailable)
          await update.waitFor()
          expect(await calls(page)).toMatchObject({ runtime: 0, core: 0 })
          const geometry = await box(update)
          expect(geometry.x).toBeLessThan(350)
          expect(geometry.y).toBeGreaterThan(650)
          await page.screenshot({ path: join(evidence, 'available.png') })
          await update.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 0, core: 1 })

          // With both kinds available, the sidebar offers the hot update, which keeps the app open.
          await publish(page, present({
            runtime: { phase: 'available', version: HOT_VERSION }, core: { phase: 'available', version: CORE_VERSION },
          }))
          await button(copy.hotAvailable).click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 1, core: 1 })
          expect(await update.count()).toBe(0)

          await publish(page, present({ core: { phase: 'downloading', version: CORE_VERSION, percent: 58.4 } }))
          const downloading = button('58%')
          await downloading.waitFor()
          expect(await downloading.getAttribute('aria-disabled')).toBe('false')
          expect(await downloading.locator('svg').count()).toBe(1)
          await downloading.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 1, core: 2 })
          await page.screenshot({ path: join(evidence, 'downloading.png') })

          await button(copy.collapse).click()
          const toggle = button(copy.expand)
          const badge = toggle.getByRole('img', { name: '58%', exact: true })
          await badge.waitFor()
          await expect.poll(() => downloading.count()).toBe(0)
          expect(await page.getByRole('img', { name: '58%', exact: true }).count()).toBe(1)
          const updateBackground = await badge.evaluate(element => getComputedStyle(element).backgroundColor)
          await page.screenshot({ path: join(evidence, 'collapsed.png') })

          await publish(page, present({ core: { phase: 'error', version: CORE_VERSION, failedOperation: 'download', message: 'HTTP 503' } }))
          const errorBadge = toggle.getByRole('img', { name: copy.retry, exact: true })
          await errorBadge.waitFor()
          // A failure keeps the update palette; only the label distinguishes it.
          const failedBackground = await errorBadge.evaluate(element => getComputedStyle(element).backgroundColor)
          expect(failedBackground).toBe(updateBackground)
          await errorBadge.hover()
          const failure = page.getByRole('tooltip').filter({ hasText: copy.downloadFailed })
          await visibleTooltip(failure)
          await page.screenshot({ path: join(evidence, 'collapsed-error.png') })
          await toggle.click()
          const retry = button(copy.retry)
          await retry.waitFor()
          await expect.poll(() => errorBadge.count()).toBe(0)
          // The expanding ancestor can move the button after hover's element-only stability check.
          await retry.evaluate(async (element) => {
            const movements = document.getAnimations().filter(animation => animation.effect instanceof KeyframeEffect
              && animation.effect.target instanceof Element && animation.effect.target.contains(element)
              && animation.effect.getComputedTiming().endTime !== Infinity)
            await Promise.all(movements.map(animation => animation.finished))
          })
          await retry.hover()
          await visibleTooltip(failure)
          await page.screenshot({ path: join(evidence, 'retry.png') })
          await retry.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 1, core: 3 })

          await publish(page, present({ core: { phase: 'ready', version: CORE_VERSION } }))
          const ready = button(copy.coreReady)
          await ready.waitFor()
          expect(await ready.getAttribute('aria-disabled')).toBe('false')
          expect(await calls(page)).toMatchObject({ runtime: 1, core: 3 })
          await page.screenshot({ path: join(evidence, 'ready.png') })
          await ready.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 1, core: 4 })
          await publish(page, present({ runtime: { phase: 'ready', version: HOT_VERSION } }))
          await button(copy.hotReady).click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 2, core: 4 })

          await page.mouse.move(640, 400)
          await publish(page, HOT_WAITING)
          const waiting = button(copy.waiting)
          await waiting.hover()
          await visibleTooltip(page.getByRole('tooltip').filter({ hasText: copy.waitingFor }))
          await page.screenshot({ path: join(evidence, 'pending.png') })
          await waiting.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 3, core: 4 })

          await publish(page, present({ preferences: { runtimePolicy: 'automatic' } }))
          await openSettings(page, locale === 'zh-CN' ? 'zh' : 'en')
          const panel = page.getByRole('region', { name: copy.panel })
          const hot = panel.getByRole('group', { name: copy.hot, exact: true })
          const core = panel.getByRole('group', { name: copy.core, exact: true })
          const hotDownload = hot.getByRole('switch', { name: copy.autoDownload })
          const hotApply = hot.getByRole('switch', { name: copy.autoApply })
          const coreDownload = core.getByRole('switch', { name: copy.autoDownload })
          const coreInstall = core.getByRole('switch', { name: copy.autoInstall })
          await hotDownload.scrollIntoViewIfNeeded()
          expect(await hotDownload.isChecked()).toBe(true)
          expect(await hotApply.isChecked()).toBe(true)
          expect(await coreDownload.isChecked()).toBe(false)
          expect(await coreInstall.isDisabled()).toBe(true)
          await page.screenshot({ path: join(evidence, 'update-settings.png') })
          await hot.getByRole('button', { name: copy.check, exact: true }).click()
          await expect.poll(async () => (await calls(page)).checks).toBe(1)

          // Each kind owns its policy: changing one leaves the other as it was.
          await coreDownload.click()
          await expect.poll(() => coreInstall.isEnabled()).toBe(true)
          expect(await coreInstall.isChecked()).toBe(false)
          await coreInstall.click()
          await expect.poll(() => coreInstall.isChecked()).toBe(true)
          await hotDownload.click()
          await expect.poll(() => hotApply.isDisabled()).toBe(true)
          expect(await hotApply.isChecked()).toBe(false)
          expect(await coreInstall.isChecked()).toBe(true)

          const conditions = panel.getByRole('radiogroup', { name: copy.idle, exact: true })
          const condition = (name: string) => conditions.getByRole('radio', { name, exact: true })
          expect(await conditions.getByRole('radio').count()).toBe(5)
          expect(await condition(copy.quiet).isChecked()).toBe(true)
          await condition(copy.safePoint).click()
          await expect.poll(() => condition(copy.safePoint).isChecked()).toBe(true)
          expect(await condition(copy.quiet).isChecked()).toBe(false)
          await page.screenshot({ path: join(evidence, 'idle-condition.png') })
          await condition(copy.away).click()
          await panel.getByRole('button', { name: copy.awayTime }).click()
          await page.getByRole('menuitem', { name: copy.halfHour, exact: true }).click()
          await expect.poll(async () => (await calls(page)).preferences).toEqual([
            { corePolicy: 'download' }, { corePolicy: 'automatic' }, { runtimePolicy: 'manual' },
            { idle: 'safe-point' }, { idle: 'away' }, { awayMinutes: 30 },
          ])

          await publish(page, present({ runtime: { phase: 'available', version: HOT_VERSION } }))
          const manual = hot.getByRole('button', { name: copy.download, exact: true })
          await page.setViewportSize({ width: 860, height: 700 })
          await manual.scrollIntoViewIfNeeded()
          await page.screenshot({ path: join(evidence, 'manual-download.png') })
          await manual.click()
          await expect.poll(() => calls(page)).toMatchObject({ runtime: 4, core: 4, restarts: 0 })
          expect(tripwire.pageErrors).toEqual([])
          expect(tripwire.warnings).toEqual([])
          expect(await listenerCount(page)).toBe(1)
          await writeFile(join(evidence, 'result.json'), JSON.stringify({ locale, geometry, updateBackground, failedBackground,
            passed: true, calls: await calls(page), carrier: 'substituted', host: 'real Web composition',
            electron: false, installerExecuted: false }, null, 2) + '\n')
          console.log(`Desktop workspace chrome evidence: ${evidence}`)
        } catch (error) {
          await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
          throw error
        }
      } finally { await browser.close() }
    } finally { await scaffold.close() }
  })

  it('offers /restart below the composer and from the command menu while a turn runs', async () => {
    const sidecar = await mkdtemp(join(tmpdir(), 'dsh-web-e2e-desktop-updates-'))
    const marker = join(sidecar, '.hang-ready')
    const override = join(sidecar, 'replay.override.json')
    // The first call reports usage; the second one never answers, so the turn keeps running until it is stopped.
    await writeFile(override, JSON.stringify({ patches: [{ at: 1, entry: { kind: 'hang', readyFile: marker } }] }))
    const scaffold = await launchWebScaffold({
      replayFixture: fileURLToPath(new URL('../../../snapshots/web/turn-tail-actions/session.v3.jsonl', import.meta.url)),
      replayOverride: override,
      compareReplaySession: false,
      paceMs: 1,
    })
    try {
      const browser = await chromium.launch()
      try {
        const page = await newEnglishPage(browser, 800)
        await page.setViewportSize({ width: 1280, height: 800 })
        await installCarrier(page)
        const tripwire = watchConsole(page)
        const evidence = await evidenceDirectory('composer-restart')
        const sessionEvents: SessionEvent[] = []
        scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { sessionEvents.push(event) })
        try {
          await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
          await page.waitForSelector('[class*="frame"]')
          await connectFreshWorkspace(page, scaffold.workspaceCwd)
          const input = page.locator('[data-composer-input]').first()
          const settled = scaffold.whenTurnSettled(120_000)
          await writeComposerDraft(page, input, 'Print alpha')
          await input.press('Enter')
          await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true)

          const dock = page.locator('[data-composer-dock]')
          const usage = dock.getByRole('button', { name: /tok · Cache hit/ })
          const context = dock.getByRole('button', { name: /context/i })
          const hint = dock.getByRole('button', { name: 'Update available, applies when idle · /restart', exact: true })
          await usage.waitFor()
          expect(await dock.getByRole('button', { name: /\/restart/ }).count()).toBe(0)
          await publish(page, HOT_WAITING)
          await hint.waitFor()
          const placed = await box(hint)
          const beforeHint = await box(usage)
          const afterHint = await box(context)
          expect(placed.x).toBeGreaterThan(beforeHint.x + beforeHint.width)
          expect(placed.x + placed.width).toBeLessThan(afterHint.x)
          expect(Math.abs(placed.y + placed.height / 2 - beforeHint.y - beforeHint.height / 2)).toBeLessThan(1)
          expect(placed.height).toBe(beforeHint.height)
          await hint.hover()
          const detail = page.getByRole('tooltip').filter({ hasText: `Hot update: 0.4.0 → ${HOT_VERSION}` })
          await visibleTooltip(detail)
          expect(await detail.innerText()).toContain('Waiting for idle: 2 agents, 1 background task')
          await page.screenshot({ path: join(evidence, 'hint.png') })

          // The command belongs to the page: the running turn stays, and nothing is sent or queued.
          const recorded = sessionEvents.length
          await writeComposerDraft(page, input, '/restart')
          await input.press('Enter')
          await expect.poll(async () => (await calls(page)).restarts).toBe(1)
          await expect.poll(() => input.textContent()).toBe('')
          await writeComposerDraft(page, input, '/res')
          const option = page.getByRole('option', { name: /Restart and update/ })
          await option.waitFor()
          await page.screenshot({ path: join(evidence, 'command-menu.png') })
          await option.click()
          await expect.poll(async () => (await calls(page)).restarts).toBe(2)
          await expect.poll(() => input.textContent()).toBe('')
          await hint.click()
          await expect.poll(async () => (await calls(page)).restarts).toBe(3)
          expect(sessionEvents.slice(recorded)).toEqual([])
          expect(await calls(page)).toMatchObject({ runtime: 0, core: 0 })

          // A narrow window drops the hint before it takes room from the readings beside it.
          await page.setViewportSize({ width: 560, height: 800 })
          await expect.poll(async () => {
            const readings = [await box(usage), await box(context)]
            return readings.every(reading => reading.x >= 0 && reading.x + reading.width <= 560)
          }).toBe(true)
          expect((await box(usage)).width).toBe(beforeHint.width)
          await page.screenshot({ path: join(evidence, 'hint-narrow.png') })
          await page.setViewportSize({ width: 1280, height: 800 })

          await openSettings(page, 'en')
          const settings = page.getByRole('dialog', { name: 'Settings' })
          await settings.getByRole('switch', { name: 'Show updates below the message box' }).click()
          await page.keyboard.press('Escape')
          await expect.poll(() => dock.getByRole('button', { name: /\/restart/ }).count()).toBe(0)

          await page.getByRole('button', { name: 'Stop generating' }).click()
          await settled
          const messages = sessionEvents.filter(event => event.type === 'user/message' && JSON.stringify(event.data).includes('/restart'))
          expect(messages).toEqual([])
          expect(tripwire.pageErrors).toEqual([])
          expect(tripwire.warnings).toEqual([])
          expect(await listenerCount(page)).toBe(1)
          console.log(`Desktop composer hint evidence: ${evidence}`)
        } catch (error) {
          await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined)
          throw error
        }
      } finally { await browser.close() }
    } finally {
      await scaffold.close()
      await rm(sidecar, { recursive: true, force: true })
    }
  }, 120_000)
})
