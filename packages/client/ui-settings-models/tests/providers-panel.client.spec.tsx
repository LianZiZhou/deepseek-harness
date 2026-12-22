// @vitest-environment jsdom
/** The providers page: rows, one provider's page with its staged save, the add gallery, and navigation between them. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { ProviderMark } from '../src/client/ProviderMark.tsx'
import { providerCategory } from '../src/client/provider-groups.ts'
import { mountPanel, t } from './providers-host.client.tsx'

afterEach(cleanup)

function click(name: string | RegExp): void {
  fireEvent.click(screen.getByRole('button', { name }))
}

/** The text of each configured provider's row, cell by cell. */
function rowTexts(): string[] {
  return screen.getAllByRole('listitem').map(row => row.textContent ?? '')
}

describe('provider rows', () => {
  it('states endpoint, models, cache lifetime, and credential for every configured provider', async () => {
    await mountPanel()
    expect(rowTexts()).toEqual([
      'DeepSeekapi.deepseek.com2 modelsAutomatic cacheEnvironment variable',
      'Anthropicapi.anthropic.com12 modelsCache 5 minutessk-a…4f2a',
      'Googlegenerativelanguage.googleapis.com25 modelsAutomatic cacheAPI key missing',
      'My relayCustomrelay.example1 modelno model answersCache 45 minutesNo key',
    ].map(text => expect.stringContaining(text) as string))
  })

  it('returns the keyboard to the row whose page was left', async () => {
    await mountPanel()
    click(/^Anthropic/)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Anthropic')
    click(en.providers)
    expect(document.activeElement?.textContent).toContain('Anthropic')
  })

  it('reports a failed first read and reads again on request', async () => {
    let failing = true
    await mountPanel({ failRead: () => failing })
    expect(screen.getByText('host is gone')).toBeTruthy()
    failing = false
    click(en.retry)
    await waitFor(() => { expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy() })
  })

  it('keeps the rows it has when a later read fails', async () => {
    let failing = false
    const { controller } = await mountPanel({ failRead: () => failing })
    failing = true
    await act(() => controller.load())
    expect(screen.getByRole('alert').textContent).toContain('host is gone')
    expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy()
  })

  it('reads the directory when it is first shown', async () => {
    await mountPanel({ load: false })
    await waitFor(() => { expect(screen.getByRole('button', { name: /^Anthropic/ })).toBeTruthy() })
  })
})

describe('what the list adds to the rows', () => {
  it('counts the accounts of a provider that has several, and how many of them can answer', async () => {
    await mountPanel({ providers: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', accounts: [
      { id: 'key-2', apiKeyEnv: 'ANTHROPIC_API_KEY_2' }, { id: 'account-2', disabled: true }, { id: 'account-3' },
    ] } } })
    expect(screen.getByRole('button', { name: /^Anthropic/ }).textContent).toContain('2 of 4 accounts usable')
  })

  it('lists the sign-ins that belong to no provider page, and why they could not be read', async () => {
    const { authorization, signIn } = await mountPanel()
    await waitFor(() => { expect(signIn.store.getSnapshot().status).toBe('ready') })
    expect(screen.queryByRole('region', { name: t('signInTitle') })).toBeNull()
    const [own] = (await authorization.list()).value
    vi.spyOn(authorization, 'list').mockResolvedValueOnce({ ok: true, value: [own!, { ...own!, key: 'gateway/work', label: 'Work gateway' }] })
    await act(() => signIn.load())
    const section = within(screen.getByRole('region', { name: t('signInTitle') }))
    expect(section.getAllByRole('listitem')).toHaveLength(1)
    expect(section.getByText('Work gateway')).toBeTruthy()
    fireEvent.click(section.getByRole('button', { name: 'Sign in with Claude' }))
    await waitFor(() => { expect(authorization.begin).toHaveBeenCalledWith('gateway/work', 'oauth') })
    vi.spyOn(authorization, 'list').mockResolvedValueOnce({ ok: false, error: { message: 'no answer' } } as never)
    await act(() => signIn.load())
    expect(screen.getByRole('alert').textContent).toContain('no answer')
  })

  it('shows a client without write access every page, without an action that writes', async () => {
    await mountPanel({ mayWrite: false })
    expect(screen.getByText(t('readOnly'))).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.providerAdd }).disabled).toBe(true)
    click(/^Anthropic/)
    expect(screen.getByLabelText<HTMLInputElement>(en.baseUrl).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.accountAddTitle }).disabled).toBe(true)
  })
})

