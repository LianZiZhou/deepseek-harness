/** The compaction page's staged form: what it shows, what a save writes, and what it refuses. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { DEFAULT_COMPACTION_GUIDANCE } from '@deepseek-ai/dsh-compaction/instruction'
import { SummaryModelCatalog } from '../src/client/settings/model-catalog.ts'
import { CompactionPageController } from '../src/client/settings/page-controller.ts'
import { MAX_PROMPT_LENGTH } from '../src/client/settings/prompt-templates.ts'
import { DEFAULTS, GROUPS, memoryForm, type MemoryForm } from './settings-harness.client.ts'

function bench(form: MemoryForm = memoryForm()) {
  const ctx = new Context()
  const read = vi.fn(() => Promise.resolve({ ok: true, value: { groups: GROUPS } } as object))
  void new TestRemote(ctx, { models: { catalog: read } })
  const catalog = new SummaryModelCatalog(ctx)
  const controller = new CompactionPageController(form.scope, catalog)
  const face = controller.inject()
  return { form, read, catalog, controller, face, state: () => face.hooks.compactionPage.getSnapshot() }
}

/** Save and wait for the write. */
async function save({ face, state }: ReturnType<typeof bench>): Promise<void> {
  face.save()
  await vi.waitFor(() => { expect(state().saving).toBe(false) })
}

