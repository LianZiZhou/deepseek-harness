// @vitest-environment jsdom
/** The Subagent page as the Plugins page renders it: both sections on one page with one save. */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SubagentCard, type SubagentCardProps } from '../src/client/SubagentCard.tsx'
import type { SubagentLimitsCardState } from '../src/client/subagent-limits-card-controller.ts'
import type { SettingsFieldState, SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SubagentModelCandidate, SubagentModelSelectionCardState } from '../src/client/subagent-model-selection-card-controller.ts'
import { en } from '../src/client/locales.ts'

// jsdom has no layout to scroll.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
afterEach(cleanup)

const t = ((key: keyof typeof en, params: Readonly<Record<string, string>> = {}) => (
  en[key].replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '')
)) as SubagentCardProps['t']

/** One catalog row, listed unless a test says otherwise. */
function candidate(provider: string, model: string, rest: Partial<SubagentModelCandidate> = {}): SubagentModelCandidate {
  return {
    key: `${provider}\0${model}`, provider, model, providerName: provider, modelName: model,
    available: true, reasoning: false, images: false, ...rest,
  }
}

const settled: SettingsFormShell = {
  available: true,
  writable: true,
  dirty: false,
  invalid: false,
  saving: false,
  failed: false,
}

function field(text: string, rest: Partial<SettingsFieldState> = {}): SettingsFieldState {
  return { text, overridden: false, invalid: false, ...rest }
}

/** The Plugins page asks a configuration entry for its one-liner or its form; every page renders as `page` unless a test says otherwise. */
type ConfigView = 'summary' | 'page'

function renderSubagent(
  limitState: Partial<SubagentLimitsCardState> = {},
  modelState: Partial<SubagentModelSelectionCardState> = {},
  view: ConfigView = 'page',
) {
  const limits = createSnapshotStore<SubagentLimitsCardState>({
    ...settled,
    maxDepth: field('3'),
    maxActiveSubagents: field('8'),
    ...limitState,
  })
  const models = createSnapshotStore<SubagentModelSelectionCardState>({
    ...settled,
    enabled: false,
    allowParentModel: true,
    candidates: [],
    selectedKeys: new Set(),
    savedKeys: new Set(),
    draftGeneration: 0,
    defaultCandidates: [],
    defaultKey: undefined,
    catalogStatus: 'idle',
    catalogLoaded: true,
    catalogFailures: [],
    conflicted: false,
    ...modelState,
  })
  const actions = {
    editLimit: vi.fn(),
    resetLimit: vi.fn(),
    toggleEnabled: vi.fn(),
    toggleParentModel: vi.fn(),
    selectModels: vi.fn(),
    retryCatalog: vi.fn(),
    selectDefault: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
  }
  const props = {
    ...actions,
    view,
    t,
    useSubagentLimitsCard: bindSnapshotSelector(limits),
    useSubagentModelSelectionCard: bindSnapshotSelector(models),
  } as SubagentCardProps
  render(<SubagentCard {...props} />)
  return { actions, limits, models }
}

function renderSubagentModelSelection(state: Partial<SubagentModelSelectionCardState> = {}, view: ConfigView = 'page') {
  return renderSubagent({ available: false }, state, view).actions
}