describe('one provider’s page', () => {
  it('saves a cache lifetime and stays on the page', async () => {
    const { mutate, providers } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '1 hour' }))
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy()
    click(en.apply)
    await waitFor(() => { expect(screen.queryByRole('button', { name: en.apply })).toBeNull() })
    expect(mutate).toHaveBeenCalledWith('llm-pi-ai', [{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: 'long' }], 3)
    expect(providers['anthropic']).toEqual({ apiKeyEnv: 'ANTHROPIC_API_KEY', cacheRetention: 'long' })
    expect(screen.getByRole('alert').textContent).toBe(en.providerSaved)
    expect(screen.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true')
    // The next save is written against the revision the last one produced.
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    click(en.apply)
    await waitFor(() => { expect(providers['anthropic']).toMatchObject({ cacheRetention: 'none' }) })
  })

  it('drops the staged changes on cancel', async () => {
    const { mutate } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    fireEvent.change(screen.getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://proxy.example' } })
    expect(screen.getByText('Unsaved changes: 2')).toBeTruthy()
    click(en.cancel)
    expect(screen.getByRole('radio', { name: /5 minutes/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('')
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('refuses an invalid lifetime or request option and shows the field at fault', async () => {
    const { mutate } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: en.cacheLifetime })).getByRole('radio', { name: 'Custom' }))
    fireEvent.change(screen.getByRole('textbox', { name: en.cacheCustomAmount }), { target: { value: '0' } })
    click(en.apply)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: en.cacheCustomAmount }))
    fireEvent.click(screen.getByRole('radio', { name: /5 minutes/ }))
    const images = screen.getByRole('region', { name: en.optionsImages })
    const toggle = within(images).getByRole('button', { name: en.optionsImages })
    fireEvent.click(toggle)
    fireEvent.change(within(images).getByRole('textbox', { name: en.optionMaxImages }), { target: { value: 'few' } })
    fireEvent.click(toggle)
    click(en.apply)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(within(images).getByRole('textbox', { name: en.optionMaxImages }))
    expect(mutate).not.toHaveBeenCalled()
  })

  it('follows a change made elsewhere until it holds one of its own', async () => {
    const { write, refresh, mutate } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    write([{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: 'long' }])
    await refresh()
    expect(screen.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    write([{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: '45m' }])
    await refresh()
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    click(en.apply)
    await waitFor(() => { expect(screen.getByText(en.conflict)).toBeTruthy() })
    expect(mutate).toHaveBeenCalledTimes(1)
    click(en.cancel)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.cacheCustomAmount }).value).toBe('45')
  })

  it('keeps staged changes while another panel is shown, and nothing once they are dropped or saved', async () => {
    const { mutate, refresh, reopen } = await mountPanel({ view: { page: 'provider', provider: 'anthropic', kept: { current: undefined } } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    fireEvent.change(screen.getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://proxy.example' } })
    reopen()
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.baseUrl }).value).toBe('https://proxy.example')
    expect(screen.getByText('Unsaved changes: 2')).toBeTruthy()
    // The page guards the resumed changes like those of the mount that staged them.
    click(en.providers)
    click(en.leaveStay)
    click(en.cancel)
    reopen()
    expect(screen.getByRole('radio', { name: /5 minutes/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    reopen()
    click(en.apply)
    await waitFor(() => { expect(screen.queryByRole('button', { name: en.apply })).toBeNull() })
    expect(mutate).toHaveBeenCalledTimes(1)
    await refresh()
    reopen()
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
  })

  it('reports a change made elsewhere while kept changes were not shown', async () => {
    const { write, refresh, reopen } = await mountPanel({ view: { page: 'provider', provider: 'anthropic', kept: { current: undefined } } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    write([{ op: 'set', path: ['providers', 'anthropic', 'cacheRetention'], value: '45m' }])
    await refresh()
    reopen()
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    click(en.apply)
    await waitFor(() => { expect(screen.getByText(en.conflict)).toBeTruthy() })
  })

  it('asks before a staged change is lost to another page', async () => {
    const { view } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    click(en.providers)
    const dialog = screen.getByRole('dialog', { name: en.leaveTitle })
    fireEvent.click(within(dialog).getByRole('button', { name: en.leaveStay }))
    expect(screen.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    click('Anthropic')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }))
    click(en.leaveDiscard)
    expect(view.getSnapshot()).toEqual({ page: 'provider', provider: 'google' })
    expect(screen.getByText(en.cacheHintAutomatic)).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: en.cacheLifetime })).toBeNull()
  })

  it('offers the provider’s sign-in beside its key', async () => {
    await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy() })
    expect(screen.queryByRole('button', { name: 'API key' })).toBeNull()
  })

  it('deletes the provider after a confirmation and returns to the list', async () => {
    const { providers, view } = await mountPanel({ view: { page: 'provider', provider: 'relay' } })
    expect(screen.getByRole('alert').textContent).toBe('no model answers')
    click(en.providerActions)
    fireEvent.click(screen.getByRole('menuitem', { name: en.providerDelete }))
    click('Delete My relay (relay)')
    await waitFor(() => { expect(view.getSnapshot()).toEqual({ page: 'list' }) })
    expect(providers['relay']).toBeUndefined()
    expect(rowTexts()).toHaveLength(3)
  })

  it('opens the configuration guide from its actions', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await mountPanel({ view: { page: 'provider', provider: 'google' } })
    click(en.providerActions)
    fireEvent.click(screen.getByRole('menuitem', { name: en.modelsGuide }))
    expect(open).toHaveBeenCalledWith(en.modelsGuideUrl, '_blank', 'noopener,noreferrer')
    open.mockRestore()
  })

  it('shows the list in place of a provider that is gone', async () => {
    await mountPanel({ view: { page: 'provider', provider: 'removed' } })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(en.providers)
  })

  it('locks every field while settings are read-only', async () => {
    await mountPanel({ writable: false, view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('radio', { name: 'Off' }).disabled).toBe(true)
  })
})

