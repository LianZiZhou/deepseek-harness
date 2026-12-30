// @vitest-environment jsdom
/** The settings page over a working document: sizes, model menu, prompt templates, and the display gallery. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { COMPACTION_RULES, DEFAULT_COMPACTION_GUIDANCE } from '@deepseek-ai/dsh-compaction/instruction'
import { CompactionSettingsPage, type CompactionSettingsPageProps } from '../src/client/settings/CompactionSettingsPage.tsx'
import { en } from '../src/client/settings/locales.ts'
import { SummaryModelCatalog } from '../src/client/settings/model-catalog.ts'
import { CompactionPageController } from '../src/client/settings/page-controller.ts'
import { MAX_PROMPT_LENGTH, PROMPT_TEMPLATES } from '../src/client/settings/prompt-templates.ts'
import { GROUPS, memoryForm, progressT, t } from './settings-harness.client.ts'
import { renderFactorySlot, renderPage } from './settings-page-harness.client.tsx'

afterEach(cleanup)

/** Open the menu of a named control and choose a row. */
function choose(control: RegExp | string, row: string): void {
  fireEvent.click(screen.getByRole('button', { name: control }))
  fireEvent.click(screen.getByRole('menuitem', { name: row }))
}

async function save(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByText(en.unsaved)).toBeNull() })
}

const COMPACT_AT = new RegExp(`^${en['compactAt.label']}: `)

