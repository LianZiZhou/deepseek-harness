// @vitest-environment jsdom
/** Several keys and sign-ins of one provider, its proxy and connection test, and the models.dev line. */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CredentialInfo } from '@deepseek-ai/dsh-api-remotes/client'
import { en } from '../src/client/locales.ts'
import {
  accountsOf, isPageRef, newKeyAccounts, pastedKeys, proxyWrite, removeAccount, withAccounts,
} from '../src/client/provider-accounts.ts'
import { suggestRoute } from '../src/client/CustomProviderCard.tsx'
import { isProxyAddress, splitProxyAddress } from '../src/client/proxy-address.ts'
import { mountPanel } from './providers-host.client.tsx'
import type { MountOptions } from './providers-host.client.tsx'

afterEach(cleanup)

const stored = (masked: string): CredentialInfo => ({ configured: true, writable: true, source: 'file', masked })

/** Anthropic with a second key, both stored. */
const TWO_KEYS: MountOptions = {
  view: { page: 'provider', provider: 'anthropic' },
  providers: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', accounts: [{ id: 'key-2', apiKeyEnv: 'ANTHROPIC_API_KEY_2' }] } },
  credentials: { ANTHROPIC_API_KEY_2: stored('sk-b…9c1d') },
}

function click(name: string | RegExp): void {
  fireEvent.click(screen.getByRole('button', { name }))
}

/** The account rows, top to bottom. */
function accountRows(): HTMLElement[] {
  return within(screen.getByRole('group', { name: en.accounts })).getAllByRole('listitem')
}

/** Choose one action of an account's menu. */
function choose(account: string, action: string): void {
  click(en.accountActions.replace('{account}', account))
  fireEvent.click(screen.getByRole('menuitem', { name: action }))
}

/** One choice of the provider's own proxy field; the cache lifetime also has a Custom choice. */
function proxyMode(name: string): HTMLElement {
  return within(screen.getByRole('radiogroup', { name: en.proxy })).getByRole('radio', { name })
}

describe('account list values', () => {
  it('places an unlisted main account first and stores the shortest list', () => {
    const accounts = accountsOf({ apiKeyEnv: 'A', accounts: [{ id: 'key-2', apiKeyEnv: 'B' }] })
    expect(accounts).toEqual([{ id: 'main', apiKeyEnv: 'A' }, { id: 'key-2', apiKeyEnv: 'B' }])
    expect(withAccounts(accounts, false)({ apiKeyEnv: 'A' })).toEqual({ apiKeyEnv: 'A', accounts: [{ id: 'key-2', apiKeyEnv: 'B' }] })
    expect(withAccounts([...accounts].reverse(), false)({ apiKeyEnv: 'A' })['accounts']).toEqual([{ id: 'key-2', apiKeyEnv: 'B' }, { id: 'main' }])
    expect(withAccounts([{ id: 'main', apiKeyEnv: 'A' }], false)({ accounts: [] })).toEqual({})
  })

  it('names main when leaving the list out would bring a lower layer’s accounts back', () => {
    expect(withAccounts([{ id: 'main' }], true)({})).toEqual({ accounts: [{ id: 'main' }] })
  })

  it('names new keys after ids and references that are free', () => {
    expect(newKeyAccounts('minimax-cn', [{ id: 'main' }, { id: 'key-2' }, { id: 'work', apiKeyEnv: 'MINIMAX_CN_API_KEY_3' }], 2))
      .toEqual([{ id: 'key-4', ref: 'MINIMAX_CN_API_KEY_4' }, { id: 'key-5', ref: 'MINIMAX_CN_API_KEY_5' }])
  })

  it('promotes the next key when main is removed, and keeps a main that no key can replace', () => {
    expect(removeAccount([{ id: 'main', apiKeyEnv: 'A' }, { id: 'account-2' }, { id: 'key-2', apiKeyEnv: 'B', name: 'Work' }], 'main'))
      .toEqual({ accounts: [{ id: 'account-2' }, { id: 'main', apiKeyEnv: 'B', name: 'Work' }], ownKey: 'B' })
    expect(removeAccount([{ id: 'main', apiKeyEnv: 'A' }, { id: 'account-2' }], 'main')).toBeUndefined()
  })

  it('claims only references the page names', () => {
    expect(['OPENAI_API_KEY', 'OPENAI_API_KEY_2', 'OPENAI_PROXY_PASSWORD_KEY_2'].every(ref => isPageRef('openai', ref))).toBe(true)
    expect(['OPENAI_API_KEY_WORK', 'MY_KEY'].some(ref => isPageRef('openai', ref))).toBe(false)
  })

  it('reads one key per pasted line, without .env names and repeats', () => {
    expect(pastedKeys('sk-1\r\n\n export OPENAI_API_KEY="sk-2"\nsk-1\n')).toEqual(['sk-1', 'sk-2'])
  })

  it('accepts proxy addresses and moves their password out', () => {
    expect(['127.0.0.1:7890', 'http://a@b:1', 'socks5://127.0.0.1:1080'].every(isProxyAddress)).toBe(true)
    expect(['', 'ftp://a:1', 'http://a/path', 'http://'].some(isProxyAddress)).toBe(false)
    expect(splitProxyAddress('socks5://me:p%40ss@host:1080')).toEqual({ address: 'socks5://me@host:1080', password: 'p@ss' })
    expect(splitProxyAddress('me:100%@host:1')).toEqual({ address: 'me@host:1', password: '100%' })
    expect(splitProxyAddress(' host:1 ')).toEqual({ address: 'host:1' })
  })

  it('keeps a stored proxy password while the address has a user, and drops it with the user', () => {
    const previous = { proxyPasswordEnv: 'P' }
    expect(proxyWrite(previous, { address: 'http://me@h:1' }, 'NEW')).toEqual({ fields: { proxy: 'http://me@h:1', proxyPasswordEnv: 'P' } })
    expect(proxyWrite(previous, { address: 'h:1' }, 'NEW')).toEqual({ fields: { proxy: 'h:1' }, obsolete: 'P' })
    expect(proxyWrite({}, { address: undefined }, 'NEW')).toEqual({ fields: {} })
  })
})

