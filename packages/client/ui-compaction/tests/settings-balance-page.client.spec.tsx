// @vitest-environment jsdom
/** The balance on the settings page: presets, the estimate, the four settings, the size for one model, reference figures, and tips. */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import { en } from '../src/client/settings/locales.ts'
import { LARGE, MINI, SMALL, t, TINY, UNKNOWN } from './settings-harness.client.ts'
import { renderPage } from './settings-page-harness.client.tsx'

afterEach(cleanup)

const GROK = { id: 'grok-4.7', name: 'Grok 4.7' }
const GROK_FACTS = { ...LARGE, model: 'grok-4.7', contextWindow: 500_000, maxThresholdTokens: 436_000 }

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
const plot = (): HTMLElement => screen.getByRole('img', { name: /^Estimate for a task of 240 steps/ })

async function renderBalance(options: Parameters<typeof renderPage>[0] = {}) {
  const page = renderPage({ catalog: CATALOG, facts: FACTS, ...options })
  await screen.findByRole('button', { name: new RegExp(`^${en['estimate.model']}: `) })
  await waitFor(() => { expect(screen.queryByText(/the estimate uses/)).toBeNull() })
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
    expect(document.getElementById(cheaper.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/Estimated cost: about \d+% lower · summaries: \d+$/)
  })
})