describe('when to compact', () => {
  it('stores an offered size through the save bar', async () => {
    const { form } = renderPage()
    expect(screen.getByRole('button', { name: COMPACT_AT }).textContent).toBe(en['compactAt.inherit'])
    expect(screen.queryByText(en.unsaved)).toBeNull()
    choose(COMPACT_AT, '272K')
    expect(screen.getByText(en.unsaved)).toBeTruthy()
    await save()
    expect(form.value().compactAt).toBe('272k')
    choose(COMPACT_AT, '272K')
    expect(screen.queryByText(en.unsaved)).toBeNull()
  })

  it('takes a size of the user\'s own and calls it wrong only once the field is left', async () => {
    const { form } = renderPage()
    choose(COMPACT_AT, en['compactAt.custom'])
    const field = screen.getByRole('textbox', { name: t('compactAt.field', { label: en['compactAt.label'] }) })
    await waitFor(() => { expect(document.activeElement).toBe(field) })

    fireEvent.change(field, { target: { value: '9k' } })
    expect(screen.queryByText(en['compactAt.invalid'])).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
    fireEvent.blur(field)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toBe(en['compactAt.invalid'])
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.getByDisplayValue('9k')).toBe(field)

    fireEvent.change(field, { target: { value: '345k' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(field.getAttribute('aria-invalid')).toBeNull()
    await save()
    expect(form.value().compactAt).toBe('345k')
  })

  it('gives the field up when it is left empty or the edit is discarded', () => {
    renderPage({ value: { compactAt: '345k' } })
    fireEvent.change(screen.getByRole('textbox', { name: t('compactAt.field', { label: en['compactAt.label'] }) }), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: en.discard }))
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: t('compactAt.field', { label: en['compactAt.label'] }) })
    expect(field.value).toBe('345k')
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)
    expect(screen.queryByRole('textbox', { name: t('compactAt.field', { label: en['compactAt.label'] }) })).toBeNull()
    expect(screen.getByRole('button', { name: COMPACT_AT }).textContent).toBe(en['compactAt.inherit'])
  })

  it('lists sizes under their names, edits them, removes them, and adds a provider', async () => {
    const { form } = renderPage({ value: { providers: { openai: { compactAt: '200k', models: { 'gpt-5.6': '80%', 'old/one': '345k' } }, gone: { compactAt: '1m' } } } })
    await screen.findByRole('button', { name: 'Compaction threshold for GPT-5.6: 80%' })
    const rows = [...document.querySelectorAll<HTMLElement>('[data-size]')]
    expect(rows.map(row => row.dataset['size'])).toEqual(['openai', 'openai/gpt-5.6', 'openai/old/one', 'gone'])
    expect(within(rows[0]!).getByText(en['sizes.allModels'])).toBeTruthy()
    expect(within(rows[1]!).getByText('OpenAI')).toBeTruthy()

    choose('Compaction threshold for GPT-5.6: 80%', '60%')
    const own = screen.getByRole('textbox', { name: 'Compaction threshold for old/one, custom value' })
    fireEvent.change(own, { target: { value: '1.5m' } })
    fireEvent.blur(own)
    fireEvent.click(screen.getByRole('button', { name: t('sizes.remove', { name: 'gone' }) }))
    choose(en['sizes.add'], 'Ollama')
    await save()

    expect(form.value().providers).toEqual({
      openai: { compactAt: '200k', models: { 'gpt-5.6': '60%', 'old/one': '1.5m' } }, 'local/ollama': { compactAt: '200k' },
    })
    expect(screen.queryByRole('button', { name: en['sizes.add'] })).toBeNull()
  })

  it('offers the long-context sizes in the list only to a model with a 1M window', async () => {
    const { form } = renderPage({ value: { providers: { openai: { compactAt: '200k', models: { 'gpt-5.6': '80%', 'gpt-5.6-mini': '70%' } } } } })
    const offered = async (control: string): Promise<boolean> => {
      fireEvent.click(await screen.findByRole('button', { name: control }))
      const found = screen.queryByRole('menuitem', { name: '400K' }) !== null
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
      await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
      return found
    }
    await waitFor(async () => { expect(await offered('Compaction threshold for GPT-5.6: 80%')).toBe(true) })
    expect(await offered('Compaction threshold for GPT-5.6 mini: 70%')).toBe(false)
    expect(await offered('Compaction threshold for OpenAI: 200K')).toBe(false)
    choose('Compaction threshold for GPT-5.6: 80%', '400K')
    await save()
    expect(form.value().providers).toEqual({ openai: { compactAt: '200k', models: { 'gpt-5.6': '400k', 'gpt-5.6-mini': '70%' } } })
  })

  it('starts an added provider from the size above and closes an unused menu', async () => {
    renderPage({ value: { compactAt: '90%' } })
    const add = await screen.findByRole('button', { name: en['sizes.add'] })
    fireEvent.click(add)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    choose(en['sizes.add'], 'OpenAI')
    expect(screen.getByRole('button', { name: 'Compaction threshold for OpenAI: 90%' })).toBeTruthy()
  })

  it('opens the Providers page only where one is registered', () => {
    const first = renderPage()
    fireEvent.click(screen.getByRole('button', { name: en['sizes.open'] }))
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(first.openProviders).toHaveBeenCalledTimes(1)
    first.view.unmount()
    renderPage({ providersPage: false })
    expect(screen.queryByRole('button', { name: en['sizes.open'] })).toBeNull()
  })

  it('keeps the settings open while they hold unsaved edits, and says why', async () => {
    const { close, openProviders } = renderPage()
    const link = () => screen.getByRole<HTMLButtonElement>('button', { name: en['sizes.open'] })
    expect(link().getAttribute('aria-describedby')).toBeNull()
    choose(COMPACT_AT, '272K')
    expect(link().disabled).toBe(true)
    expect(document.getElementById(link().getAttribute('aria-describedby') ?? '')?.textContent).toBe(en['sizes.openUnsaved'])
    fireEvent.click(link())
    expect(close).not.toHaveBeenCalled()
    expect(openProviders).not.toHaveBeenCalled()
    await save()
    expect(screen.queryByText(en['sizes.openUnsaved'])).toBeNull()
    fireEvent.click(link())
    expect(openProviders).toHaveBeenCalledTimes(1)
  })

  it('says that a save would overwrite a change made elsewhere, then overwrites it', async () => {
    const { form } = renderPage()
    choose(COMPACT_AT, '272K')
    form.storeElsewhere({ op: 'set', path: ['compactAt'], value: '128k' })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    expect(await screen.findByText(en.saveConflict)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(form.value().compactAt).toBe('272k') })
    expect(screen.queryByText(en.saveConflict)).toBeNull()
  })
})