describe('adding keys', () => {
  it('keeps the single key field and stores a second key at once', async () => {
    const { remote, providers } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.queryByRole('group', { name: en.accounts })).toBeNull()
    click(en.accountAddTitle)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: en.accountAdd }))
    expect(dialog.getByText(en.keyRequired)).toBeTruthy()
    fireEvent.change(dialog.getByLabelText(en.keyInput), { target: { value: ' sk-second-key-0001 ' } })
    fireEvent.change(dialog.getByLabelText(en.accountName), { target: { value: 'Work' } })
    fireEvent.click(dialog.getByRole('button', { name: en.accountAdd }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(remote.credentials.set).toHaveBeenCalledWith('ANTHROPIC_API_KEY_2', 'sk-second-key-0001')
    expect(providers['anthropic']).toEqual({
      apiKeyEnv: 'ANTHROPIC_API_KEY', accounts: [{ id: 'key-2', name: 'Work', apiKeyEnv: 'ANTHROPIC_API_KEY_2' }],
    })
    expect(accountRows().map(row => row.textContent)).toEqual([
      expect.stringContaining(`sk-a…4f2a${en.accountInUse}`), expect.stringContaining('Work'),
    ])
    // Nothing is staged by a change that is stored at once.
    expect(screen.queryByRole('button', { name: en.apply })).toBeNull()
  })

  it('adds every key of a paste', async () => {
    const { providers, credentials } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    click(en.accountAddTitle)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.paste(dialog.getByLabelText(en.keyInput), { clipboardData: { getData: () => 'sk-second-key-0001\nsk-third-key-0002\n' } })
    expect(dialog.getAllByRole('listitem').map(item => item.textContent)).toEqual(['sk-…0001', 'sk-…0002'])
    fireEvent.click(dialog.getByRole('button', { name: 'Add 2 keys' }))
    await waitFor(() => { expect(accountRows()).toHaveLength(3) })
    expect(providers['anthropic']).toMatchObject({ accounts: [{ id: 'key-2' }, { id: 'key-3', apiKeyEnv: 'ANTHROPIC_API_KEY_3' }] })
    expect(credentials['ANTHROPIC_API_KEY_3']?.masked).toBe('…0002')
  })

  it('takes the key back when the settings refuse the account', async () => {
    const { mutate, credentials } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    mutate.mockResolvedValueOnce({ ok: false, error: { code: 'settings/invalid', message: 'refused by schema' } } as never)
    click(en.accountAddTitle)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(en.keyInput), { target: { value: 'sk-second-key-0001' } })
    fireEvent.click(dialog.getByRole('button', { name: en.accountAdd }))
    await waitFor(() => { expect(dialog.getByRole('alert').textContent).toBe('refused by schema') })
    expect(credentials['ANTHROPIC_API_KEY_2']).toBeUndefined()
    expect(screen.queryByRole('group', { name: en.accounts })).toBeNull()
  })

  it('offers no second key while the first one is missing', async () => {
    await mountPanel({ view: { page: 'provider', provider: 'google' } })
    expect(screen.queryByRole('button', { name: en.accountAddTitle })).toBeNull()
  })
})