describe('CompactionPageController', () => {
  it('shows the shipped prompt and the conversation\'s model while nothing is stored', () => {
    const { state } = bench()
    expect(state()).toMatchObject({
      available: true, writable: true, dirty: false, sizes: [], summaryEffort: '', display: 'stream',
      compactAt: { text: '', invalid: false }, prompt: { text: DEFAULT_COMPACTION_GUIDANCE }, summaryFallback: { text: 'true' },
    })
    expect(state().summaryModel).toBeUndefined()
  })

  it('stages every field and stores them with one save', async () => {
    const page = bench()
    page.face.editCompactAt('272k')
    page.face.editSize('openai', undefined, '200k')
    page.face.editSize('openai', 'gpt-5.6', '80%')
    page.face.editSummaryModel({ provider: 'openai', model: 'gpt-5.6' })
    page.face.editSummaryEffort('high')
    page.face.editSummaryFallback('false')
    page.face.editPrompt('  Keep decisions  ')
    page.face.editDisplay('fold')
    expect(page.state()).toMatchObject({ dirty: true, invalid: false, summaryModel: { provider: 'openai', model: 'gpt-5.6' }, display: 'fold' })
    expect(page.state().sizes).toHaveLength(2)
    expect(page.form.mutate).not.toHaveBeenCalled()

    await save(page)

    expect(page.form.mutate).toHaveBeenCalledTimes(1)
    expect(page.form.value()).toEqual({
      ...DEFAULTS, compactAt: '272k', providers: { openai: { compactAt: '200k', models: { 'gpt-5.6': '80%' } } }, summaryProvider: 'openai',
      summaryModel: 'gpt-5.6', summaryEffort: 'high', summaryFallback: false, prompt: 'Keep decisions', display: 'fold',
    })
    expect(page.state()).toMatchObject({ dirty: false, failed: false })
  })

  it('blocks a save while the size is not one, and drops the edits on discard', () => {
    const page = bench(memoryForm({ compactAt: '272k' }))
    page.face.editCompactAt('9k')
    expect(page.state()).toMatchObject({ dirty: true, invalid: true, compactAt: { text: '9k', invalid: true } })
    page.face.save()
    expect(page.form.mutate).not.toHaveBeenCalled()
    page.face.discard()
    expect(page.state()).toMatchObject({ dirty: false, invalid: false, compactAt: { text: '272k' } })
  })

  it('keeps the edits after a save the Host refused', async () => {
    const page = bench()
    page.form.mutate.mockResolvedValueOnce(false)
    page.face.editPrompt('Keep decisions')
    await save(page)
    expect(page.state()).toMatchObject({ dirty: true, failed: true })
    expect(page.state().conflict).toBeUndefined()
  })

  it('sends no prompt longer than the Host stores', async () => {
    const page = bench()
    page.face.editPrompt('x'.repeat(MAX_PROMPT_LENGTH + 1))
    expect(page.state()).toMatchObject({ dirty: true, invalid: true, prompt: { invalid: true } })
    page.face.save()
    expect(page.form.mutate).not.toHaveBeenCalled()
    // Spaces around the text are not stored, so they do not count.
    page.face.editPrompt(` ${'x'.repeat(MAX_PROMPT_LENGTH)}\n`)
    expect(page.state().prompt.invalid).toBe(false)
    await save(page)
    expect(page.form.value().prompt).toHaveLength(MAX_PROMPT_LENGTH)
  })

  it('stores no prompt for the shipped or a blank text', async () => {
    const page = bench(memoryForm({ prompt: 'Mine' }))
    expect(page.state().prompt.text).toBe('Mine')
    page.face.editPrompt(`${DEFAULT_COMPACTION_GUIDANCE}\n`)
    await save(page)
    expect(page.form.value().prompt).toBe('')

    const blank = bench(memoryForm({ prompt: 'Mine' }))
    blank.face.editPrompt(' ')
    await save(blank)
    expect(blank.form.value().prompt).toBe('')
    expect(blank.state().prompt.text).toBe(DEFAULT_COMPACTION_GUIDANCE)
  })

  it('returns to the conversation\'s model without its effort, and to the default size', async () => {
    const page = bench(memoryForm({ compactAt: '1m', summaryProvider: 'openai', summaryModel: 'gpt-5.6', summaryEffort: 'high' }))
    page.face.editSummaryModel(undefined)
    page.face.editCompactAt('')
    await save(page)
    expect(page.form.mutate.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([
      { op: 'unset', path: ['summaryProvider'] }, { op: 'unset', path: ['summaryModel'] }, { op: 'unset', path: ['summaryEffort'] },
      { op: 'unset', path: ['compactAt'] },
    ]))
  })

  it('stores no choice over values the deployment sets, because clearing them would bring those back', async () => {
    const page = bench(memoryForm({}, { compactAt: '1m', prompt: 'Theirs', providers: { openai: { compactAt: '1m' } } }))
    page.face.editCompactAt('')
    page.face.editPrompt('')
    page.face.editSize('openai', undefined, '')
    await save(page)
    expect(page.form.value()).toMatchObject({ compactAt: '', prompt: '', providers: { openai: { compactAt: '' } } })
    expect(page.state().sizes).toEqual([])
  })

  it('clears the sizes with the last one', async () => {
    const page = bench(memoryForm({ providers: { openai: { compactAt: '1m' } } }))
    page.face.editSize('openai', undefined, '')
    await save(page)
    expect(page.form.mutate.mock.calls[0]?.[0]).toEqual([{ op: 'unset', path: ['providers'] }])
  })

  it.each([true, false])('keeps what others stored meanwhile and stores the edits with one save (announced: %s)', async (announced) => {
    const page = bench(memoryForm({ providers: { openai: { compactAt: '200k' } } }))
    page.face.editPrompt('Keep decisions')
    page.face.editSize('openai', 'gpt-5.6', '80%')
    page.face.editSize('openai', undefined, '')
    page.form.storeElsewhere({ op: 'set', path: ['display'], value: 'fold' }, announced)
    page.form.storeElsewhere({ op: 'set', path: ['providers', 'local/ollama', 'compactAt'], value: '128k' }, announced)
    page.form.storeElsewhere({ op: 'set', path: ['providers', 'openai', 'models', 'gpt-5.6-mini'], value: '128k' }, announced)
    expect(page.state().sizes).toHaveLength(announced ? 3 : 1)

    await save(page)

    expect(page.state()).toMatchObject({ dirty: false, failed: false, display: 'fold' })
    expect(page.form.value()).toMatchObject({
      prompt: 'Keep decisions', display: 'fold',
      providers: { 'openai': { models: { 'gpt-5.6': '80%', 'gpt-5.6-mini': '128k' } }, 'local/ollama': { compactAt: '128k' } },
    })
    expect(page.form.value().providers['openai']).not.toHaveProperty('compactAt')
  })

  it('asks before it overwrites a size that was changed elsewhere', async () => {
    const page = bench(memoryForm({ providers: { openai: { compactAt: '200k' } } }))
    page.face.editSize('openai', undefined, '128k')
    page.form.storeElsewhere({ op: 'set', path: ['providers', 'openai', 'compactAt'], value: '272k' })
    await save(page)
    expect(page.state()).toMatchObject({ dirty: true, failed: true, conflict: true, sizes: [{ provider: 'openai', value: '128k' }] })
    expect(page.form.value().providers).toEqual({ openai: { compactAt: '272k' } })
    await save(page)
    expect(page.state()).toMatchObject({ dirty: false, failed: false })
    expect(page.form.value().providers).toEqual({ openai: { compactAt: '128k' } })
  })

  it('renders without a served document and stops listening when disposed', () => {
    const page = bench()
    page.form.publish({ status: 'loading', value: undefined, base: undefined })
    expect(page.state()).toMatchObject({ available: false, display: 'stream', sizes: [] })
    page.controller.dispose()
    expect(page.form.listenerCount()).toBe(0)
  })

  it('stages sizes over a document whose layers are not read yet', async () => {
    const page = bench(memoryForm({ compactAt: '1m' }))
    page.form.publish({ base: undefined })
    page.face.editSize('openai', undefined, '1m')
    page.face.editSize('openai', undefined, '')
    page.face.editCompactAt('')
    expect(page.state().sizes).toEqual([])
    await save(page)
    expect(page.form.mutate.mock.calls[0]?.[0]).toEqual([{ op: 'unset', path: ['compactAt'] }])
  })
})