describe('which model writes', () => {
  const MODEL = new RegExp(`^${en['model.label']}: `)

  it('offers effort and fallback only for a model other than the conversation\'s', async () => {
    const { form } = renderPage()
    expect(screen.queryByRole('switch', { name: en['fallback.label'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: MODEL }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'GPT-5.6' }))
    expect(screen.getByRole('button', { name: MODEL }).textContent).toBe('GPT-5.6 · OpenAI')
    choose(new RegExp(`^${en['effort.label']}: `), 'High')
    fireEvent.click(screen.getByRole('switch', { name: en['fallback.label'] }))
    await save()
    expect(form.value()).toMatchObject({ summaryProvider: 'openai', summaryModel: 'gpt-5.6', summaryEffort: 'high', summaryFallback: false })

    choose(MODEL, 'GPT-5.6 mini')
    expect(screen.queryByRole('button', { name: new RegExp(`^${en['effort.label']}: `) })).toBeNull()
    choose(MODEL, en['model.inherit'])
    expect(screen.queryByRole('switch', { name: en['fallback.label'] })).toBeNull()
  })

  it('finds models by name or provider and says when none match', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: MODEL }))
    await screen.findByRole('menuitem', { name: 'GPT-5.6' })
    const search = screen.getByRole('searchbox', { name: en['model.search'] })
    fireEvent.change(search, { target: { value: 'ollama' } })
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Qwen3 8B'])
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText(en['model.searchEmpty'])).toBeTruthy()
  })

  it('keeps a saved model and effort that the catalog no longer lists', async () => {
    const { form } = renderPage({ value: { summaryProvider: 'gone', summaryModel: 'x/y', summaryEffort: 'max' } })
    fireEvent.click(screen.getByRole('button', { name: `${en['model.label']}: x/y · gone` }))
    await screen.findByRole('menuitem', { name: 'GPT-5.6' })
    expect(screen.getByText(en['model.unavailable'])).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'gone/x/y' }))
    expect(screen.queryByText(en.unsaved)).toBeNull()
    expect(screen.getByRole('button', { name: `${en['effort.label']}: max` })).toBeTruthy()
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('reads the catalog again from the open menu after a failure', async () => {
    const { read } = renderPage({ catalog: { ok: false, error: new RemoteError('gateway/internal', 'down', {}) } })
    fireEvent.click(screen.getByRole('button', { name: MODEL }))
    const retry = await screen.findByRole('menuitem', { name: new RegExp(en['model.retry']) })
    read.mockResolvedValue({ ok: true, value: { groups: GROUPS } })
    fireEvent.click(retry)
    expect(read).toHaveBeenCalledTimes(2)
    expect(await screen.findByRole('menuitem', { name: 'GPT-5.6' }, { timeout: 3_000 })).toBeTruthy()
  })
})