describe('the estimate', () => {
  it('compares the staged choice with the default once they differ', async () => {
    await renderBalance()
    expect(plot().getAttribute('aria-label')).toMatch(/^Estimate for a task of 240 steps\. Summaries: 2, largest context: 25\dK, cost: about the same$/)
    expect(screen.getByText(en['estimate.reference'])).toBeTruthy()
    expect(plot().querySelectorAll('path')).toHaveLength(1)

    fireEvent.click(radio(en['balance.heading'], en['preset.cheaper']))
    expect(plot().querySelectorAll('path')).toHaveLength(2)
    expect(plot().getAttribute('aria-label')).toMatch(/largest context: 1[45]\dK, cost: about \d+% lower$/)
    expect(screen.getByText(t('estimate.summaries.note', { count: 2 }))).toBeTruthy()
    expect(within(plot()).getByText(t('estimate.threshold', { size: '150K' }))).toBeTruthy()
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
    expect(plot().getAttribute('aria-label')).toMatch(/Summaries: \d{2,}/)
    expect(dots()).toBe(0)
  })

  it('estimates for another model from the menu', async () => {
    const small = { ...MINI, contextWindow: 128_000, defaultThresholdTokens: 90_154 }
    const { describeProvider } = await renderBalance({ facts: { openai: [LARGE, small] } })
    expect(describeProvider).toHaveBeenCalledWith('openai')
    fireEvent.click(screen.getByRole('button', { name: `${en['estimate.model']}: GPT-5.6` }))
    fireEvent.change(screen.getByRole('searchbox', { name: en['model.search'] }), { target: { value: 'mini' } })
    expect(screen.queryByRole('menuitem', { name: 'GPT-5.6' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'GPT-5.6 mini' }))
    expect(within(plot()).getByText(t('estimate.threshold', { size: '90K' }))).toBeTruthy()
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('shows an example without a known model, and says when a model never compacts by size', async () => {
    renderPage({ catalog: { ok: true, value: { groups: [] } } })
    expect(screen.getByText(/the estimate uses 1M/)).toBeTruthy()
    expect(plot()).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp(`^${en['estimate.model']}`) })).toBeNull()
    cleanup()
    await renderBalance({ facts: { openai: [{ ...TINY, model: 'gpt-5.6' }] } })
    expect(screen.getAllByText(en['estimate.never']).length).toBeGreaterThan(1)
    expect(screen.queryByRole('img', { name: /^Estimate for a task/ })).toBeNull()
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

describe('the size for one model', () => {
  const block = () => within(screen.getByRole('group', { name: en['modelSize.title'] }))
  const tier = (name: string): HTMLInputElement => radio(en['modelSize.cards'], name)
  const detail = (name: string): string => document.getElementById(tier(name).getAttribute('aria-describedby') ?? '')?.textContent ?? ''
  /** 目录和模型信息里只有一个模型，新对话默认用它。 */
  const only = (facts: CompactionModelFacts, provider = 'openai') => ({
    catalog: { ok: true, value: {
      default: { provider, model: facts.model },
      groups: [{ id: provider, name: provider, models: [{ id: facts.model, name: facts.model }] }],
    } },
    facts: { [provider]: [facts] },
  })

  it('stages a size for the selected model alone, and takes it back', async () => {
    const { form } = await renderBalance({ value: { providers: { openai: { models: { 'gpt-5.6-mini': '128k' } } } } })
    expect(block().getByText(t('modelSize.now.default', { size: '256K' }))).toBeTruthy()
    expect(block().getByText(t('modelSize.window', { window: '1M', max: '936K' }))).toBeTruthy()
    expect(tier(en['modelSize.inherit']).checked).toBe(true)
    expect(tier(t('modelSize.balanced', { size: '400K' })).checked).toBe(false)

    fireEvent.click(tier(t('modelSize.balanced', { size: '400K' })))
    expect(block().getByText(t('modelSize.now.model', { size: '400K' }))).toBeTruthy()
    expect(within(plot()).getByText(t('estimate.threshold', { size: '400K' }))).toBeTruthy()
    expect(form.mutate).not.toHaveBeenCalled()
    await save()
    expect(form.value()).toMatchObject({ compactAt: '', providers: { openai: { models: { 'gpt-5.6-mini': '128k', 'gpt-5.6': '400k' } } } })

    fireEvent.click(tier(en['modelSize.inherit']))
    await save()
    expect(form.value().providers).toEqual({ openai: { models: { 'gpt-5.6-mini': '128k' } } })
  })

  it('says what each size costs and which price step it passes', async () => {
    await renderBalance()
    expect(detail(t('modelSize.saving', { size: '256K' }))).not.toContain('all its input')
    expect(detail(t('modelSize.saving', { size: '256K' }))).toMatch(/Estimated cost: about the same · summaries: 2$/)
    expect(detail(t('modelSize.balanced', { size: '400K' }))).toContain(t('advice.price', { above: '272K', factor: 2 }))
    expect(detail(t('modelSize.long', { size: '800K' }))).toMatch(/Estimated cost: about \d+% higher · summaries: 0$/)
    expect(block().getByText(en['modelSize.note'])).toBeTruthy()
  })

  it('says how far a model lowers a size, on the card and for the stored size', async () => {
    await renderBalance({ ...only({ ...LARGE, maxThresholdTokens: 700_000 }), value: { providers: { openai: { models: { 'gpt-5.6': '800k' } } } } })
    expect(tier(t('modelSize.long', { size: '800K' })).checked).toBe(true)
    expect(detail(t('modelSize.long', { size: '800K' }))).toContain(t('model.lowered', { from: '800K', to: '700K' }))
    expect(block().getByText(t('modelSize.now.model', { size: '700K' }))).toBeTruthy()
    expect(block().getAllByText(t('model.lowered', { from: '800K', to: '700K' }))).toHaveLength(2)
  })

  it('names the setting that a model without a size of its own follows', async () => {
    await renderBalance({ value: { compactAt: '300k', providers: { openai: { compactAt: '200k' } } } })
    expect(block().getByText(t('modelSize.now.provider', { size: '200K' }))).toBeTruthy()
    expect(detail(en['modelSize.inherit'])).toContain(t('modelSize.inherit.description', { size: '200K' }))
    fireEvent.click(block().getByRole('button', { name: t('advice.show', { name: 'Grok 4.7' }) }))
    expect(block().getByText(t('modelSize.now.global', { size: '300K' }))).toBeTruthy()
  })

  it('offers no long-context size to a smaller window, but shares the model with the estimate', async () => {
    await renderBalance()
    fireEvent.click(block().getByRole('button', { name: 'Model to set: GPT-5.6' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'GPT-5.6 mini' }))
    expect(screen.getByRole('button', { name: `${en['estimate.model']}: GPT-5.6 mini` })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: en['modelSize.cards'] })).toBeNull()
    expect(block().getByText(t('modelSize.small', { window: '1M' }))).toBeTruthy()
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it.each([
    [UNKNOWN, en['model.unknown']], [TINY, en['model.never']], [SMALL, en['model.neverDefault']],
  ])('says why $model does not compact', async (facts, text) => {
    renderPage(only(facts))
    await waitFor(() => { expect(block().getByText(text)).toBeTruthy() })
    expect(screen.queryByRole('radiogroup', { name: en['modelSize.cards'] })).toBeNull()
  })

  it('says when the facts of the model could not be read', async () => {
    renderPage({ catalog: CATALOG, facts: {} })
    await waitFor(() => { expect(block().getByText(en['modelSize.missing'])).toBeTruthy() })
    expect(block().queryByText(en['advice.title'])).toBeNull()
  })

  it('waits for a model to be chosen where new conversations have no default', async () => {
    renderPage()
    const menu = await screen.findByRole('button', { name: `${en['modelSize.model']}: ${en['modelSize.choose']}` })
    fireEvent.click(menu)
    fireEvent.click(screen.getByRole('menuitem', { name: 'GPT-5.6' }))
    await waitFor(() => { expect(block().getByText(t('modelSize.now.default', { size: '256K' }))).toBeTruthy() })
  })
})

describe('reference figures', () => {
  const list = () => within(screen.getByRole('list', { name: en['advice.title'] }))
  const others = () => within(screen.getByRole('list', { name: en['advice.others'] }))

  it('switches to a model by its name and stages the size for it, with the reason and its source', async () => {
    const { form } = await renderBalance()
    const grok = others().getByRole('button', { name: t('advice.show', { name: 'Grok 4.7' }) })
    expect(grok.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(grok)
    expect(grok.getAttribute('aria-pressed')).toBe('true')

    const use = list().getByRole('button', { name: t('advice.useFor', { size: '190K', name: 'Grok 4.7' }) })
    const row = use.closest('li')!
    expect(row.textContent).toContain(t('advice.price.from', { above: '200K', factor: 2 }))
    expect(within(row).getByText('Pricing')).toBeTruthy()
    expect(within(row).getByRole('link', { name: 'Source: docs.grok.com' }).getAttribute('rel')).toBe('noreferrer noopener')
    use.focus()
    fireEvent.click(use)
    expect(use.textContent).toBe(t('advice.used', { size: '190K' }))
    expect(use.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(use)
    await save()
    fireEvent.click(use)
    expect(screen.queryByText(en.unsaved)).toBeNull()
    expect(form.value().providers).toEqual({ xai: { models: { 'grok-4.7': '190k' } } })
  })

  it('lists every model that shares a figure by its own name, and leaves out one whose default stays below its step', async () => {
    const models = [GROK, { id: 'grok-4.6', name: 'Grok 4.6' }, { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }, { id: 'gpt-5.6', name: 'GPT-5.6' }]
    renderPage({
      catalog: { ok: true, value: { groups: [{ id: 'mix', name: 'Mix', models }] } },
      facts: { mix: models.map(model => ({ ...LARGE, model: model.id })) },
    })
    await screen.findByRole('list', { name: en['advice.others'] })
    expect(others().getAllByRole('listitem').map(item => within(item).getAllByRole('button').map(button => button.textContent))).toEqual([
      ['Grok 4.7', 'Grok 4.6'], ['DeepSeek V4 Pro'],
    ])
    expect(others().getByText(/about 92% at 128K, about 82% at 256K/)).toBeTruthy()
  })

  it('offers the default of a tool, but not the window of a setup example', async () => {
    const flash = { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }
    await renderBalance({
      catalog: { ok: true, value: {
        default: { provider: 'openai', model: 'gpt-5.6' },
        groups: [...CATALOG.value.groups, { id: 'deepseek', name: 'DeepSeek', models: [flash] }],
      } },
      facts: { ...FACTS, deepseek: [{ ...LARGE, model: flash.id }] },
    })
    const tool = list().getByText('Tool default').closest('li')!
    expect(tool.textContent).toContain(t('advice.tool', { tool: 'Codex' }))
    expect(within(tool).getByRole('button', { name: t('advice.useFor', { size: '900K', name: 'GPT-5.6' }) })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Model to set: GPT-5.6' }))
    fireEvent.click(screen.getByRole('menuitem', { name: flash.name }))
    const example = (await screen.findByText('Setup example')).closest('li')!
    expect(within(example).getByRole('link', { name: 'Source: api-docs.deepseek.com' })).toBeTruthy()
    expect(within(example).queryByRole('button')).toBeNull()
  })

  it('says when nothing is on file for the model', async () => {
    const facts = { ...LARGE, model: 'qwen3:8b' }
    renderPage({
      catalog: { ok: true, value: {
        default: { provider: 'local', model: facts.model }, groups: [{ id: 'local', name: 'Local', models: [{ id: facts.model, name: 'Qwen3 8B' }] }],
      } },
      facts: { local: [facts] },
    })
    expect(await screen.findByText(en['advice.none'])).toBeTruthy()
    expect(screen.queryByRole('list', { name: en['advice.title'] })).toBeNull()
    expect(screen.queryByText(en['advice.others'])).toBeNull()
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