describe('SummaryModelCatalog', () => {
  it('reads once when the page first shows, again on a change, and not before', async () => {
    const { face, read, catalog } = bench()
    catalog.invalidate()
    expect(read).not.toHaveBeenCalled()
    face.ensureCatalog()
    face.ensureCatalog()
    expect(face.hooks.modelCatalog.getSnapshot().status).toBe('loading')
    await vi.waitFor(() => { expect(face.hooks.modelCatalog.getSnapshot()).toEqual({ status: 'ready', groups: GROUPS }) })
    expect(read).toHaveBeenCalledTimes(1)
    catalog.invalidate()
    expect(face.hooks.modelCatalog.getSnapshot()).toEqual({ status: 'loading', groups: GROUPS })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps the last groups after a failure and reads again on retry', async () => {
    const { face, read } = bench()
    read.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'down', {}) })
    face.ensureCatalog()
    await vi.waitFor(() => { expect(face.hooks.modelCatalog.getSnapshot()).toEqual({ status: 'error', groups: [] }) })
    face.retryCatalog()
    await vi.waitFor(() => { expect(face.hooks.modelCatalog.getSnapshot().status).toBe('ready') })
  })

  it('drops the answer of a replaced or disposed read', async () => {
    const { face, read, catalog } = bench()
    const answers: ((groups: typeof GROUPS) => void)[] = []
    read.mockImplementation(() => new Promise((resolve) => { answers.push((groups) => { resolve({ ok: true, value: { groups } }) }) }))
    face.ensureCatalog()
    face.retryCatalog()
    answers[1]?.(GROUPS)
    await vi.waitFor(() => { expect(face.hooks.modelCatalog.getSnapshot().status).toBe('ready') })
    answers[0]?.([])
    await Promise.resolve()
    expect(face.hooks.modelCatalog.getSnapshot().groups).toBe(GROUPS)
    face.retryCatalog()
    catalog.dispose()
    answers[2]?.([])
    await Promise.resolve()
    expect(face.hooks.modelCatalog.getSnapshot()).toEqual({ status: 'loading', groups: GROUPS })
  })
})