describe('the account list', () => {
  it('says which account is used, which one rests and why, and which one has no key', async () => {
    await mountPanel({
      ...TWO_KEYS,
      providers: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', accounts: [
        { id: 'key-2', apiKeyEnv: 'ANTHROPIC_API_KEY_2' }, { id: 'key-3', name: 'Spare', apiKeyEnv: 'ANTHROPIC_API_KEY_3' },
      ] } },
      statuses: [{ provider: 'anthropic', account: 'main', restingUntil: Date.now() + 60_000, failure: { code: 'QUOTA', message: 'insufficient credit' } }],
    })
    await waitFor(() => { expect(accountRows()[0]?.textContent).toContain(en.accountQuota) })
    expect(within(accountRows()[0]!).getByTitle('insufficient credit')).toBeTruthy()
    expect(accountRows()[1]?.textContent).toContain(en.accountInUse)
    expect(accountRows()[2]?.textContent).toContain(en.accountKeyMissing)
  })

  it('returns an account to the list when its rest ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      await mountPanel({ ...TWO_KEYS, statuses: [{ provider: 'anthropic', account: 'main', restingUntil: Date.now() + 30_000 }] })
      await waitFor(() => { expect(accountRows()[1]?.textContent).toContain(en.accountInUse) })
      act(() => { vi.advanceTimersByTime(31_000) })
      expect(accountRows()[0]?.textContent).toContain(en.accountInUse)
    } finally {
      vi.useRealTimers()
    }
  })

  it('switches, reorders, and removes accounts without staging them', async () => {
    const { providers, credentials, refresh } = await mountPanel(TWO_KEYS)
    fireEvent.click(screen.getByRole('switch', { name: 'Use sk-a…4f2a' }))
    await waitFor(() => { expect(accountRows()[0]?.textContent).toContain(en.accountOff) })
    // The last account that is on stays on.
    expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'Use sk-b…9c1d' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('switch', { name: 'Use sk-a…4f2a' }))
    await waitFor(() => { expect(accountRows()[0]?.textContent).toContain(en.accountInUse) })
    choose('sk-b…9c1d', en.accountMakeFirst)
    await waitFor(() => { expect(accountRows()[0]?.textContent).toContain('sk-b…9c1d') })
    expect(providers['anthropic']).toMatchObject({ accounts: [{ id: 'key-2' }, { id: 'main' }] })
    choose('sk-a…4f2a', en.accountRemove)
    await waitFor(() => { expect(screen.queryByRole('group', { name: en.accounts })).toBeNull() })
    expect(providers['anthropic']).toEqual({ apiKeyEnv: 'ANTHROPIC_API_KEY_2' })
    expect(Object.keys(credentials)).not.toContain('ANTHROPIC_API_KEY')
    await refresh()
    expect(screen.getByText('sk-b…9c1d')).toBeTruthy()
  })

  it('keeps a staged change through an account change and saves both', async () => {
    const { providers } = await mountPanel(TWO_KEYS)
    fireEvent.click(screen.getByRole('radio', { name: '1 hour' }))
    fireEvent.click(screen.getByRole('radio', { name: en.accountRotate }))
    await waitFor(() => { expect(providers['anthropic']).toMatchObject({ accountRouting: 'rotate' }) })
    expect(providers['anthropic']).not.toHaveProperty('cacheRetention')
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy()
    // Saving waits until the account change is read back.
    await waitFor(() => { expect(screen.getByRole('button', { name: en.apply })).toHaveProperty('disabled', false) })
    click(en.apply)
    await waitFor(() => { expect(providers['anthropic']).toMatchObject({ accountRouting: 'rotate', cacheRetention: 'long' }) })
  })

  it('gives one account a name and a proxy of its own', async () => {
    const { providers, remote } = await mountPanel(TWO_KEYS)
    choose('sk-b…9c1d', en.edit)
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(en.accountName), { target: { value: 'Work' } })
    fireEvent.click(dialog.getByRole('radio', { name: en.proxyCustom }))
    fireEvent.click(dialog.getByRole('button', { name: en.apply }))
    expect(dialog.getByText(en.proxyInvalid)).toBeTruthy()
    const address = dialog.getByLabelText(en.proxyAddress)
    fireEvent.change(address, { target: { value: 'http://me:secret@127.0.0.1:7890' } })
    fireEvent.blur(address)
    expect((address as HTMLInputElement).value).toBe('http://me@127.0.0.1:7890')
    fireEvent.click(dialog.getByRole('button', { name: en.apply }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(providers['anthropic']).toMatchObject({ accounts: [{
      id: 'key-2', name: 'Work', apiKeyEnv: 'ANTHROPIC_API_KEY_2', proxy: 'http://me@127.0.0.1:7890', proxyPasswordEnv: 'ANTHROPIC_PROXY_PASSWORD_KEY_2',
    }] })
    expect(remote.credentials.set).toHaveBeenCalledWith('ANTHROPIC_PROXY_PASSWORD_KEY_2', 'secret')
    expect(await screen.findByText('sk-b…9c1d · http://me@127.0.0.1:7890')).toBeTruthy()
  })

  it('tests one account with its stored key and proxy', async () => {
    const { testConnection } = await mountPanel(TWO_KEYS)
    choose('sk-b…9c1d', en.test)
    await waitFor(() => { expect(accountRows()[1]?.textContent).toContain('Connected · 87 ms') })
    expect(testConnection).toHaveBeenCalledWith('llm-pi-ai', { provider: 'anthropic', account: 'key-2' })
  })
})

