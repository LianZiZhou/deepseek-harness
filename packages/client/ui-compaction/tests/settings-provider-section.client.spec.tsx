// @vitest-environment jsdom
/** The compact-at section of a provider page: what applies to each model, and writes that apply at once. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionControlSettings, CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { ProviderCompactAtSection, type ProviderCompactAtSectionProps } from '../src/client/settings/ProviderCompactAtSection.tsx'
import { en } from '../src/client/settings/locales.ts'
import { ProviderSizesController } from '../src/client/settings/provider-sizes.ts'
import { LARGE, MEDIUM, memoryForm, MINI, SMALL, t, TINY, UNKNOWN } from './settings-harness.client.ts'

afterEach(cleanup)

interface SectionOptions {
  readonly value?: Partial<CompactionControlSettings>
  readonly models?: readonly CompactionModelFacts[]
  readonly readOnly?: boolean
  readonly answer?: () => Promise<object>
}

function renderSection({ value = {}, models = [LARGE, MINI], readOnly = false, answer }: SectionOptions = {}) {
  const ctx = new Context()
  const form = memoryForm(value)
  const describeProvider = vi.fn(answer ?? (() => Promise.resolve({ ok: true, value: { provider: 'openai', models } } as object)))
  void new TestRemote(ctx, { compactionControl: { describeProvider } })
  const controller = new ProviderSizesController(ctx, form.scope)
  const { hooks, ...actions } = controller.inject()
  const props = {
    ...actions, t, readOnly,
    provider: { provider: 'openai', displayName: 'OpenAI' },
    useStoredSizes: bindSnapshotSelector(hooks.storedSizes),
    useProviderModels: bindSnapshotSelector(hooks.providerModels),
  } as ProviderCompactAtSectionProps
  render(<ProviderCompactAtSection {...props} />)
  return { form, describeProvider, controller }
}

const row = (model: string) => document.querySelector<HTMLElement>(`[data-model="${model}"]`)!
const providerSize = () => screen.getByRole('button', { name: new RegExp(`^${en['compactAt.label']}: `) })
const hint = () => document.getElementById(providerSize().getAttribute('aria-describedby') ?? '')?.textContent
const window = (model: string) => within(row(model)).queryByRole('img')?.getAttribute('aria-label')

function choose(control: HTMLElement, choice: string): void {
  fireEvent.click(control)
  fireEvent.click(screen.getByRole('menuitem', { name: choice }))
}

describe('what a provider follows', () => {
  it('says what the shipped policy comes to while nothing is set', async () => {
    renderSection({ models: [LARGE, MEDIUM] })
    expect(screen.getByText(en['model.loading'])).toBeTruthy()
    expect(hint()).toBe(en['provider.hint.default'])
    await waitFor(() => { expect(hint()).toBe(t('provider.hint.range', { from: '151K', to: '256K' })) })
    expect(providerSize().textContent).toBe(en['provider.inherit'])
  })

  it('names one size when every model compacts at it', async () => {
    renderSection({ models: [MINI, SMALL] })
    await waitFor(() => { expect(hint()).toBe(t('provider.hint.single', { size: '256K' })) })
  })

  it('names the global size, and its own scope once it has a size', async () => {
    renderSection({ value: { compactAt: '272k' } })
    expect(hint()).toBe(t('provider.hint.global', { size: '272K' }))
    choose(providerSize(), '200K')
    await waitFor(() => { expect(hint()).toBe(en['provider.hint.own']) })
    expect(providerSize().textContent).toBe('200K')
  })
})

describe('where each model compacts', () => {
  it('resolves model, provider, global, and shipped sizes as the Host does', async () => {
    const { form } = renderSection({ value: { compactAt: '100k', providers: { openai: { compactAt: '200k', models: { 'gpt-5.6': '80%' } } } } })
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    expect(window('gpt-5.6')).toBe(t('model.ofWindow', { tokens: '800K', window: '1M' }))
    expect(window('gpt-5.6-mini')).toBe(t('model.ofWindow', { tokens: '200K', window: '400K' }))
    act(() => { form.publish({ value: { ...form.value(), providers: {} } }) })
    expect(window('gpt-5.6')).toBe(t('model.ofWindow', { tokens: '100K', window: '1M' }))
    act(() => { form.publish({ value: { ...form.value(), compactAt: '', providers: {} } }) })
    expect(window('gpt-5.6-mini')).toBe(t('model.ofWindow', { tokens: '256K', window: '400K' }))
  })

  it('offers the long-context sizes only for a model with a 1M window', async () => {
    const { form } = renderSection()
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    const offered = (control: HTMLElement): readonly string[] => {
      fireEvent.click(control)
      const labels = screen.getAllByRole('menuitem').map(item => item.textContent)
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      return labels.filter(label => label.endsWith('K'))
    }
    expect(offered(providerSize())).toEqual(['128K', '200K', '272K'])
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(offered(within(row('gpt-5.6-mini')).getByRole('button'))).toEqual(['128K', '200K', '272K'])
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    choose(within(row('gpt-5.6')).getByRole('button'), '400K')
    await waitFor(() => { expect(form.value().providers).toEqual({ openai: { models: { 'gpt-5.6': '400k' } } }) })
    expect(window('gpt-5.6')).toBe(t('model.ofWindow', { tokens: '400K', window: '1M' }))
    expect(window('gpt-5.6-mini')).toBe(t('model.ofWindow', { tokens: '256K', window: '400K' }))
  })

  it('says when a size was lowered and when a model never compacts by size', async () => {
    const { form } = renderSection({ value: { compactAt: '390k' }, models: [MINI, SMALL, TINY, UNKNOWN] })
    await waitFor(() => { expect(row('unknown')).toBeTruthy() })
    expect(within(row('gpt-5.6-mini')).getByText(t('model.lowered', { from: '390K', to: '362K' }))).toBeTruthy()
    expect(within(row('tiny')).getByText(en['model.never'])).toBeTruthy()
    expect(within(row('unknown')).getByText(en['model.unknown'])).toBeTruthy()
    expect(window('unknown')).toBeUndefined()
    const control = within(row('tiny')).getByRole('button')
    expect(document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent).toBe(en['model.never'])

    act(() => { form.publish({ value: { ...form.value(), compactAt: '' } }) })
    expect(within(row('small')).getByText(en['model.neverDefault'])).toBeTruthy()
    expect(within(row('small')).getByText(/36K/).textContent).toBe('— / 36K')
  })

  it('opens a short list by itself and folds a long one behind a filter', async () => {
    renderSection()
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    const toggle = screen.getByRole('button', { name: en['provider.models'] })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(toggle)
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')?.hidden).toBe(true)
    cleanup()

    renderSection({ models: Array.from({ length: 12 }, (_, index) => ({ ...MINI, model: `model-${String(index)}`, name: `Model ${String(index)}` })) })
    await waitFor(() => { expect(row('model-0')).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en['provider.models'], expanded: false }))
    fireEvent.change(screen.getByRole('textbox', { name: en['provider.filter'] }), { target: { value: 'Model 11' } })
    expect([...document.querySelectorAll('[data-model]')]).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: en['provider.filter'] }), { target: { value: 'zzz' } })
    expect(screen.getByText(en['model.searchEmpty'])).toBeTruthy()
  })

  it('keeps the size of a model the provider dropped, so it can be removed', async () => {
    const { form } = renderSection({ value: { providers: { openai: { models: { gone: '345k' } }, other: { models: { x: '1m' } } } } })
    await waitFor(() => { expect(row('gone')).toBeTruthy() })
    expect(within(row('gone')).getByText(en['model.missing'])).toBeTruthy()
    expect(screen.getByText(t('provider.modelsOwn', { count: 1 }))).toBeTruthy()
    choose(within(row('gone')).getByRole('button'), en['model.inheritProvider'])
    await waitFor(() => { expect(row('gone')).toBeNull() })
    expect(form.value().providers).toEqual({ other: { models: { x: '1m' } } })
  })

  it('stays as it is while the models are read again', async () => {
    const models = Array.from({ length: 6 }, (_, index) => ({ ...MINI, model: `model-${String(index)}`, name: `Model ${String(index)}` }))
    const { describeProvider, controller } = renderSection({ models, value: { providers: { openai: { models: { gone: '345k' } } } } })
    const toggle = () => screen.getByRole('button', { name: en['provider.models'] })
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => { expect(row('gone')).toBeTruthy() })
    // Six models and the size of a dropped one are too many to open by themselves.
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle())
    const field = within(row('gone')).getByRole<HTMLInputElement>('textbox')
    fireEvent.change(field, { target: { value: '12' } })

    let answer: (value: object) => void = () => {}
    describeProvider.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    act(() => { controller.refresh() })
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(within(row('gone')).getByRole('textbox')).toBe(field)
    expect(screen.queryByText(en['model.loading'])).toBeNull()
    await act(async () => { answer({ ok: true, value: { provider: 'openai', models: models.slice(1) } }) })
    expect(row('model-0')).toBeNull()
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    expect(within(row('gone')).getByRole('textbox')).toBe(field)
    expect(field.value).toBe('12')
  })

  it('leaves a closed list closed when a new list is short', async () => {
    const { describeProvider, controller } = renderSection({ models: Array.from({ length: 7 }, (_, index) => ({ ...MINI, model: `model-${String(index)}` })) })
    await waitFor(() => { expect(row('model-0')).toBeTruthy() })
    describeProvider.mockResolvedValueOnce({ ok: true, value: { provider: 'openai', models: [] } })
    act(() => { controller.refresh() })
    await waitFor(() => { expect(row('model-0')).toBeNull() })
    expect(screen.getByRole('button', { name: en['provider.models'] }).getAttribute('aria-expanded')).toBe('false')
  })

  it('says when the provider lists no models', async () => {
    renderSection({ models: [] })
    expect(await screen.findByText(en['provider.empty'])).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })
})

describe('immediate writes', () => {
  it('stores a typed size when the field is left, and removes emptied objects', async () => {
    const { form } = renderSection()
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    choose(within(row('gpt-5.6')).getByRole('button'), en['compactAt.custom'])
    const field = within(row('gpt-5.6')).getByRole<HTMLInputElement>('textbox')
    fireEvent.change(field, { target: { value: 'soon' } })
    fireEvent.blur(field)
    expect(within(row('gpt-5.6')).getByText(en['compactAt.invalid'])).toBeTruthy()
    expect(form.mutate).not.toHaveBeenCalled()

    fireEvent.change(field, { target: { value: ' 345k ' } })
    fireEvent.keyDown(field, { key: 'a' })
    expect(form.mutate).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => { expect(form.value().providers).toEqual({ openai: { models: { 'gpt-5.6': '345k' } } }) })
    expect(window('gpt-5.6')).toBe(t('model.ofWindow', { tokens: '345K', window: '1M' }))

    choose(within(row('gpt-5.6')).getByRole('button'), en['model.inheritProvider'])
    await waitFor(() => { expect(form.value().providers).toEqual({}) })
  })

  it('gives a typed size up on Escape without closing what surrounds the field', async () => {
    const { form } = renderSection({ value: { providers: { openai: { compactAt: '345k' } } } })
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    const field = screen.getByRole<HTMLInputElement>('textbox')
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    fireEvent.change(field, { target: { value: '99' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(field.value).toBe('345k')
    expect(outside).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(outside).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', outside)
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('says that a refused write was not stored, until the next one', async () => {
    const { form } = renderSection()
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    form.mutate.mockResolvedValueOnce(false)
    choose(within(row('gpt-5.6')).getByRole('button'), '128K')
    expect((await within(row('gpt-5.6')).findByRole('alert')).textContent).toBe(en['provider.saveFailed'])
    form.mutate.mockResolvedValueOnce(false)
    choose(providerSize(), '128K')
    await waitFor(() => { expect(screen.getAllByText(en['provider.saveFailed'])).toHaveLength(2) })
    choose(providerSize(), '128K')
    await waitFor(() => { expect(screen.getAllByText(en['provider.saveFailed'])).toHaveLength(1) })
    expect(form.value().providers).toEqual({ openai: { compactAt: '128k' } })
  })

  it.each([
    ['the page is read-only', { readOnly: true }, true],
    ['the document takes no writes', {}, false],
  ] as const)('offers no edit while %s', async (_name, options, writable) => {
    const { form } = renderSection({ ...options, value: { providers: { openai: { compactAt: '345k' } } } })
    act(() => { form.publish({ writable }) })
    await waitFor(() => { expect(row('gpt-5.6')).toBeTruthy() })
    expect(screen.getByRole<HTMLInputElement>('textbox').disabled).toBe(true)
    expect(within(row('gpt-5.6')).getByRole<HTMLButtonElement>('button').disabled).toBe(true)
    expect(window('gpt-5.6')).toBe(t('model.ofWindow', { tokens: '345K', window: '1M' }))
  })
})

describe('models that could not be read', () => {
  it('keeps the provider size and reads again on request', async () => {
    const failure = { ok: false, error: new RemoteError('compaction-control/models-unavailable', 'down', { provider: 'openai' }) }
    const { describeProvider } = renderSection({ answer: () => Promise.resolve(failure) })
    expect((await screen.findByRole('alert')).textContent).toBe(en['model.loadFailed'])
    expect(providerSize()).toBeTruthy()
    describeProvider.mockResolvedValue({ ok: true, value: { provider: 'openai', models: [MINI] } })
    fireEvent.click(screen.getByRole('button', { name: en['model.retry'] }))
    await waitFor(() => { expect(row('gpt-5.6-mini')).toBeTruthy() })
    await waitFor(() => { expect(screen.queryByText(en['model.loadFailed'])).toBeNull() }, { timeout: 2_000 })
  })

  it('renders nothing while the Host does not serve the settings', () => {
    const { form } = renderSection()
    act(() => { form.publish({ status: 'unavailable' }) })
    expect(document.querySelector('section')).toBeNull()
  })
})