describe('Subagent model selection fields', () => {
  it('renders the default-off preference in its staged plugin card', () => {
    const actions = renderSubagentModelSelection()

    const control = screen.getByRole('switch', { name: en.subagentModelSelectionToggle })
    expect(control.getAttribute('aria-checked')).toBe('false')
    const picker = screen.getByLabelText(en.subagentDefaultModel)
    expect(control.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click(control)

    expect(actions.toggleEnabled).toHaveBeenCalledOnce()
  })

  it('stages the default route from grouped candidates, including a saved unavailable route', () => {
    const { actions, models } = renderSubagent({ available: false }, {
      catalogStatus: 'ready',
      defaultKey: 'legacy\0old',
      defaultCandidates: [
        candidate('alpha', 'fast', { providerName: 'Alpha API', modelName: 'Fast' }),
        candidate('legacy', 'old', { available: false }),
      ],
    })

    const picker = screen.getByRole('button', { name: `${en.subagentDefaultModel} legacy/old` })
    fireEvent.click(picker)
    const menu = within(screen.getByRole('menu'))
    expect(menu.getByText('Alpha API')).toBeTruthy()
    expect(menu.getByText(en.subagentModelSelectionUnavailableGroup)).toBeTruthy()
    expect(menu.getByRole('menuitem', { name: 'Fast · Alpha API' })).toBeTruthy()
    fireEvent.click(menu.getByRole('menuitem', { name: 'legacy/old' }))
    expect(actions.selectDefault).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Fast · Alpha API' }))
    act(() => { models.set({ ...models.getSnapshot(), defaultKey: 'alpha\0fast' }) })
    expect(screen.getByRole('button', { name: `${en.subagentDefaultModel} Fast · Alpha API` })).toBe(picker)
    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit }))
    expect(actions.selectDefault.mock.calls).toEqual([['alpha\0fast'], [undefined]])
  })

  it('closes the default model menu when write access changes', () => {
    const { models } = renderSubagent()
    const picker = screen.getByLabelText(en.subagentDefaultModel)
    fireEvent.click(picker)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(picker)
    act(() => { models.set({ ...models.getSnapshot(), writable: false }) })
    expect(screen.queryByRole('menu')).toBeNull()
    act(() => { models.set({ ...models.getSnapshot(), writable: true }) })
    expect(picker.getAttribute('aria-expanded')).toBe('false')
  })

  it('stages the whole selection when a model of a provider group is ticked', () => {
    const actions = renderSubagentModelSelection({
      enabled: true,
      candidates: [
        candidate('alpha', 'fast', { providerName: 'Alpha API', modelName: 'Fast' }),
        candidate('alpha', 'deep', { providerName: 'Alpha API', modelName: 'Deep' }),
      ],
      selectedKeys: new Set(['alpha\0fast']),
      catalogStatus: 'ready',
    })

    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
    const tree = within(screen.getByRole('tree', { name: en.subagentModelSelectionAllowed }))
    expect(tree.getByRole('treeitem', { name: 'Alpha API, 1 of 2 selected' }).getAttribute('aria-checked')).toBe('mixed')
    expect(tree.getByRole('treeitem', { name: /Fast/ }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(tree.getByRole('treeitem', { name: /Deep/ }))
    expect(actions.selectModels).toHaveBeenCalledExactlyOnceWith(new Set(['alpha\0fast', 'alpha\0deep']))
  })

  it('lists the parent before the providers and locks whichever choice is the default', () => {
    const fast = candidate('alpha', 'fast', { providerName: 'Alpha', modelName: 'Fast' })
    const { actions, models } = renderSubagent({}, {
      enabled: true, catalogStatus: 'ready', candidates: [fast, candidate('alpha', 'deep')], defaultCandidates: [fast],
    })
    const parent = screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })
    const tree = within(screen.getByRole('tree', { name: en.subagentModelSelectionAllowed }))
    const row = () => tree.getByRole('treeitem', { name: /^Fast/ })
    expect(parent.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(parent).toHaveProperty('checked', true)
    expect(parent).toHaveProperty('disabled', true)
    expect(screen.getByText(en.subagentModelListDefault)).toBeTruthy()
    expect(row().getAttribute('aria-checked')).toBe('false')

    act(() => { models.set({ ...models.getSnapshot(), defaultKey: fast.key, allowParentModel: false }) })
    expect(row().getAttribute('aria-checked')).toBe('true')
    expect(row().getAttribute('aria-label')).toContain(en.subagentModelListDefault)
    expect(parent).toHaveProperty('checked', false)
    expect(parent).toHaveProperty('disabled', false)
    fireEvent.click(parent)
    expect(actions.toggleParentModel).toHaveBeenCalledOnce()
    expect(actions.selectModels).not.toHaveBeenCalled()
    act(() => { models.set({ ...models.getSnapshot(), saving: true }) })
    expect(parent).toHaveProperty('disabled', true)
  })

  it('keeps a fast catalog recovery in the open picker for the minimum spinner duration', () => {
    vi.useFakeTimers()
    try {
      const { actions, models } = renderSubagent({}, { catalogStatus: 'error' })
      expect(screen.queryByText(en.subagentModelSelectionLoadFailed)).toBeNull()
      fireEvent.click(screen.getByLabelText(en.subagentDefaultModel))
      fireEvent.click(screen.getByText(en.subagentModelSelectionRetry))
      expect(actions.retryCatalog).toHaveBeenCalledOnce()
      expect(actions.selectDefault).not.toHaveBeenCalled()
      act(() => { models.set({ ...models.getSnapshot(), catalogStatus: 'loading' }) })
      expect(screen.getAllByRole('status')).toHaveLength(1)
      const loading = screen.getByRole('status', { name: en.subagentModelSelectionLoading })
      expect(within(loading).getByText(en.subagentModelSelectionLoadFailed)).toBeTruthy()
      expect(loading.querySelector('[data-state="ongoing"]')).not.toBeNull()
      act(() => { models.set({ ...models.getSnapshot(), catalogStatus: 'ready' }) })
      act(() => { vi.advanceTimersByTime(799) })
      expect(screen.getByRole('status', { name: en.subagentModelSelectionLoading })).toBeTruthy()
      act(() => { vi.advanceTimersByTime(1) })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.getByRole('menuitem', { name: en.subagentDefaultModelInherit })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stands in for the list while the first catalog loads, when it fails, and when it is empty', () => {
    renderSubagentModelSelection({ enabled: true, catalogStatus: 'loading', catalogLoaded: false })
    expect(screen.getByRole('status', { name: en.subagentModelSelectionLoading })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })).toHaveProperty('checked', true)

    cleanup()
    const actions = renderSubagentModelSelection({ enabled: true, catalogStatus: 'error', catalogLoaded: false })
    expect(screen.getByText(en.subagentModelSelectionLoadFailed)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('button', { name: en.subagentModelSelectionRetry }))
    expect(actions.retryCatalog).toHaveBeenCalledOnce()

    cleanup()
    renderSubagentModelSelection({ enabled: true, catalogStatus: 'ready' })
    expect(screen.getByText(en.subagentModelSelectionEmpty)).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: en.subagentDefaultModelInherit })).toHaveProperty('checked', true)
    expect(screen.queryByRole('tree')).toBeNull()
  })

  it('says which providers failed: in the list while agents may choose, above the switch otherwise', () => {
    const catalogFailures = [{ id: 'relay', name: 'Company relay', message: '401 Unauthorized' }]
    renderSubagentModelSelection({ enabled: true, catalogStatus: 'ready', catalogFailures })
    expect(screen.queryByText(en.subagentModelSelectionPartial)).toBeNull()
    expect(screen.getByText('Could not load: 401 Unauthorized')).toBeTruthy()

    cleanup()
    renderSubagentModelSelection({ enabled: false, catalogStatus: 'ready', catalogFailures })
    expect(screen.getByText(en.subagentModelSelectionPartial)).toBeTruthy()
    expect(screen.queryByRole('tree')).toBeNull()
  })

  it('counts the unsaved change in the save bar', () => {
    const candidates = ['one', 'two', 'three'].map(model => candidate('alpha', model))
    const [one, two, three] = candidates.map(model => model.key) as [string, string, string]
    const { models } = renderSubagent({ available: false }, {
      enabled: true, dirty: true, catalogStatus: 'ready', candidates, savedKeys: new Set([one]), selectedKeys: new Set([one, two, three]),
    })
    expect(screen.getByText('Models added: 2')).toBeTruthy()
    act(() => { models.set({ ...models.getSnapshot(), selectedKeys: new Set([two]) }) })
    expect(screen.getByText('Models added: 1, removed: 1')).toBeTruthy()
    act(() => { models.set({ ...models.getSnapshot(), savedKeys: new Set([one, two]) }) })
    expect(screen.getByText('Models removed: 1')).toBeTruthy()
    act(() => { models.set({ ...models.getSnapshot(), savedKeys: new Set([two]) }) })
    expect(screen.getByText(en.unsaved)).toBeTruthy()
    act(() => { models.set({ ...models.getSnapshot(), selectedKeys: new Set() }) })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false)
  })

  it('distinguishes a stale draft from a rejected save', () => {
    renderSubagentModelSelection({ dirty: true, conflicted: true })

    expect(screen.getByText(en.subagentModelSelectionConflict)).toBeTruthy()
    expect(screen.queryByText(en.saveFailed)).toBeNull()
  })

  it('renders its one-liner in the summary view, says so when unavailable, and disables writes when read-only', () => {
    renderSubagentModelSelection({}, 'summary')
    expect(document.body.textContent).toBe(en.subagentDescription)

    cleanup()
    renderSubagentModelSelection({ available: false })
    expect(screen.getByRole('status').textContent).toBe(en.unavailable)

    cleanup()
    const actions = renderSubagentModelSelection({ writable: false })
    const control = screen.getByRole('switch') as HTMLButtonElement
    expect(control.disabled).toBe(true)
    expect(screen.getByLabelText(en.subagentDefaultModel)).toHaveProperty('disabled', true)
    fireEvent.click(control)
    expect(actions.toggleEnabled).not.toHaveBeenCalled()
  })
})

