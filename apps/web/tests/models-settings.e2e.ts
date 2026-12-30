// Web e2e scenario: the Providers page end to end through the real wire — the
// page of providers to add offers the dormant pi-ai catalog and a form for a
// custom endpoint, a blank key saves a reference-free profile for
// provider-native auth, and typing an API key later stores it write-only under
// the derived reference (`MINIMAX_CN_API_KEY`) while the settings document
// records only that reference. Each saved provider is listed after route
// topology invalidation without presenting liveness as provider status. A
// provider's page writes its curated fields — the endpoint, the retry policy,
// and a declared route's own name and protocol — and the model list writes the
// reasoning levels of its models, as merge patches against the stored profile.
// Zero model calls: configuration is pure settings/credentials/llm-domain
// traffic, so there is no fixture and a stray stream would fail loud because
// the adapter registry is empty. The provider under test is minimax-cn so a
// developer's real ANTHROPIC/OPENAI environment keys can never shadow the
// derived reference. The deletion dialog distinguishes a reference-free profile
// from a page-managed key before the credential and settings unsets reach the
// wire.
import { assertModelInputLayout } from './model-input-layout.ts'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Browser, Locator, Page, Request, Route } from 'playwright'
import { chromium, webkit } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import {
  openProvider, openProviderList, openProviders, openShippedProvider, providerRow, PROVIDERS_PAGE, saveProvider, waitForSaved,
} from './providers-page.ts'
import { ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/models-settings', import.meta.url))
const EMPTY_EXPECTED = join(SNAPSHOT_DIR, 'empty.expected.md')
const GALLERY_EXPECTED = join(SNAPSHOT_DIR, 'gallery.expected.md')
const NEW_EXPECTED = join(SNAPSHOT_DIR, 'new.expected.md')
const NATIVE_KEYLESS_EXPECTED = join(SNAPSHOT_DIR, 'native-keyless.expected.md')
const CONFIGURED_EXPECTED = join(SNAPSHOT_DIR, 'configured.expected.md')
const DECLARED_EXPECTED = join(SNAPSHOT_DIR, 'declared.expected.md')
const DECLARED_EDIT_EXPECTED = join(SNAPSHOT_DIR, 'declared-edit.expected.md')
const MODEL_PICKER_EXPECTED = join(SNAPSHOT_DIR, 'model-picker.expected.md')
const NATIVE_DELETE_EXPECTED = join(SNAPSHOT_DIR, 'native-delete.expected.md')
const DELETE_EXPECTED = join(SNAPSHOT_DIR, 'delete.expected.md')
const MODE = webSnapshotMode()

/** Name under which the page shows the `minimax-cn` route. */
const MINIMAX = 'MiniMax CN'

describe('web e2e: Providers page configures a dormant provider', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let providers: Locator
  let tripwire: ReturnType<typeof watchConsole>
  const patchPath = (): string => join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml')

  /** Leave a provider's page and open it again, which reads its stored values anew. */
  const reopen = async (name: string): Promise<void> => {
    await openProviderList(providers)
    await openProvider(providers, name)
  }

  beforeAll(async () => {
    vi.stubEnv('OPENAI_API_KEY', 'models-settings-test-key')
    scaffold = await launchWebScaffold({})
    browser = await chromium.launch()
    // The scenario asserts the shipped Chinese copy, so the browser asks for it.
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    await page.addInitScript(() => {
      const events = { received: 0, handled: 0 }
      Reflect.set(window, '__DSH_MODELS_ADAPTER_EVENTS__', events)
      const NativeWebSocket = window.WebSocket
      window.WebSocket = class extends NativeWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols)
          this.addEventListener('message', (event: MessageEvent<unknown>) => {
            if (typeof event.data !== 'string') return
            const frame: unknown = JSON.parse(event.data)
            if (typeof frame !== 'object' || frame === null || !('type' in frame) || frame.type !== 'item' || !('value' in frame)) return
            const value = frame.value
            if (typeof value !== 'object' || value === null || !('type' in value) || value.type !== 'emit' || !('event' in value) || value.event !== 'llm/adapters-updated') return
            const received = ++events.received
            // The Gateway starts notification handlers before this acknowledgement task.
            const channel = new MessageChannel()
            channel.port1.onmessage = () => {
              events.handled = Math.max(events.handled, received)
              channel.port1.close()
              channel.port2.close()
            }
            channel.port2.postMessage(undefined)
          })
        }
      }
    })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    providers = await openProviders(page)
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await browser?.close()
    await scaffold?.close()
  })

  it('rejects layout checks without an explicit viewport before resizing the page', async () => {
    const context = await browser.newContext({ viewport: null })
    try {
      const unsized = await context.newPage()
      await expect(assertModelInputLayout(unsized, unsized.locator('body')))
        .rejects.toThrow('Model input layout checks require an explicit viewport')
      expect(unsized.viewportSize()).toBeNull()
    } finally {
      await context.close()
    }
  })

  it('offers every shipped provider and a custom endpoint', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-empty'))
    await compareOrRefreshGolden(EMPTY_EXPECTED, await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
    // The dormant pi-ai adapter contributes its whole installed catalog.
    await providers.getByRole('button', { name: '添加供应商', exact: true }).click()
    await expect.poll(async () => providers.getByRole('listitem').count(), { timeout: 10_000 }).toBeGreaterThan(30)
    await compareOrRefreshGolden(GALLERY_EXPECTED, await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
    await openProviderList(providers)

    await openShippedProvider(providers, 'openai-codex')
    expect(await providers.getByRole('textbox', { name: 'API 密钥', exact: true }).count()).toBe(0)
    expect(await providers.getByRole('button', { name: '认证说明', exact: true }).count()).toBe(0)
    expect(await providers.textContent()).not.toMatch(/oauth/i)
    await compareOrRefreshGolden(NATIVE_KEYLESS_EXPECTED, await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
    // Giving the provider up returns to the providers that can be added.
    await providers.getByRole('button', { name: '取消', exact: true }).click()
    await providers.getByRole('heading', { name: '添加供应商', exact: true }).waitFor()
    await openProviderList(providers)

    await openShippedProvider(providers, 'minimax-cn')
    await providers.getByRole('textbox', { name: 'API 密钥', exact: true }).waitFor({ timeout: 10_000 })
    await compareOrRefreshGolden(NEW_EXPECTED, await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
  }, 60_000)

  it('refuses a key no HTTP header can carry before anything is written', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-illegal-key'))
    const key = providers.getByLabel('API 密钥')
    const add = providers.getByRole('button', { name: '添加', exact: true })

    // A key no HTTP header can carry would save cleanly and fail the first
    // turn with a ByteString TypeError; the form names the offending field
    // instead.
    await key.fill('sk-\u{1F600}minimax')
    expect(await key.getAttribute('type')).toBe('password')
    await providers.getByRole('button', { name: '显示密钥', exact: true }).click()
    expect(await key.getAttribute('type')).toBe('text')
    await providers.getByRole('button', { name: '隐藏密钥', exact: true }).click()
    expect(await key.getAttribute('type')).toBe('password')
    await providers.getByText('该 API 密钥格式错误，请检查。').waitFor({ timeout: 10_000 })
    // The provider is not added: the keyboard moves to the marked field and nothing is written.
    const before = await readFile(patchPath(), 'utf8')
    await add.click()
    await expect.poll(() => key.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true)
    expect(await key.getAttribute('aria-invalid')).toBe('true')
    expect(await readFile(patchPath(), 'utf8')).toBe(before)

    // Clearing it lifts the refusal: an empty field means "keep what is stored",
    // or editing any other setting would demand the key.
    await key.fill('')
    expect(await key.getAttribute('aria-invalid')).toBe('false')
    expect(await providers.getByText('该 API 密钥格式错误，请检查。').count()).toBe(0)
  }, 60_000)

  it('saves a blank key as a reference-free provider-native profile', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-native-auth'))
    await providers.getByRole('button', { name: '添加', exact: true }).click()
    await page.getByText(`已添加 ${MINIMAX}`, { exact: true }).waitFor({ timeout: 10_000 })
    const document = await readFile(patchPath(), 'utf8')
    expect(document).toContain('minimax-cn: {}')
    expect(document).not.toContain('MINIMAX_CN_API_KEY')
    await openProviderList(providers)
    await providerRow(providers, MINIMAX).waitFor()
    expect(await providers.getByText('API 密钥已配置', { exact: true }).count()).toBe(0)
    expect(await providers.getByText('未配置 API 密钥', { exact: true }).count()).toBe(0)
  }, 60_000)

  it('describes reference-free deletion without claiming a credential exists', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-native-delete'))
    await openProvider(providers, MINIMAX)
    await providers.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '删除供应商', exact: true }).click()
    const deleteDialog = page.getByRole('dialog', { name: `删除 ${MINIMAX} (minimax-cn)？` })
    await deleteDialog.waitFor({ timeout: 10_000 })
    const snapshot = await captureStableAria(
      page,
      `[role="dialog"][aria-label="删除 ${MINIMAX} (minimax-cn)？"]`,
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(NATIVE_DELETE_EXPECTED, snapshot, MODE)
    await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
  }, 60_000)

  it('stores the key under the derived reference and keeps the route live', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-add'))
    await providers.getByRole('textbox', { name: 'API 密钥', exact: true }).fill('sk-e2e-minimax')
    await saveProvider(providers)
    await page.getByText('已保存，下一次请求起生效', { exact: true }).waitFor({ timeout: 10_000 })
    // The profile lands in cordis.patch.yml with only the derived reference, the
    // key value lands in the harness home's .credentials.yaml, the dormant route
    // registers, and the topology frame brings the masked key to the page.
    await providers.getByText('•'.repeat('sk-e2e-minimax'.length), { exact: true }).waitFor({ timeout: 10_000 })
    expect(await providers.getByRole('textbox', { name: 'API 密钥', exact: true }).count()).toBe(0)
    const document = await readFile(patchPath(), 'utf8')
    expect(document).toContain('minimax-cn:')
    expect(document).toContain('apiKeyEnv: MINIMAX_CN_API_KEY')
    expect(document).not.toContain('sk-e2e-minimax')
    const credentialFile = join(scaffold.harnessHome, '.credentials.yaml')
    await expect.poll(
      async () => readFile(credentialFile, 'utf8').catch(() => ''),
      { timeout: 10_000 },
    ).toContain('MINIMAX_CN_API_KEY: sk-e2e-minimax')
    expect(await page.content()).not.toContain('sk-e2e-minimax')
  }, 60_000)

  it('applies an endpoint and a retry policy as a merge patch', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-customized'))
    expect(await providers.textContent()).not.toMatch(/oauth/i)
    const url = providers.getByLabel('API 地址')
    await url.waitFor({ timeout: 10_000 })
    await url.fill('https://gateway.minimax.example/v1')
    await providers.getByRole('button', { name: '重试策略', exact: true }).click()
    await providers.getByRole('combobox', { name: '重试策略', exact: true }).selectOption('normal')
    await providers.getByLabel('最大重试次数', { exact: true }).fill('3')
    await saveProvider(providers)
    // The write merged into the stored profile beside the reference.
    const document = await readFile(patchPath(), 'utf8')
    expect(document).toContain('baseURL: https://gateway.minimax.example/v1')
    expect(document).toContain('apiKeyEnv: MINIMAX_CN_API_KEY')
    expect(document).toMatch(/retryPolicy:\n\s+mode: normal\n\s+maxRetries: 3\n/u)
    await openProviderList(providers)
    await providerRow(providers, MINIMAX).getByText('gateway.minimax.example').waitFor()
    await compareOrRefreshGolden(CONFIGURED_EXPECTED, await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('filters the discovered model catalog and deselects only visible candidates', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-picker'))
    await openProvider(providers, MINIMAX)
    await providers.getByRole('button', { name: '获取可用模型' }).click()

    const picker = page.getByRole('dialog', { name: '选择模型' })
    await picker.waitFor({ timeout: 10_000 })
    const boxes = picker.getByRole('checkbox')
    const count = await boxes.count()
    expect(count).toBeGreaterThan(0)
    expect(await boxes.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).checked))).toEqual(
      Array.from({ length: count }, () => true),
    )

    const search = picker.getByRole('searchbox', { name: '搜索模型' })
    await search.fill('M2.7-highspeed')
    await expect.poll(async () => boxes.count()).toBe(1)
    await picker.getByRole('button', { name: '取消全选' }).click()
    expect(await boxes.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).checked))).toEqual(
      [false],
    )

    await search.fill('')
    await expect.poll(async () => boxes.count()).toBe(count)
    const restored = await boxes.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).checked))
    expect(restored.filter(checked => !checked)).toHaveLength(1)
    expect(await picker.getByRole('checkbox', { name: 'MiniMax-M2.7-highspeed', exact: true }).isChecked()).toBe(false)
    await picker.getByRole('button', { name: '全选' }).waitFor()
    await picker.getByRole('button', { name: '全选' }).click()
    const snapshot = await captureStableAria(
      page,
      '[role="dialog"][aria-label="选择模型"]',
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(MODEL_PICKER_EXPECTED, snapshot, MODE)

    expect(await boxes.evaluateAll(nodes => nodes.map(node => (node as HTMLInputElement).checked))).toEqual(
      Array.from({ length: count }, () => true),
    )
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await picker.waitFor({ state: 'detached' })
    await openProviderList(providers)
  }, 60_000)

  it('declares a route the adapter does not ship', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-declare'))
    await providers.getByRole('button', { name: '添加', exact: true }).click()
    await providers.getByRole('button', { name: /^自定义接口/ }).click()
    await providers.getByRole('heading', { name: '自定义接口', exact: true }).waitFor()
    // A refused create writes nothing and marks each unmet requirement where it is.
    const before = await readFile(patchPath(), 'utf8')
    await providers.getByRole('button', { name: '创建供应商', exact: true }).click()
    const routeId = providers.getByLabel('Provider ID')
    await expect.poll(() => routeId.evaluate(element => element === element.ownerDocument.activeElement)).toBe(true)
    expect(await providers.locator('[aria-invalid="true"]').evaluateAll(fields => fields.map(field => field.getAttribute('aria-label'))))
      .toEqual(['Provider ID', 'API 地址'])
    await providers.getByText('自定义供应商至少需要一个模型。', { exact: true }).waitFor()
    expect(await readFile(patchPath(), 'utf8')).toBe(before)
    await routeId.fill('acme-gateway')
    expect(await routeId.getAttribute('aria-invalid')).toBe('false')
    await providers.getByLabel('显示名称').fill('Acme Gateway')
    await providers.getByLabel('API 地址').fill('https://gateway.acme.example/v1')
    // No provider-scoped reasoning control: effort is a per-model capability
    // and the models under one provider disagree about it, so each model row
    // declares its own levels instead.
    expect(await providers.getByLabel('推理强度').count()).toBe(0)
    await providers.getByRole('button', { name: '添加模型', exact: true }).click()
    await providers.getByLabel('模型 ID 1').fill('acme-large')
    // An added row starts unfolded.
    expect(await providers.getByRole('button', { name: '模型选项 1' }).getAttribute('aria-expanded')).toBe('true')
    const fieldLeft = async (name: string) => providers.getByLabel(name, { exact: true })
      .evaluate(element => element.getBoundingClientRect().left)
    expect(await fieldLeft('上下文窗口 1')).toBe(await fieldLeft('模型 ID 1'))
    expect(await fieldLeft('最大输出 token 数 1')).toBe(await fieldLeft('显示名称 1'))
    expect(await providers.getByLabel('上下文窗口 1').getAttribute('placeholder')).toBe('1M')
    expect(await providers.getByLabel('最大输出 token 数 1').getAttribute('placeholder')).toBe('128K')
    expect(await providers.getByRole('group', { name: '输入类型 1' }).getByRole('checkbox', { name: '图片' }).isChecked()).toBe(false)
    await providers.getByRole('group', { name: '输入类型 1' }).getByRole('checkbox', { name: '图片' }).check()
    // Custom seeds low, medium, and high rows; this route serves no medium.
    const reasoning = providers.getByRole('group', { name: '推理等级 1' })
    await reasoning.getByRole('tab', { name: '自定义' }).click()
    await reasoning.getByRole('button', { name: '删除档位 medium', exact: true }).click()
    // Off carries the value this gateway takes to turn reasoning off.
    await reasoning.getByRole('button', { name: '添加档位', exact: true }).click()
    await reasoning.getByRole('combobox', { name: '档位 3' }).selectOption('off')
    await reasoning.getByLabel('off API 参数值').fill('none')
    await providers.getByRole('button', { name: '创建供应商', exact: true }).click()

    // The new provider's page opens once the directory lists it.
    await providers.getByRole('heading', { level: 1, name: 'Acme Gateway', exact: true }).waitFor({ timeout: 10_000 })
    const document = await readFile(patchPath(), 'utf8')
    expect(document).toContain('acme-gateway:')
    expect(document).toContain('reasoningEfforts:')
    expect(document).toContain('off: none')
    await expect(scaffold.ctx.llm.resolveModelInfo('acme-gateway', 'acme-large')).resolves.toMatchObject({
      context: { contextWindow: 1_000_000 },
      inputModalities: ['text', 'image'],
      reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    })

    // The tag follows the adapter's installed catalog: this route is in no
    // catalog, while minimax-cn is — even though both now have profiles.
    await openProviderList(providers)
    await expect.poll(async () => providerRow(providers, 'Acme Gateway').getByText('自定义').count(), { timeout: 10_000 }).toBe(1)
    expect(await providerRow(providers, MINIMAX).getByText('自定义').count()).toBe(0)

    const snapshot = await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd)
    await compareOrRefreshGolden(DECLARED_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('reopens the name and protocol a declared route was created with', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-declared-identity'))
    await openProvider(providers, 'Acme Gateway')
    // The create form asked this route for a name and a protocol because
    // nothing can default them; its page reaches the same two fields rather
    // than sending the user to cordis.patch.yml for what only this route names.
    const protocol = providers.getByLabel('API 协议')
    await protocol.waitFor({ timeout: 10_000 })
    expect(await protocol.inputValue()).toBe('openai-completions')
    const name = providers.getByLabel('显示名称', { exact: true })
    expect(await name.inputValue()).toBe('Acme Gateway')
    await providers.getByRole('button', { name: '模型选项 1' }).click()
    expect(await providers.getByRole('group', { name: '输入类型 1' }).getByRole('checkbox', { name: '图片' }).isChecked()).toBe(true)
    // The stored levels come back as rows beside the values they send.
    const reasoning = providers.getByRole('group', { name: '推理等级 1' })
    expect(await reasoning.getByRole('combobox').evaluateAll(selects => selects.map(select => (select as HTMLSelectElement).value)))
      .toEqual(['low', 'high', 'off'])
    expect(await reasoning.getByLabel('high API 参数值').inputValue()).toBe('high')
    expect(await reasoning.getByLabel('off API 参数值').inputValue()).toBe('none')
    await assertModelInputLayout(page, providers)
    const snapshot = await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd)
    await compareOrRefreshGolden(DECLARED_EDIT_EXPECTED, snapshot, MODE)

    await protocol.selectOption('anthropic-messages')
    await name.fill('Acme 网关')
    await providers.getByRole('group', { name: '输入类型 1' }).getByRole('checkbox', { name: '图片' }).uncheck()
    // A gateway with its own spelling for the top level.
    await reasoning.getByLabel('high API 参数值').fill('deep')
    await saveProvider(providers)
    // The adapter re-resolved the route under the new protocol and re-registered
    // it under the new name: an unserviceable profile would have been refused
    // at the write instead, and a rename that did not re-register would leave
    // the old name in the page's title.
    await providers.getByRole('heading', { level: 1, name: 'Acme 网关', exact: true }).waitFor({ timeout: 10_000 })
    const document = await readFile(patchPath(), 'utf8')
    expect(document).toContain('api: anthropic-messages')
    expect(document).toContain('displayName: Acme 网关')
    expect(document).toContain('high: deep')
    // The level keeps its id and name; only its wire spelling changed.
    await expect(scaffold.ctx.llm.resolveModelInfo('acme-gateway', 'acme-large')).resolves.toMatchObject({
      inputModalities: ['text'],
      reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high', name: 'High' }] },
    })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('saves image-only input and offers deletion once the saved values are read back', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-input-types'))
    await reopen('Acme 网关')
    await providers.getByRole('button', { name: '模型选项 1' }).click()
    expect(await providers.getByRole('group', { name: '输入类型 1' }).getByRole('checkbox', { name: '图片' }).isChecked()).toBe(false)
    const inputs = providers.getByRole('group', { name: '输入类型 1' })
    expect(await inputs.getByRole('checkbox', { name: '文本' }).isChecked()).toBe(true)
    expect(await inputs.getByRole('checkbox', { name: '文本' }).isDisabled()).toBe(true)
    await inputs.getByRole('checkbox', { name: '图片' }).check()
    await inputs.getByRole('checkbox', { name: '文本' }).uncheck()
    const reads: { request: Request; release: () => void }[] = []
    const firstStarted = Promise.withResolvers<undefined>()
    let nextStarted: PromiseWithResolvers<undefined> | undefined
    let released = false
    const releaseAll = (): void => { released = true; for (const read of reads) read.release() }
    const intercept = async (route: Route): Promise<void> => {
      const body: unknown = route.request().postDataJSON()
      const payload = typeof body === 'object' && body !== null && 'payload' in body ? body.payload : undefined
      const args = typeof payload === 'object' && payload !== null && 'args' in payload ? payload.args : undefined
      const refs = typeof args === 'object' && args !== null ? Object.values(args).find(Array.isArray) : undefined
      // The page joins multiple references; the editor previews only its own reference.
      if (Array.isArray(refs) && refs.length > 1 && !released) {
        const gate = Promise.withResolvers<undefined>()
        reads.push({ request: route.request(), release: () => { gate.resolve(undefined) } })
        firstStarted.resolve(undefined)
        nextStarted?.resolve(undefined)
        await gate.promise
      }
      await route.continue()
    }
    await page.route('**/api/credentials/describe', intercept)
    try {
      await saveProvider(providers)
      await expect(scaffold.ctx.llm.resolveModelInfo('acme-gateway', 'acme-large')).resolves.toMatchObject({
        inputModalities: ['image'],
      })
      await firstStarted.promise
      const obsolete = [...reads]
      const receivedBefore = await page.evaluate(() => {
        const events: unknown = Reflect.get(window, '__DSH_MODELS_ADAPTER_EVENTS__')
        if (typeof events !== 'object' || events === null || !('received' in events) || typeof events.received !== 'number') throw new Error('Missing adapter event observer')
        return events.received
      })
      nextStarted = Promise.withResolvers<undefined>()
      const successorHandled = page.waitForFunction((received) => {
        const events: unknown = Reflect.get(window, '__DSH_MODELS_ADAPTER_EVENTS__')
        return typeof events === 'object' && events !== null && 'handled' in events && typeof events.handled === 'number' && events.handled > received
      }, receivedBefore)
      scaffold.ctx.emit('llm/adapters-updated')
      await successorHandled
      await nextStarted.promise
      const oldResponses = obsolete.map(read => page.waitForResponse(response => response.request() === read.request))
      for (const read of obsolete) read.release()
      await Promise.all(oldResponses.map(async (response) => { await (await response).finished() }))
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) })))
      // The page still shows the values it had before the save, so it cannot yet name the keys a deletion removes.
      const actions = providers.getByRole('button', { name: '更多操作', exact: true })
      const deletion = page.getByRole('menuitem', { name: '删除供应商', exact: true })
      await actions.click()
      expect(await deletion.isDisabled()).toBe(true)
      releaseAll()
      await expect.poll(() => deletion.isDisabled(), { timeout: 10_000 }).toBe(false)
      await page.keyboard.press('Escape')
      await deletion.waitFor({ state: 'detached' })
      await reopen('Acme 网关')
      await providers.getByRole('button', { name: '模型选项 1' }).click()
      expect(await inputs.getByRole('checkbox', { name: '图片' }).isChecked()).toBe(true)
      expect(await inputs.getByRole('checkbox', { name: '文本' }).isChecked()).toBe(false)
      expect(await inputs.getByRole('checkbox', { name: '图片' }).isDisabled()).toBe(true)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'image-only.expected.md'),
        await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
      await openProviderList(providers)
    } finally {
      releaseAll()
      await page.unrouteAll({ behavior: 'wait' })
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('inherits installed vision input and retains it when adopting a discovered model', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-catalog-inputs'))
    await scaffold.ctx.settings.mutate('llm-pi-ai', [{
      op: 'set', path: ['providers', 'openai'],
      value: { models: [{ id: 'gpt-6-astra', name: 'GPT-6 Astra', contextWindow: 272000, maxTokens: 128000 }] },
    }])
    const row = providerRow(providers, 'OpenAI')
    try {
      await openProvider(providers, 'OpenAI')
      await providers.getByRole('button', { name: '模型选项 1' }).click()
      const types = providers.getByRole('group', { name: '输入类型 1' })
      const image = types.getByRole('checkbox', { name: '图片', exact: true })
      await expect.poll(() => image.isChecked()).toBe(true)
      expect(await types.getByRole('checkbox', { name: '文本', exact: true }).isChecked()).toBe(true)
      // A catalog route's rows edit reasoning levels too; Automatic keeps the
      // installed entry's levels, so opening the options stages nothing to save.
      const reasoning = providers.getByRole('group', { name: '推理等级 1' })
      expect(await reasoning.getByRole('tab', { name: '自动' }).getAttribute('aria-selected')).toBe('true')
      const before = await readFile(patchPath(), 'utf8')
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'catalog-inputs.expected.md'),
        await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
      expect(await providers.getByRole('button', { name: '保存', exact: true }).count()).toBe(0)
      expect(await readFile(patchPath(), 'utf8')).toBe(before)

      await expect.poll(() => image.isEnabled()).toBe(true)
      await image.uncheck()
      await saveProvider(providers)
      await expect(scaffold.ctx.llm.resolveModelInfo('openai', 'gpt-6-astra')).resolves.toMatchObject({ inputModalities: ['text'] })
      await reopen('OpenAI')
      await providers.getByRole('button', { name: '模型选项 1' }).click()
      await expect.poll(() => image.isEnabled()).toBe(true)
      expect(await image.isChecked()).toBe(false)

      await providers.getByRole('button', { name: '删除模型 1' }).click()
      await providers.getByRole('button', { name: '获取可用模型' }).click()
      const picker = page.getByRole('dialog', { name: '选择模型' })
      await picker.getByRole('button', { name: '取消全选' }).click()
      await picker.getByRole('searchbox', { name: '搜索模型' }).fill('gpt-6-astra')
      await picker.getByRole('checkbox', { name: 'gpt-6-astra', exact: true }).check()
      await picker.getByRole('button', { name: '更新列表' }).click()
      await providers.getByRole('button', { name: '模型选项 1' }).click()
      expect(await image.isChecked()).toBe(true)
      await saveProvider(providers)
      await expect(scaffold.ctx.llm.resolveModelInfo('openai', 'gpt-6-astra')).resolves.toMatchObject({ inputModalities: ['text', 'image'] })
    } finally {
      await page.getByRole('dialog', { name: '选择模型' }).waitFor({ state: 'detached' })
      await openProviderList(providers)
      await scaffold.ctx.settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', 'openai'] }])
      await row.waitFor({ state: 'detached' })
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('switches a catalog model between Custom, None, and Automatic reasoning', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-catalog-reasoning'))
    await scaffold.ctx.settings.mutate('llm-pi-ai', [{
      op: 'set', path: ['providers', 'openai'], value: { models: [{ id: 'gpt-6-astra', name: 'GPT-6 Astra' }] },
    }])
    const reasoning = providers.getByRole('group', { name: '推理等级 1' })
    const efforts = async (): Promise<string[]> =>
      (await scaffold.ctx.llm.resolveModelInfo('openai', 'gpt-6-astra')).reasoning?.efforts.map(effort => String(effort.id)) ?? []
    const openModelOptions = async (): Promise<void> => {
      await openProvider(providers, 'OpenAI')
      await providers.getByRole('button', { name: '模型选项 1' }).click()
    }
    const saveMode = async (name: string): Promise<void> => {
      await reasoning.getByRole('tab', { name, exact: true }).click()
      await saveProvider(providers)
      await openProviderList(providers)
    }
    try {
      const inherited = await efforts()
      expect(inherited).toContain('max')
      await openModelOptions()
      await reasoning.getByRole('tab', { name: '自动', selected: true }).waitFor()
      await saveMode('自定义')
      expect(await efforts()).toEqual(['low', 'medium', 'high'])

      await openModelOptions()
      await reasoning.getByRole('tab', { name: '自定义', selected: true }).waitFor()
      await saveMode('不推理')
      expect(await efforts()).toEqual([])

      await openModelOptions()
      await reasoning.getByRole('tab', { name: '不推理', selected: true }).waitFor()
      await saveMode('自动')
      expect(await efforts()).toEqual(inherited)
    } finally {
      await scaffold.ctx.settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', 'openai'] }])
      await providerRow(providers, 'OpenAI').waitFor({ state: 'detached' })
    }
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('saves model drag order, discards canceled moves, and preserves the other provider', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-order'))
    const settings = () => scaffold.ctx.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')?.value
    const rows = providers.locator('[data-row-key]')
    // A folded row shows its model ID, then its display name when it has one.
    const rowTexts = () => rows.evaluateAll(rows => rows.map(row => row.textContent))
    await openProvider(providers, 'Acme 网关')
    for (const [position, id] of [[2, 'order-second'], [3, 'order-third']] as const) {
      await providers.getByRole('button', { name: '添加模型', exact: true }).click()
      await providers.getByLabel(`模型 ID ${String(position)}`, { exact: true }).fill(id)
      await providers.getByLabel(`显示名称 ${String(position)}`, { exact: true }).fill(id)
    }
    await saveProvider(providers)
    await reopen('Acme 网关')
    const before = structuredClone(settings())
    const document = await readFile(patchPath(), 'utf8')

    for (const save of [false, true]) {
      // Keep the last insertion gap inside the scrollport before native dragging starts.
      await providers.getByRole('button', { name: '添加模型', exact: true }).scrollIntoViewIfNeeded()
      // A folded row is dragged as a whole, by its text.
      const source = rows.first().getByText('acme-large', { exact: true })
      const target = rows.nth(save ? 2 : 1)
      await source.hover()
      const from = await source.boundingBox()
      if (from === null) throw new Error('Folded model row is not visible')
      await page.mouse.down()
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 3 })
      // Native dragging needs an initial motion; the second hover follows any scroll at the page edge.
      await target.hover()
      const targetBox = await target.boundingBox()
      if (targetBox === null) throw new Error('Model drop target is not visible')
      await target.hover({ position: { x: targetBox.width / 2, y: targetBox.height * 0.75 } })
      const insertion = await target.evaluate((row) => {
        const rect = row.getBoundingClientRect()
        return { x: rect.left + 20, y: rect.bottom + 4 }
      })
      await page.mouse.move(insertion.x, insertion.y, { steps: 3 })
      expect(await providers.locator('[data-drop-target]').evaluate(element => getComputedStyle(element).zIndex)).toBe('1')
      await page.mouse.up()
      await page.locator('body > div[inert][aria-hidden="true"]:has(button[aria-label^="模型选项 "])').waitFor({ state: 'detached' })
      await expect.poll(rowTexts).toEqual(save
        ? ['order-second order-second', 'order-third order-third', 'acme-large']
        : ['order-second order-second', 'acme-large', 'order-third order-third'])
      await expect.poll(() => rows.evaluateAll(rows => rows.flatMap(row => row.getAnimations()).length)).toBe(0)
      expect(await readFile(patchPath(), 'utf8')).toBe(document)
      if (save) {
        await saveProvider(providers)
      } else {
        await providers.getByRole('button', { name: '取消', exact: true }).click()
        await expect.poll(rowTexts).toEqual(['acme-large', 'order-second order-second', 'order-third order-third'])
        expect(settings()).toEqual(before)
      }
    }

    expect(settings()).toMatchObject({ providers: {
      'acme-gateway': { models: [
        { id: 'order-second', name: 'order-second' },
        { id: 'order-third', name: 'order-third' },
        { id: 'acme-large', input: ['image'], reasoningEfforts: { low: 'low', high: 'deep', off: 'none' } },
      ] },
      'minimax-cn': { apiKeyEnv: 'MINIMAX_CN_API_KEY', baseURL: 'https://gateway.minimax.example/v1' },
    } })
    await reopen('Acme 网关')
    expect(await rowTexts()).toEqual(['order-second order-second', 'order-third order-third', 'acme-large'])
    const viewport = page.viewportSize()
    if (viewport === null) throw new Error('Model ordering checks require an explicit viewport')
    try {
      const id = providers.getByRole('textbox', { name: '模型 ID 1', exact: true })
      const name = providers.getByRole('textbox', { name: '显示名称 1', exact: true })
      const toggle = providers.getByRole('button', { name: '模型选项 1', exact: true })
      await toggle.click()
      const desktopId = await id.boundingBox()
      const desktopName = await name.boundingBox()
      if (desktopId === null || desktopName === null) throw new Error('Wide model identity fields are not visible')
      expect(Math.abs(desktopId.y - desktopName.y)).toBeLessThan(1)
      await name.focus()
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await name.evaluate(input => input.ownerDocument.activeElement === input)).toBe(true)
      expect(await name.isVisible()).toBe(true)
      await toggle.click()
      await name.waitFor({ state: 'hidden' })
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'mobile-collapsed.expected.md'),
        await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
      for (const name of ['模型选项 1', '删除模型 1']) {
        const box = await providers.getByRole('button', { name, exact: true }).boundingBox()
        expect(box).not.toBeNull()
        if (box === null) throw new Error(`Model control is not visible: ${name}`)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(390)
      }
      await toggle.click()
      await name.waitFor({ state: 'visible' })
      await name.fill('手机上的完整显示名称')
      await toggle.click()
      await name.waitFor({ state: 'hidden' })
      // The folded row keeps the drafted name; a narrow row shows only the ID.
      expect((await rowTexts())[0]).toBe('order-second 手机上的完整显示名称')
      expect(await rows.first().getByText('手机上的完整显示名称', { exact: true }).isVisible()).toBe(false)
      await toggle.click()
      expect(await name.inputValue()).toBe('手机上的完整显示名称')
      const expandedName = await name.boundingBox()
      // Expanding can scroll the page, so the ID is measured again in the same frame.
      const expandedId = await id.boundingBox()
      if (expandedName === null || expandedId === null) throw new Error('Expanded model fields are not visible')
      expect(expandedName.y).toBeGreaterThanOrEqual(expandedId.y + expandedId.height)
      expect(expandedName.width).toBeGreaterThan(expandedId.width)
      expect(await providers.getByRole('region', { name: '模型', exact: true })
        .evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, 'mobile-expanded.expected.md'),
        await captureStableAria(page, PROVIDERS_PAGE, scaffold.workspaceCwd), MODE)
    } finally {
      await page.setViewportSize(viewport)
    }
    await providers.getByRole('button', { name: '取消', exact: true }).click()
    await openProviderList(providers)
    expect(tripwire.pageErrors).toEqual([])
  })

  it.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
    'keeps mobile model actions, focus and keyboard order in $name', async ({ name: engineName, engine }) => {
      const provider = `review-${engineName.toLowerCase()}`
      let mobileBrowser: Browser | undefined
      try {
        await scaffold.ctx.settings.mutate('llm-pi-ai', [{
          op: 'set', path: ['providers', provider], value: {
            api: 'anthropic-messages', baseURL: 'https://layout.example',
            models: [{ id: 'layout-model', name: '完整显示名称' }, { id: 'next-model', name: '下一模型' }],
          },
        }])
        mobileBrowser = await engine.launch()
        const mobilePage = await mobileBrowser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
        const errors = watchConsole(mobilePage)
        onTestFailed(() => saveFailureShot(mobilePage, `web-e2e-models-mobile-${engineName.toLowerCase()}`))
        await mobilePage.goto(scaffold.authenticatedUrl)
        const mobileProviders = await openProviders(mobilePage)
        await openProvider(mobileProviders, provider)
        const name = mobileProviders.getByRole('textbox', { name: '显示名称 1', exact: true })
        const toggle = mobileProviders.getByRole('button', { name: '模型选项 1', exact: true })
        const nextToggle = mobileProviders.getByRole('button', { name: '模型选项 2', exact: true })
        await toggle.click()
        await assertModelInputLayout(mobilePage, mobileProviders)
        await name.fill('缩窄后继续编辑')
        const input = await name.elementHandle()
        if (input === null) throw new Error('Model name input is missing')
        await mobilePage.setViewportSize({ width: 390, height: 844 })
        expect(await input.evaluate(element => element.isConnected && element.ownerDocument.activeElement === element)).toBe(true)
        await nextToggle.click()
        expect(await nextToggle.getAttribute('aria-expanded')).toBe('true')
        expect(await toggle.getAttribute('aria-expanded')).toBe('true')
        await nextToggle.click()
        await name.fill('手机保存后的名称')
        await saveProvider(mobileProviders)
        expect(scaffold.ctx.settings.describe().find(row => row.ns === 'llm-pi-ai')?.value).toMatchObject({
          providers: { [provider]: { models: [{ id: 'layout-model', name: '手机保存后的名称' }, { id: 'next-model', name: '下一模型' }] } },
        })
        await openProviderList(mobileProviders)
        await openProvider(mobileProviders, provider)
        await name.waitFor({ state: 'hidden' })
        await toggle.focus()
        await mobilePage.keyboard.press('Enter')
        const tab = engine === webkit ? 'Alt+Tab' : 'Tab'
        await mobilePage.keyboard.press(tab)
        expect(await mobileProviders.getByRole('button', { name: '删除模型 1', exact: true })
          .evaluate(button => button.ownerDocument.activeElement === button)).toBe(true)
        await mobilePage.keyboard.press(tab)
        expect(await mobileProviders.getByLabel('上下文窗口 1', { exact: true })
          .evaluate(element => element.ownerDocument.activeElement === element)).toBe(true)
        await name.fill('直接点击收起后保留')
        await toggle.click()
        await name.waitFor({ state: 'hidden' })
        expect(await toggle.getAttribute('aria-expanded')).toBe('false')
        expect(await toggle.evaluate(button => button.ownerDocument.activeElement === button)).toBe(true)
        await toggle.click()
        expect(await name.inputValue()).toBe('直接点击收起后保留')
        const region = mobileProviders.getByRole('region', { name: '模型', exact: true })
        expect(await region.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
        await mobileProviders.getByRole('button', { name: '取消', exact: true }).click()
        expect(errors.pageErrors).toEqual([])

        const touchPage = await mobileBrowser.newPage({
          viewport: { width: 390, height: 844 }, locale: ZH_BROWSER_LOCALE, isMobile: true, hasTouch: true,
        })
        const touchErrors = watchConsole(touchPage)
        await touchPage.goto(scaffold.authenticatedUrl)
        const touchProviders = await openProviders(touchPage)
        await providerRow(touchProviders, provider).getByRole('button').tap()
        const touchToggle = touchProviders.getByRole('button', { name: '模型选项 1', exact: true })
        const touchName = touchProviders.getByRole('textbox', { name: '显示名称 1', exact: true })
        await touchToggle.tap()
        expect(await touchName.evaluate(element => element.ownerDocument.activeElement === element)).toBe(false)
        await touchName.fill('触屏编辑后的名称')
        await touchToggle.tap()
        await touchName.waitFor({ state: 'hidden' })
        expect(await touchToggle.getAttribute('aria-expanded')).toBe('false')
        await touchToggle.tap()
        expect(await touchName.inputValue()).toBe('触屏编辑后的名称')
        await touchName.fill('触屏保存后的名称')
        const touchNext = touchProviders.getByRole('button', { name: '模型选项 2', exact: true })
        await touchNext.tap()
        expect(await touchNext.getAttribute('aria-expanded')).toBe('true')
        await touchProviders.getByRole('button', { name: '保存', exact: true }).tap()
        await waitForSaved(touchProviders)
        expect(scaffold.ctx.settings.describe().find(row => row.ns === 'llm-pi-ai')?.value).toMatchObject({
          providers: { [provider]: { models: [{ id: 'layout-model', name: '触屏保存后的名称' }, { id: 'next-model', name: '下一模型' }] } },
        })
        expect(touchErrors.pageErrors).toEqual([])
      } finally {
        await mobileBrowser?.close()
        await scaffold.ctx.settings.mutate('llm-pi-ai', [{ op: 'unset', path: ['providers', provider] }])
      }
    }, 60_000,
  )

  it('confirms an identified provider deletion before removing its profile and key', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-models-delete'))
    expect(await readFile(patchPath(), 'utf8')).not.toContain('openai:')
    await openProvider(providers, MINIMAX)
    const askToDelete = async (): Promise<void> => {
      await providers.getByRole('button', { name: '更多操作', exact: true }).click()
      await page.getByRole('menuitem', { name: '删除供应商', exact: true }).click()
    }
    await askToDelete()
    const deleteDialog = page.getByRole('dialog', { name: `删除 ${MINIMAX} (minimax-cn)？` })
    await deleteDialog.waitFor({ timeout: 10_000 })
    const snapshot = await captureStableAria(
      page,
      `[role="dialog"][aria-label="删除 ${MINIMAX} (minimax-cn)？"]`,
      scaffold.workspaceCwd,
    )
    await compareOrRefreshGolden(DELETE_EXPECTED, snapshot, MODE)

    await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
    expect(await readFile(patchPath(), 'utf8')).toContain('minimax-cn:')
    await askToDelete()
    await deleteDialog.getByRole('button', { name: `删除 ${MINIMAX} (minimax-cn)`, exact: true }).click()
    await expect.poll(
      async () => readFile(patchPath(), 'utf8'),
      { timeout: 10_000 },
    ).not.toContain('minimax-cn:')
    expect(await readFile(join(scaffold.harnessHome, '.credentials.yaml'), 'utf8'))
      .not.toContain('MINIMAX_CN_API_KEY')
    // The list replaces the page of the deleted provider.
    await deleteDialog.waitFor({ state: 'detached', timeout: 10_000 })
    await providerRow(providers, 'Acme 网关').waitFor()
    expect(await providerRow(providers, MINIMAX).count()).toBe(0)
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('keeps the fixture inventory closed', async () => {
    await assertFixtureInventory(SNAPSHOT_DIR, [
      'configured.expected.md', 'declared-edit.expected.md', 'declared.expected.md',
      'delete.expected.md', 'empty.expected.md', 'gallery.expected.md', 'new.expected.md', 'model-picker.expected.md',
      'native-delete.expected.md', 'native-keyless.expected.md', 'catalog-inputs.expected.md',
      'mobile-collapsed.expected.md', 'mobile-expanded.expected.md',
      'image-only.expected.md',
    ])
  })
})