describe('how the summary is written', () => {
  const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['prompt.label'] })
  const TEMPLATES = new RegExp(`^${en['prompt.templates']}: `)
  const template = (name: string) => new RegExp(`^${name}`)

  it('shows the prompt in effect, its length, and the rules that follow a custom one', () => {
    renderPage()
    expect(editor().value).toBe(DEFAULT_COMPACTION_GUIDANCE)
    expect(screen.getByText(`${String(DEFAULT_COMPACTION_GUIDANCE.length)} of 20000 characters`)).toBeTruthy()
    expect(screen.queryByText(en['prompt.rules'])).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['prompt.restore'] }).disabled).toBe(true)
    fireEvent.change(editor(), { target: { value: 'Keep every number' } })
    const rules = screen.getByText(en['prompt.rules']).closest('figure')!
    expect(rules.textContent).toContain(COMPACTION_RULES)
    expect(within(rules).queryByRole('textbox')).toBeNull()
  })

  it('marks a prompt over the limit and blocks the save until it is shorter', () => {
    renderPage()
    fireEvent.change(editor(), { target: { value: 'x'.repeat(MAX_PROMPT_LENGTH + 1) } })
    expect(editor().getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe('The prompt is longer than 20000 characters. Shorten it to save.')
    expect(screen.getByText('20001 of 20000 characters')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)
    fireEvent.change(editor(), { target: { value: 'x'.repeat(MAX_PROMPT_LENGTH) } })
    expect(editor().getAttribute('aria-invalid')).toBe('false')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(false)
  })

  it('replaces the prompt with a template and restores the default', async () => {
    const { form } = renderPage()
    fireEvent.click(screen.getByRole('button', { name: TEMPLATES }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(5)
    fireEvent.click(screen.getByRole('menuitem', { name: template(en['template.coding']) }))
    expect(editor().value).toBe(PROMPT_TEMPLATES.coding)
    expect(screen.getByRole('button', { name: `${en['prompt.templates']}: ${en['template.coding']}` })).toBeTruthy()
    // A shipped text needs no undo.
    expect(screen.queryByRole('button', { name: en['prompt.undo'] })).toBeNull()
    await save()
    expect(form.value().prompt).toBe(PROMPT_TEMPLATES.coding)

    fireEvent.click(screen.getByRole('button', { name: TEMPLATES }))
    fireEvent.click(screen.getByRole('menuitem', { name: template(en['template.coding']) }))
    expect(screen.queryByText(en.unsaved)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['prompt.restore'] }))
    expect(editor().value).toBe(DEFAULT_COMPACTION_GUIDANCE)
    await save()
    expect(form.value().prompt).toBe('')
  })

  it('gives the user\'s own prompt back after a template replaced it', () => {
    renderPage()
    fireEvent.change(editor(), { target: { value: 'Keep every number' } })
    expect(screen.getByRole('button', { name: `${en['prompt.templates']}: ${en['compactAt.custom']}` })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: TEMPLATES }))
    fireEvent.click(screen.getByRole('menuitem', { name: template(en['template.brief']) }))
    expect(screen.getByText(en['prompt.replaced'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['prompt.undo'] }))
    expect(editor().value).toBe('Keep every number')
    expect(screen.queryByText(en['prompt.replaced'])).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['prompt.restore'] }))
    fireEvent.change(editor(), { target: { value: 'Something else' } })
    // An edit made after the template is the user's again, so the undo would lose it.
    expect(screen.queryByRole('button', { name: en['prompt.undo'] })).toBeNull()
  })
})