describe('SubagentCard', () => {
  it('discards both drafts when leaving the page', () => {
    const { actions } = renderSubagent({ dirty: true }, { dirty: true })
    cleanup()
    expect(actions.discard).toHaveBeenCalledOnce()
  })

  it('renders limits without model selection when only limits are served', () => {
    renderSubagent({}, { available: false })
    expect(screen.getByLabelText(en.subagentMaxDepth)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('shows both sections on one page with one save footer', () => {
    renderSubagent({ dirty: true })

    expect(screen.getByRole('heading', { name: en.subagentLimitsTitle })).toBeTruthy()
    expect(screen.getByRole('heading', { name: en.subagentModelSelectionTitle })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: en.save })).toHaveLength(1)
  })

  it('reveals field rules on demand without changing staged values', () => {
    renderSubagent({ dirty: true, maxDepth: field('2') })
    const depthHelp = screen.getByRole('button', { name: en.subagentDepthHelpLabel })
    const capacityHelp = screen.getByRole('button', { name: en.subagentCapacityHelpLabel })
    expect(depthHelp.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(en.subagentDepthHelp)).toBeNull()
    expect(screen.queryByText(en.subagentCapacityHelp)).toBeNull()

    fireEvent.click(depthHelp)
    expect(depthHelp.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('region', { name: en.subagentDepthHelpLabel })).toBeTruthy()
    expect(screen.getByText(en.subagentDepthHelp)).toBeTruthy()
    expect(screen.getByRole('table', { name: en.subagentDepthHelpLabel })).toBeTruthy()
    expect(screen.getByRole('row', { name: `0 ${en.subagentDepthZero}` })).toBeTruthy()
    expect(screen.getByRole('row', { name: `1 ${en.subagentDepthOne}` })).toBeTruthy()
    expect(screen.getByText(en.subagentDepthOverride)).toBeTruthy()
    fireEvent.click(capacityHelp)
    expect(screen.getByText(en.subagentCapacityHelp)).toBeTruthy()
    fireEvent.click(depthHelp)
    expect(screen.queryByText(en.subagentDepthHelp)).toBeNull()
    expect(screen.getByLabelText(en.subagentMaxDepth)).toHaveProperty('value', '2')
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false)
  })

  it('keeps validation visible when the rules are collapsed and links it to the input', () => {
    renderSubagent({ dirty: true, invalid: true, maxDepth: field('1.5', { invalid: true }) })
    const depth = screen.getByLabelText(en.subagentMaxDepth)
    const messageId = depth.getAttribute('aria-describedby')!
    expect(document.getElementById(messageId)?.textContent).toBe(en.subagentDepthInvalid)
    expect(screen.queryByRole('region', { name: en.subagentDepthHelpLabel })).toBeNull()
  })

  it('edits and resets limits through the shared card', () => {
    const { actions, limits } = renderSubagent({
      dirty: true,
      maxDepth: field('3', { overridden: true }),
      maxActiveSubagents: field('8', { overridden: true }),
    })
    fireEvent.change(screen.getByLabelText(en.subagentMaxDepth), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText(en.subagentMaxActive), { target: { value: '12' } })
    expect(actions.editLimit.mock.calls).toEqual([['maxDepth', '2'], ['maxActiveSubagents', '12']])
    for (const button of screen.getAllByRole('button', { name: en.reset })) fireEvent.click(button)
    expect(actions.resetLimit.mock.calls).toEqual([['maxDepth'], ['maxActiveSubagents']])
    act(() => { limits.set({ ...limits.getSnapshot(), writable: false }) })
    expect(screen.getByLabelText(en.subagentMaxActive)).toHaveProperty('disabled', true)
  })

  it('blocks saving both sections when a model selection is invalid or conflicted', () => {
    const { models } = renderSubagent({ dirty: true }, { dirty: true, invalid: true })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
    act(() => { models.set({ ...models.getSnapshot(), invalid: false, conflicted: true }) })
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  })

  it('locks both sections while either is saving and stays open after both settle', () => {
    const { limits, models } = renderSubagent({ dirty: true }, { dirty: true })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: true })
      models.set({ ...models.getSnapshot(), saving: true })
    })
    expect(screen.getByLabelText(en.subagentMaxDepth)).toHaveProperty('disabled', true)
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    expect(screen.getByLabelText(en.subagentDefaultModel)).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.saving })).toHaveProperty('disabled', true)
    act(() => { limits.set({ ...limits.getSnapshot(), saving: false, dirty: false }) })
    expect(screen.getByRole('switch')).toHaveProperty('disabled', true)
    act(() => { models.set({ ...models.getSnapshot(), saving: false, dirty: false }) })
    expect(screen.getByRole('switch')).toHaveProperty('disabled', false)
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  })

  it('keeps a rejected section open after the other section saves', () => {
    const { limits, models } = renderSubagent({ dirty: true }, { dirty: true })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: true })
      models.set({ ...models.getSnapshot(), saving: true })
    })
    act(() => {
      limits.set({ ...limits.getSnapshot(), saving: false, dirty: false })
      models.set({ ...models.getSnapshot(), saving: false, failed: true })
    })
    expect(screen.getByRole('switch')).toBeTruthy()
    expect(screen.getByText(en.saveFailed)).toBeTruthy()
    expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', false)
  })

  it('renders model-only deployments without limit controls', () => {
    renderSubagent({ available: false })
    expect(screen.getByRole('switch')).toBeTruthy()
    expect(screen.queryByLabelText(en.subagentMaxDepth)).toBeNull()
  })
})