describe('several sign-ins', () => {
  const SIGNED_IN: MountOptions = {
    view: { page: 'provider', provider: 'anthropic' },
    providers: { anthropic: {} },
    credentials: { ANTHROPIC_API_KEY: { configured: false, writable: true } },
    signedIn: ['llm-pi-ai/anthropic'],
  }

  it('signs in to another account in its own row, and signs out before removing it', async () => {
    const { authorization, providers } = await mountPanel(SIGNED_IN)
    await waitFor(() => { expect(screen.getByRole('button', { name: en.accountAddSignIn })).toBeTruthy() })
    click(en.accountAddSignIn)
    await waitFor(() => { expect(authorization.begin).toHaveBeenCalledWith('llm-pi-ai/anthropic--account-2', 'oauth') })
    expect(providers['anthropic']).toEqual({ accounts: [{ id: 'account-2' }] })
    await waitFor(() => { expect(accountRows()[1]?.textContent).toContain(en.accountStandby) })
    choose('Account 2', en.accountRemove)
    await waitFor(() => { expect(screen.queryByRole('group', { name: en.accounts })).toBeNull() })
    expect(authorization.signOut).toHaveBeenCalledWith('llm-pi-ai/anthropic--account-2')
    expect(providers['anthropic']).toEqual({})
  })

  it('signs out of the provider’s own account', async () => {
    const { authorization } = await mountPanel(SIGNED_IN)
    await waitFor(() => { expect(screen.getByText(en.accountSignedIn)).toBeTruthy() })
    click(en.accountSignOut)
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Sign in with Claude' })).toBeTruthy() })
    expect(authorization.signOut).toHaveBeenCalledWith('llm-pi-ai/anthropic')
  })
})

describe('proxy and connection test', () => {
  it('stages the provider’s proxy and stores its password apart from the address', async () => {
    const { providers, remote, testConnection } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(proxyMode(en.proxyCustom))
    fireEvent.change(screen.getByLabelText(en.proxyAddress), { target: { value: 'socks5://me:secret@127.0.0.1:1080' } })
    fireEvent.blur(screen.getByLabelText(en.proxyAddress))
    expect(screen.getByText('Unsaved changes: 1')).toBeTruthy()
    click(en.test)
    await waitFor(() => { expect(screen.getByText('Connected · 87 ms')).toBeTruthy() })
    expect(testConnection).toHaveBeenCalledWith('llm-pi-ai', {
      provider: 'anthropic', proxy: 'socks5://me@127.0.0.1:1080', proxyPassword: 'secret',
    })
    click(en.apply)
    await waitFor(() => { expect(screen.queryByRole('button', { name: en.apply })).toBeNull() })
    expect(providers['anthropic']).toMatchObject({ proxy: 'socks5://me@127.0.0.1:1080', proxyPasswordEnv: 'ANTHROPIC_PROXY_PASSWORD' })
    expect(remote.credentials.set).toHaveBeenCalledWith('ANTHROPIC_PROXY_PASSWORD', 'secret')
    // Going back to the default takes the password with it.
    fireEvent.click(proxyMode(en.proxyDefault))
    click(en.apply)
    await waitFor(() => { expect(providers['anthropic']).toEqual({ apiKeyEnv: 'ANTHROPIC_API_KEY' }) })
    expect(remote.credentials.unset).toHaveBeenCalledWith('ANTHROPIC_PROXY_PASSWORD')
  })

  it('refuses to save an address that names no proxy', async () => {
    const { mutate } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    fireEvent.click(proxyMode(en.proxyCustom))
    click(en.apply)
    expect(screen.getByText(en.proxyInvalid)).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText(en.proxyAddress))
    expect(mutate).not.toHaveBeenCalled()
  })

  it.each([
    [{ reachable: true, latencyMs: 40, status: 401, credentialRejected: true }, `${en.testKeyRejected} · 40 ms`],
    [{ reachable: true, latencyMs: 40, status: 404 }, 'Connected, but the server answered HTTP 404 · 40 ms'],
    [{ reachable: false, message: 'connect ECONNREFUSED' }, `${en.testUnreachable} connect ECONNREFUSED`],
  ])('words the outcome %o', async (result, text) => {
    const { testConnection } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    testConnection.mockResolvedValueOnce({ ok: true, value: result })
    click(en.test)
    await waitFor(() => { expect(screen.getByText(text)).toBeTruthy() })
    // An outcome belongs to the values it was tested with.
    fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'https://other.example' } })
    expect(screen.queryByText(text)).toBeNull()
  })
})