describe('what to show', () => {
  /** Lets a spec decide which previews are on screen. */
  const observers: { readonly element: Element; readonly report: (shown: boolean) => void; connected: boolean }[] = []

  beforeEach(() => { observers.length = 0 })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('offers seven displays as one radio group, each with a picture that is not announced', async () => {
    const { form } = renderPage()
    const group = screen.getByRole('radiogroup', { name: en['display.label'] })
    const options = within(group).getAllByRole<HTMLInputElement>('radio')
    expect(options.map(option => option.value)).toEqual(['stream', 'meter', 'bar', 'steps', 'outline', 'fold', 'line'])
    expect(options.map(option => option.checked)).toEqual([true, false, false, false, false, false, false])
    // The large preview of the chosen one with every display behind it, which holds the height, and seven options.
    const pictures = [...document.querySelectorAll<HTMLElement>('[data-compaction-display]')]
    expect(pictures).toHaveLength(15)
    for (const picture of pictures) expect(picture.closest('[aria-hidden="true"][inert]')).not.toBeNull()
    expect(pictures[0]?.dataset['compactionDisplay']).toBe('stream')

    fireEvent.click(within(group).getByRole('radio', { name: progressT('display.fold') }))
    expect(document.querySelector<HTMLElement>('[data-compaction-display]')?.dataset['compactionDisplay']).toBe('fold')
    await save()
    expect(form.value().display).toBe('fold')
  })

  it('shows one still moment of the run under reduced motion', () => {
    const observe = vi.fn()
    vi.stubGlobal('IntersectionObserver', vi.fn(function () { return { observe, disconnect: vi.fn() } }))
    renderPage()
    expect(observe).not.toHaveBeenCalled()
    const stages = [...document.querySelectorAll<HTMLElement>('[data-compaction-display]')].map(picture => picture.dataset['stage'])
    expect(new Set(stages)).toEqual(new Set(['writing']))
  })

  it('moves only the previews on screen, and stops with the last one', () => {
    vi.useFakeTimers()
    vi.stubGlobal('IntersectionObserver', class {
      private readonly entry: typeof observers[number][] = []
      constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(element: Element) {
        const report = (shown: boolean): void => { act(() => { this.report([{ isIntersecting: shown }]) }) }
        const observer = { element, report, connected: true }
        this.entry.push(observer)
        observers.push(observer)
      }
      disconnect() { for (const observer of this.entry) observer.connected = false }
    })
    const { moving } = renderMoving()
    expect(observers).toHaveLength(8)
    expect(vi.getTimerCount()).toBe(0)

    observers[0]!.report(true)
    observers[1]!.report(true)
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(moving(0)).toBe('writing')
    observers[0]!.report(false)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => { vi.advanceTimersByTime(8_000) })
    expect(moving(1)).toBe('writing')
    vi.restoreAllMocks()
    act(() => { vi.advanceTimersByTime(8_000) })
    expect(moving(1)).toBe('done')
    observers[1]!.report(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  /** Render the page for a reader who did not ask for reduced motion. */
  function renderMoving() {
    const ctx = new Context()
    const form = memoryForm()
    void new TestRemote(ctx, { models: { catalog: () => new Promise(() => {}) } })
    const { hooks, ...actions } = new CompactionPageController(form.scope, new SummaryModelCatalog(ctx)).inject()
    render(<CompactionSettingsPage {...{
      ...actions, t, progressT, renderFactorySlot, close: vi.fn(), openProviders: vi.fn(),
      useCompactionPage: bindSnapshotSelector(hooks.compactionPage),
      useModelCatalog: bindSnapshotSelector(hooks.modelCatalog),
      ensureModelFacts: vi.fn(),
      useModelFacts: bindSnapshotSelector(createSnapshotStore(new Map())),
      ensureUsage: vi.fn(),
      updateUsage: vi.fn(),
      useUsage: bindSnapshotSelector(createSnapshotStore({ busy: false, failed: false })),
      useProvidersPage: bindSnapshotSelector(createSnapshotStore(false)),
      useMediaQuery: () => false,
    } as CompactionSettingsPageProps} />)
    return {
      moving: (index: number) => observers[index]?.element.querySelector<HTMLElement>('[data-stage]')?.dataset['stage'],
    }
  }
})

describe('a document that takes no edits', () => {
  it('disables every control of a read-only document', () => {
    const { form } = renderPage({ value: { compactAt: '345k', summaryProvider: 'openai', summaryModel: 'gpt-5.6', providers: { openai: { compactAt: '1m' } } } })
    act(() => { form.publish({ writable: false }) })
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    const controls = [...document.querySelectorAll<HTMLInputElement>('button, input, textarea')]
      .filter(control => control.closest('[inert]') === null && control.textContent !== en['sizes.open'])
    expect(controls.length).toBeGreaterThan(10)
    expect(controls.filter(control => !control.disabled)).toEqual([])
  })

  it('says when the settings are not loaded', () => {
    const { form } = renderPage()
    act(() => { form.publish({ status: 'unavailable' }) })
    expect(screen.getByText(en.unavailable)).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})
