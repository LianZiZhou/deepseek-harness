// @vitest-environment jsdom
/** The balance on the settings page: presets, the estimate, the four settings, advice for models, and tips. */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/settings/locales.ts'
import { LARGE, MINI, TINY } from './settings-harness.client.ts'
import { renderPage } from './settings-page-harness.client.tsx'

afterEach(cleanup)

const GROK = { id: 'grok-4.7', name: 'Grok 4.7' }
const GROK_FACTS = { ...LARGE, model: 'grok-4.7', contextWindow: 500_000 }

/** A catalog with a default model and one model that has a better size. */
const CATALOG = {
  ok: true,
  value: {
    default: { provider: 'openai', model: 'gpt-5.6' },
    groups: [
      { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5.6', name: 'GPT-5.6' }, { id: 'gpt-5.6-mini', name: 'GPT-5.6 mini' }] },
      { id: 'xai', name: 'xAI', models: [GROK] },
    ],
  },
}
const FACTS = { openai: [LARGE, MINI], xai: [GROK_FACTS] }

const group = (name: string): HTMLElement => screen.getByRole('radiogroup', { name })
const radio = (name: string, option: string): HTMLInputElement => within(group(name)).getByRole<HTMLInputElement>('radio', { name: option })
const plot = (): HTMLElement => screen.getByRole('img', { name: /^Over a task of 240 steps/ })

async function renderBalance(options: Parameters<typeof renderPage>[0] = {}) {
  const page = renderPage({ catalog: CATALOG, facts: FACTS, ...options })
  await screen.findByRole('button', { name: /^Model to estimate for: / })
  await waitFor(() => { expect(screen.queryByText(/is not known yet/)).toBeNull() })
  return page
}

async function save(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByText(en.unsaved)).toBeNull() })
}

describe('presets', () => {
  it('starts from the default and stages everything a preset sets', async () => {
    const { form } = await renderBalance()
    expect(radio(en['balance.heading'], en['preset.balanced']).checked).toBe(true)
    fireEvent.click(radio(en['balance.heading'], en['preset.cheaper']))
    expect(radio(en['keep.recent'], en['amount.less']).checked).toBe(true)
    await save()
    expect(form.value()).toMatchObject({ compactAt: '150k', keepRecent: 'less', keepUserMessages: 'standard', background: true })

    fireEvent.click(radio(en['balance.heading'], en['preset.faithful']))
    await save()
    expect(form.value()).toMatchObject({ compactAt: '', keepRecent: 'standard', keepUserMessages: 'more', background: false })
    fireEvent.click(radio(en['balance.heading'], en['preset.balanced']))
    await save()
    expect(form.value()).toMatchObject({ compactAt: '', keepUserMessages: 'standard', background: true, trimToolResults: true })
  })

  it('says when the settings match no preset, and what the others would cost', async () => {
    await renderBalance({ value: { trimToolResults: false } })
    expect(within(group(en['balance.heading'])).getAllByRole<HTMLInputElement>('radio').some(card => card.checked)).toBe(false)
    expect(screen.getByText(en['preset.own'])).toBeTruthy()
    const cheaper = radio(en['balance.heading'], en['preset.cheaper'])
    expect(document.getElementById(cheaper.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/Cost: about \d+% less · compactions: \d+$/)
  })
})

describe('the estimate', () => {
  it('compares the staged choice with the default once they differ', async () => {
    await renderBalance()
    expect(plot().getAttribute('aria-label')).toMatch(/^Over a task of 240 steps, compactions: 2, largest context: 25\dK, cost: unchanged$/)
    expect(screen.getByText(en['estimate.reference'])).toBeTruthy()
    expect(plot().querySelectorAll('path')).toHaveLength(1)

    fireEvent.click(radio(en['balance.heading'], en['preset.cheaper']))
    expect(plot().querySelectorAll('path')).toHaveLength(2)
    expect(plot().getAttribute('aria-label')).toMatch(/largest context: 1[45]\dK, cost: about \d+% less$/)
    expect(screen.getByText('Default: 2; each one loses some detail')).toBeTruthy()
    expect(within(plot()).getByText('Compacts at 150K')).toBeTruthy()
  })

  it('reads one request under the pointer', async () => {
    await renderBalance({ value: { compactAt: '150k' } })
    const box = plot()
    fireEvent.pointerMove(box, { clientX: 10 })
    expect(within(box).queryByText(/^Step /)).toBeNull()
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 239 } as DOMRect)
    fireEvent.pointerMove(box, { clientX: 0 })
    expect(within(box).getByText('Step 1').parentElement?.textContent).toBe('Step 1Current choice 19KDefault 19K')
    fireEvent.pointerMove(box, { clientX: 500 })
    expect(within(box).getByText('Step 240')).toBeTruthy()
    fireEvent.pointerLeave(box)
    expect(within(box).queryByText(/^Step /)).toBeNull()
  })

  it('reads one size while the default is chosen', async () => {
    await renderBalance()
    const box = plot()
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 239 } as DOMRect)
    fireEvent.pointerMove(box, { clientX: 0 })
    expect(within(box).getByText('Step 1').parentElement?.textContent).toBe('Step 1Current choice 19K')
  })

  it('marks each summary unless there are too many to tell apart', async () => {
    await renderBalance()
    const dots = (): number => plot().querySelectorAll('[class*="dot"]').length
    expect(dots()).toBe(2)
    cleanup()
    await renderBalance({ value: { compactAt: '40k' } })
    expect(plot().getAttribute('aria-label')).toMatch(/compactions: \d{2,}/)
    expect(dots()).toBe(0)
  })

  it('estimates for another model from the menu', async () => {
    const small = { ...MINI, contextWindow: 128_000, defaultThresholdTokens: 90_154 }
    const { describeProvider } = await renderBalance({ facts: { openai: [LARGE, small] } })
    expect(describeProvider).toHaveBeenCalledWith('openai')
    fireEvent.click(screen.getByRole('button', { name: 'Model to estimate for: GPT-5.6' }))
    fireEvent.change(screen.getByRole('searchbox', { name: en['model.search'] }), { target: { value: 'mini' } })
    expect(screen.queryByRole('menuitem', { name: 'GPT-5.6' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'GPT-5.6 mini' }))
    expect(within(plot()).getByText('Compacts at 90K')).toBeTruthy()
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('shows an example without a known model, and says when a model never compacts by size', async () => {
    renderPage({ catalog: { ok: true, value: { groups: [] } } })
    expect(screen.getByText(/so 1M stands in/)).toBeTruthy()
    expect(plot()).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Model to estimate for/ })).toBeNull()
    cleanup()
    await renderBalance({ facts: { openai: [{ ...TINY, model: 'gpt-5.6' }] } })
    expect(screen.getAllByText(en['estimate.never']).length).toBeGreaterThan(1)
    expect(screen.queryByRole('img', { name: /^Over a task/ })).toBeNull()
  })
})

