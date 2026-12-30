/**
 * A deployment's pi-ai provider rows on the assembled Providers page. The profile patch holds a person's
 * providers in the `llm-pi-ai` row's `providers` dict; the home patch adds provider rows, whose keys the
 * deployment supplies through the environment. The page lists the rows' routes, offers no deletion for them, and
 * opens them as pi-ai routes with the config they run with; a typed key is stored for the row, a changed field
 * is refused by the Host, and the person's own providers stay editable beside them. No model is called: every
 * step is settings, credentials, and LLM-directory traffic.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { openProvider, openProviderList, openProviders, providerRow, saveProvider } from './providers-page.ts'
import { saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

// minimax-cn stands for a catalog provider that both files name, so that a developer's own OPENAI or ANTHROPIC
// environment key cannot change what the page shows.
const PROFILE_PATCH = [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      minimax-cn:',
  '        apiKeyEnv: MINIMAX_CN_API_KEY',
  '      my-proxy:',
  '        displayName: My Proxy',
  '        api: openai-completions',
  '        baseURL: https://my-proxy.example/v1',
  '        models:',
  '          - id: my-model',
  '',
].join('\n')

const HOME_PATCH = [
  '- insert:',
  '    - id: llm-pi-ai-dsh-hub-minimax-cn',
  "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
  '      config:',
  '        provider: minimax-cn',
  '        apiKeyEnv: HUB_MINIMAX_CN_API_KEY',
  '    - id: llm-pi-ai-dsh-hub-team-gateway',
  "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
  '      config:',
  '        provider: team-gateway',
  '        displayName: Team Gateway',
  '        apiKeyEnv: HUB_TEAM_GATEWAY_API_KEY',
  '        api: openai-completions',
  '        baseURL: https://hub.example/v1',
  '        models:',
  '          - id: team-model',
  '',
].join('\n')

describe('web e2e: Providers page beside a deployment\'s provider rows', () => {
  let home: string
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let providers: Locator
  let tripwire: ReturnType<typeof watchConsole>
  const profilePatchPath = (): string => join(home, 'profiles', 'scaffold', 'cordis.patch.yml')
  const homePatchPath = (): string => join(home, 'cordis.patch.yml')
  /** Whether the shown provider's menu offers to delete it. */
  const offersDeletion = async (): Promise<boolean> => {
    await providers.getByRole('button', { name: '更多操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '模型配置指南', exact: true }).waitFor()
    const offered = await page.getByRole('menuitem', { name: '删除供应商', exact: true }).count() === 1
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({ state: 'detached' })
    return offered
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-models-deployment-'))
    await mkdir(join(home, 'profiles', 'scaffold'), { recursive: true })
    await writeFile(profilePatchPath(), PROFILE_PATCH)
    await writeFile(homePatchPath(), HOME_PATCH)
    vi.stubEnv('HUB_MINIMAX_CN_API_KEY', 'models-deployment-test-key')
    vi.stubEnv('HUB_TEAM_GATEWAY_API_KEY', 'models-deployment-test-key')
    scaffold = await launchWebScaffold({ harnessHome: home })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    providers = await openProviders(page)
    await providerRow(providers, 'Team Gateway').waitFor()
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    try {
      await browser?.close()
    } finally {
      try {
        await scaffold?.close()
      } finally {
        if (home !== undefined) await rm(home, { recursive: true, force: true })
      }
    }
  })

  it('lists the deployment\'s providers, offers no deletion for them, and opens them with the config they run with', async () => {
    onTestFailed(() => saveFailureShot(page, 'models-settings-deployment'))
    // A provider row is the deployment's; the person's own provider can be deleted.
    for (const [provider, deletable] of [['MiniMax CN', false], ['My Proxy', true], ['Team Gateway', false]] as const) {
      await openProvider(providers, provider)
      expect(await offersDeletion(), provider).toBe(deletable)
      if (provider !== 'Team Gateway') await openProviderList(providers)
    }

    // The row's form is a pi-ai profile, so its page is a pi-ai provider's, filled from the home patch.
    await providers.getByText('已检测到环境变量（HUB_TEAM_GATEWAY_API_KEY）', { exact: true }).waitFor()
    await providers.getByRole('button', { name: '模型选项 1', exact: true }).click()
    expect(await providers.getByLabel('显示名称', { exact: true }).first().getAttribute('placeholder')).toBe('Team Gateway')
    expect(await providers.getByLabel('API 地址', { exact: true }).getAttribute('placeholder')).toBe('https://hub.example/v1')
    expect(await providers.getByLabel('API 协议', { exact: true }).inputValue()).toBe('openai-completions')
    expect(await providers.getByLabel('模型 ID 1', { exact: true }).inputValue()).toBe('team-model')
  })

  it('stores a key typed for a deployment\'s provider and leaves both patch files as they are', async () => {
    const profilePatch = await readFile(profilePatchPath(), 'utf8')
    await providers.getByLabel('API 密钥', { exact: true }).fill('sk-e2e-team-gateway')
    await saveProvider(providers)
    // The key goes to the credential store under the reference the row names; no settings write is made.
    expect(await readFile(join(home, '.credentials.yaml'), 'utf8')).toContain('HUB_TEAM_GATEWAY_API_KEY: sk-e2e-team-gateway')
    expect(await readFile(homePatchPath(), 'utf8')).toBe(HOME_PATCH)
    expect(await readFile(profilePatchPath(), 'utf8')).toBe(profilePatch)
  })

  it('shows the Host\'s refusal when a field of a row that the home patch adds is changed', async () => {
    const profilePatch = await readFile(profilePatchPath(), 'utf8')
    await providers.getByLabel('API 地址', { exact: true }).fill('https://hub.example/v2')
    await providers.getByRole('button', { name: '保存', exact: true }).click()
    await providers.getByText('Configuration for "llm-pi-ai-dsh-hub-team-gateway" is overridden by a home patch or command-line overlay', { exact: true }).waitFor()
    expect(await readFile(homePatchPath(), 'utf8')).toBe(HOME_PATCH)
    expect(await readFile(profilePatchPath(), 'utf8')).toBe(profilePatch)
    await providers.getByRole('button', { name: '取消', exact: true }).click()
    await openProviderList(providers)
  })

  it('refuses a new provider under an ID the deployment uses', async () => {
    await providers.getByRole('button', { name: '添加', exact: true }).click()
    // A shipped provider that either file configures is marked as added.
    await providerRow(providers, 'MiniMax CN').getByRole('img', { name: '已添加' }).waitFor()
    await providers.getByRole('button', { name: /^自定义接口/ }).click()
    await providers.getByRole('textbox', { name: 'Provider ID', exact: true }).fill('team-gateway')
    await providers.getByText('已有供应商使用了这个 ID。', { exact: true }).waitFor()
    await providers.getByRole('button', { name: '取消', exact: true }).click()
    await openProviderList(providers)
  })

  it('edits the person\'s own provider in the dict of the profile patch and leaves the home patch as it is', async () => {
    await openProvider(providers, 'My Proxy')
    await providers.getByLabel('API 地址', { exact: true }).fill('https://my-proxy.example/v2')
    await saveProvider(providers)
    const stored = await readFile(profilePatchPath(), 'utf8')
    expect(stored).toContain('baseURL: https://my-proxy.example/v2')
    // The write stays inside the dict: the profile patch gains no provider row.
    expect(stored).toContain('providers:')
    expect(stored).not.toContain('dsh-llm-pi-ai/provider')
    expect(await readFile(homePatchPath(), 'utf8')).toBe(HOME_PATCH)
    await openProviderList(providers)
    expect(await providerRow(providers, 'Team Gateway').count()).toBe(1)
    expect(tripwire.pageErrors).toEqual([])
  })
})