describe('models.dev', () => {
  const entries = { anthropic: { syncedModels: ['claude-new', 'claude-newer'] } }

  it('starts on request, says what it added, and stops', async () => {
    const { providers, sync } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' }, catalog: true, entries })
    await waitFor(() => { expect(screen.getByText(en.syncHint)).toBeTruthy() })
    expect(sync).not.toHaveBeenCalled()
    click(en.syncStart)
    await waitFor(() => { expect(sync).toHaveBeenCalledTimes(1) })
    expect(providers['anthropic']).toMatchObject({ syncModels: true })
    await waitFor(() => { expect(screen.getByText('Synced with models.dev just now · 2 added')).toBeTruthy() })
    click(en.syncStop)
    await waitFor(() => { expect(providers['anthropic']).toEqual({ apiKeyEnv: 'ANTHROPIC_API_KEY' }) })
  })

  it('reports a failed download and keeps the choice', async () => {
    const { providers, sync } = await mountPanel({ view: { page: 'provider', provider: 'anthropic' }, catalog: true, entries })
    sync.mockResolvedValueOnce({ ok: false, error: { code: 'model-catalog/fetch-failed', message: 'offline' } } as never)
    await waitFor(() => { expect(screen.getByRole('button', { name: en.syncStart })).toBeTruthy() })
    click(en.syncStart)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(`${en.syncFailed} offline`) })
    expect(providers['anthropic']).toMatchObject({ syncModels: true })
    expect(screen.getByRole('button', { name: en.syncAgain })).toBeTruthy()
  })

  it('says so when models.dev lists nothing newer', async () => {
    await mountPanel({ view: { page: 'provider', provider: 'anthropic' }, catalog: true, providers: { anthropic: { syncModels: true } } })
    await waitFor(() => { expect(screen.getByText('Synced with models.dev just now · no new models')).toBeTruthy() })
  })

  it('is absent from a composition without the catalog', async () => {
    await mountPanel({ view: { page: 'provider', provider: 'anthropic' } })
    expect(screen.queryByRole('button', { name: en.syncStart })).toBeNull()
  })
})