describe('what stays after a compaction', () => {
  it('stores each setting and shows how much stays', async () => {
    const { form } = await renderBalance()
    expect(within(group(en['keep.words'])).getByText('Up to 33K')).toBeTruthy()
    expect(within(group(en['keep.recent'])).getByText(en['keep.nothing'])).toBeTruthy()
    fireEvent.click(radio(en['keep.words'], en['amount.more']))
    fireEvent.click(radio(en['keep.recent'], en['amount.none']))
    fireEvent.click(radio(en['trim.label'], en['trim.false']))
    fireEvent.click(radio(en['background.label'], en['background.false']))
    await save()
    expect(form.value()).toMatchObject({ keepUserMessages: 'more', keepRecent: 'none', trimToolResults: false, background: false })
  })

  it('leaves the pictures out of the accessible names', async () => {
    await renderBalance()
    for (const setting of [en['keep.words'], en['keep.recent'], en['trim.label'], en['background.label']]) {
      const cards = within(group(setting)).getAllByRole('radio')
      expect(cards.map(card => card.closest('label')?.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(cards.map(() => ''))
    }
    expect(radio(en['trim.label'], en['trim.true']).closest('label')?.querySelectorAll('svg path')).toHaveLength(1)
  })
})

describe('advice', () => {
  it('stages a better size for the models it names, with the reason and its source', async () => {
    const { form } = await renderBalance()
    const use = await screen.findByRole('button', { name: 'Use 190K for Grok 4.7' })
    const row = use.closest('li')!
    expect(row.textContent).toContain('Above 200K, all input of a request costs 2× as much')
    expect(within(row).getByRole('link', { name: 'Source: docs.grok.com' }).getAttribute('rel')).toBe('noreferrer noopener')
    fireEvent.click(use)
    expect(screen.queryByRole('button', { name: 'Use 190K for Grok 4.7' })).toBeNull()
    expect(within(row).getByText('Set to 190K')).toBeTruthy()
    await save()
    expect(form.value().providers).toEqual({ xai: { models: { 'grok-4.7': '190k' } } })
  })

  it('names one of several models, and shows figures from a paper', async () => {
    const models = [GROK, { id: 'grok-4.6', name: 'Grok 4.6' }, { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }]
    renderPage({
      catalog: { ok: true, value: { groups: [{ id: 'mix', name: 'Mix', models }] } },
      facts: { mix: models.map(model => ({ ...LARGE, model: model.id })) },
    })
    expect(await screen.findByRole('button', { name: 'Use 190K for Grok 4.7 and others, 2 models' })).toBeTruthy()
    expect(screen.getByText(/^Finds about 92% of earlier details at 128K, about 82% at 256K/)).toBeTruthy()
  })

  it('says when the default fits every model', async () => {
    renderPage()
    expect(await screen.findByText(en['advice.none'])).toBeTruthy()
  })
})

describe('tips', () => {
  it('links every tip to its source', () => {
    renderPage()
    const tips = screen.getByRole('region', { name: en['tips.heading'] })
    expect(within(tips).getAllByRole('listitem')).toHaveLength(5)
    expect(within(tips).getAllByRole('link').every(link => link.getAttribute('href')?.startsWith('https://'))).toBe(true)
  })
})