describe('adding a provider', () => {
  it('groups the shipped providers, searches them, and marks the added ones', async () => {
    await mountPanel({ view: { page: 'add' } })
    const vendor = screen.getByRole('region', { name: en.providerCategoryVendor })
    expect(within(vendor).getByRole('button', { name: /Anthropic/ }).querySelector(`[aria-label="${en.providerAlreadyAdded}"]`)).toBeTruthy()
    const platform = screen.getByRole('region', { name: en.providerCategoryPlatform })
    expect(within(platform).getAllByRole('listitem').map(card => card.textContent)).toEqual(['Amazon Bedrockamazon-bedrock', 'OpenRouteropenrouter.ai'])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ROUTER' } })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like it' } })
    expect(screen.getByText(en.providerNoMatch)).toBeTruthy()
  })

  it('opens a card as a page that is not added until it is saved', async () => {
    const { providers, remote } = await mountPanel({ view: { page: 'add' } })
    click(/^OpenRouter/)
    expect(screen.getByText(en.pageNotAdded)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.keyInput), { target: { value: 'sk-or-1' } })
    click(en.pageAdd)
    await waitFor(() => { expect(screen.queryByText(en.pageNotAdded)).toBeNull() })
    expect(providers['openrouter']).toEqual({ apiKeyEnv: 'OPENROUTER_API_KEY' })
    expect(remote.credentials.set).toHaveBeenCalledWith('OPENROUTER_API_KEY', 'sk-or-1')
    expect(screen.getByRole('alert').textContent).toBe('Added OpenRouter')
  })

  it('returns to the gallery when a new provider is given up', async () => {
    const { view, mutate } = await mountPanel({ view: { page: 'provider', provider: 'openrouter' } })
    click(en.cancel)
    expect(view.getSnapshot()).toEqual({ page: 'add' })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('declares a custom endpoint and opens its page', async () => {
    const { view, providers } = await mountPanel({ view: { page: 'add' } })
    click(new RegExp(`^${en.providerCustom}`))
    fireEvent.change(screen.getByRole('textbox', { name: en.customRoute }), { target: { value: 'acme' } })
    // Typed values are a draft like any other.
    click(en.providerAddTitle)
    click(en.leaveStay)
    fireEvent.change(screen.getByRole('textbox', { name: en.baseUrl }), { target: { value: 'https://acme.example/v1' } })
    click(en.addModel)
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-1' } })
    click(en.create)
    await waitFor(() => { expect(view.getSnapshot()).toEqual({ page: 'provider', provider: 'acme' }) })
    expect(providers['acme']).toMatchObject({ api: 'openai-completions', baseURL: 'https://acme.example/v1' })
  })

  it('keeps the typed values of a custom endpoint while another panel is shown', async () => {
    const { reopen } = await mountPanel({ view: { page: 'custom', kept: { current: undefined } } })
    fireEvent.change(screen.getByRole('textbox', { name: en.customRoute }), { target: { value: 'acme' } })
    click(en.addModel)
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-1' } })
    reopen()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.customRoute }).value).toBe('acme')
    expect(screen.getByRole('region', { name: en.models }).textContent).toContain('acme-1')
  })

  it('returns to the gallery when the custom form is cancelled', async () => {
    const { view } = await mountPanel({ view: { page: 'custom' } })
    click(en.cancel)
    expect(view.getSnapshot()).toEqual({ page: 'add' })
  })
})

describe('provider identity', () => {
  it('files subscriptions, platforms, and vendors apart, regional variants included', () => {
    expect(['openai-codex', 'qwen-token-plan-cn', 'zai-coding-cn'].map(providerCategory)).toEqual(['subscription', 'subscription', 'subscription'])
    expect(['google-vertex', 'cloudflare-workers-ai', 'opencode'].map(providerCategory)).toEqual(['platform', 'platform', 'platform'])
    expect(['google', 'moonshotai-cn', 'something-new'].map(providerCategory)).toEqual(['vendor', 'vendor', 'vendor'])
  })

  it('draws a shipped vendor’s logo and a letter for everyone else', () => {
    const tile = (provider: string, declared: boolean) => {
      const { container } = render(<ProviderMark entry={{ provider, displayName: provider, declared }} />)
      return container.textContent
    }
    expect(tile('google-vertex', false)).toBe('')
    expect(tile('openai-relay', true)).toBe('O')
    expect(tile('ant-ling', false)).toBe('A')
  })
})