describe('a custom provider', () => {
  it('suggests an id from the name, else from the host, that no provider uses', () => {
    expect(suggestRoute('Acme Gateway (EU)', '', [])).toBe('acme-gateway-eu')
    expect(suggestRoute('', 'https://api.acme.example/v1', [])).toBe('acme')
    expect(suggestRoute('', 'http://localhost:8080/v1', ['localhost', 'localhost-2'])).toBe('localhost-3')
    // Neither a name without Latin letters nor an address of digits starts an id.
    expect(suggestRoute('中转站', 'http://127.0.0.1:8080', [])).toBe('')
  })

  it('offers every model of the models.dev tree, newest first', async () => {
    await mountPanel({ view: { page: 'custom' }, catalog: true })
    click(en.catalogChoose)
    const options = await screen.findAllByRole('checkbox')
    expect(options.map(option => option.closest('label')?.textContent?.trim())).toEqual([
      'rocket-mini rocket-mini', 'rocket-2 rocket-2', 'anvil anvil', 'undated undated',
    ])
  })

  it('opens from a search that found nothing, and stores its keys, proxy, and headers with one profile', async () => {
    const { view, mutate, providers, remote, testConnection } = await mountPanel({ view: { page: 'add' } })
    fireEvent.change(screen.getByRole('searchbox', { name: en.providerSearch }), { target: { value: 'Acme Gateway' } })
    click(en.providerCustomNamed.replace('{name}', 'Acme Gateway'))
    expect(screen.getByLabelText<HTMLInputElement>(en.customDisplayName).value).toBe('Acme Gateway')
    expect(screen.getByLabelText(en.customRoute).getAttribute('placeholder')).toBe('acme-gateway')
    fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'https://acme.example/v1' } })
    fireEvent.paste(screen.getByLabelText(en.keyInput), { clipboardData: { getData: () => 'sk-first-key-0001\nsk-second-key-0002' } })
    click(en.addModel)
    fireEvent.change(screen.getByRole('textbox', { name: `${en.modelId} 1` }), { target: { value: 'acme-1' } })
    click(en.customMore)
    fireEvent.click(proxyMode(en.proxyCustom))
    fireEvent.change(screen.getByLabelText(en.proxyAddress), { target: { value: 'http://me:secret@127.0.0.1:7890' } })
    click(en.test)
    await waitFor(() => { expect(screen.getByText('Connected · 87 ms')).toBeTruthy() })
    expect(testConnection).toHaveBeenCalledWith('llm-pi-ai', {
      baseURL: 'https://acme.example/v1', api: 'openai-completions', apiKey: 'sk-first-key-0001',
      proxy: 'http://me@127.0.0.1:7890', proxyPassword: 'secret',
    })
    click(en.create)
    await waitFor(() => { expect(view.getSnapshot()).toEqual({ page: 'provider', provider: 'acme-gateway' }) })
    expect(mutate).toHaveBeenCalledTimes(1)
    expect(providers['acme-gateway']).toEqual({
      displayName: 'Acme Gateway', apiKeyEnv: 'ACME_GATEWAY_API_KEY', api: 'openai-completions', baseURL: 'https://acme.example/v1',
      models: [{ id: 'acme-1' }], accounts: [{ id: 'key-2', apiKeyEnv: 'ACME_GATEWAY_API_KEY_2' }],
      proxy: 'http://me@127.0.0.1:7890', proxyPasswordEnv: 'ACME_GATEWAY_PROXY_PASSWORD',
    })
    expect(remote.credentials.set.mock.calls).toEqual([
      ['ACME_GATEWAY_API_KEY', 'sk-first-key-0001'], ['ACME_GATEWAY_API_KEY_2', 'sk-second-key-0002'], ['ACME_GATEWAY_PROXY_PASSWORD', 'secret'],
    ])
  })

  it('opens the fold with a proxy it refuses', async () => {
    const { mutate } = await mountPanel({ view: { page: 'custom', name: 'Acme' } })
    click(en.customMore)
    fireEvent.click(proxyMode(en.proxyCustom))
    click(en.customMore)
    click(en.create)
    expect(screen.getByText(en.proxyInvalid)).toBeTruthy()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('deletes every key and password the page stored for it', async () => {
    const { providers, credentials } = await mountPanel({
      view: { page: 'provider', provider: 'relay' },
      providers: { relay: {
        displayName: 'My relay', api: 'anthropic-messages', baseURL: 'https://relay.example/v1', models: [{ id: 'claude-x' }],
        apiKeyEnv: 'RELAY_API_KEY', proxy: 'http://me@h:1', proxyPasswordEnv: 'RELAY_PROXY_PASSWORD',
        accounts: [{ id: 'key-2', apiKeyEnv: 'RELAY_API_KEY_2' }, { id: 'key-3', apiKeyEnv: 'SHARED_KEY' }],
      } },
      credentials: {
        RELAY_API_KEY: stored('a…1'), RELAY_API_KEY_2: stored('b…2'), SHARED_KEY: stored('c…3'), RELAY_PROXY_PASSWORD: stored('d…4'),
      },
    })
    click(en.providerActions)
    fireEvent.click(screen.getByRole('menuitem', { name: en.providerDelete }))
    click('Delete My relay (relay)')
    await waitFor(() => { expect(providers['relay']).toBeUndefined() })
    // A key under a name of the user's own may serve something else.
    await waitFor(() => { expect(Object.keys(credentials).filter(ref => /RELAY|SHARED/.test(ref))).toEqual(['SHARED_KEY']) })
  })
})
