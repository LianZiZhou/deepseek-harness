// @vitest-environment jsdom
/** Catalog reads preserve draft ownership and discard responses for a previous provider. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import type { ModelCatalogEntry } from '@deepseek-ai/dsh-api-remotes/client'
import { ModelListEditor } from '../src/client/ModelListEditor.tsx'
import type { ModelDraft } from '../src/client/ModelListEditor.tsx'
import type { CatalogModelsOutcome, ModelDiscoveryOutcome, ModelsOperations } from '../src/client/operations.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

function operations(
  discoverModels: ModelsOperations['discoverModels'], overrides: Partial<ModelsOperations> = {},
): ModelsOperations {
  return {
    discoverModels,
    describeModelDefaults: (_ns, { models }) => Promise.resolve({ kind: 'described', models: models.map(id => ({ id, reasoning: false })) }),
    listCatalogModels: vi.fn(),
    storeCredential: vi.fn(),
    removeCredential: vi.fn(),
    writeSettings: vi.fn(),
    testConnection: vi.fn(),
    ...overrides,
  }
}

it('ignores a late catalog response after the provider changes', async () => {
  const oldCatalog = Promise.withResolvers<ModelDiscoveryOutcome>()
  const newCatalog = Promise.withResolvers<ModelDiscoveryOutcome>()
  const actions = operations(vi.fn()
    .mockReturnValueOnce(oldCatalog.promise)
    .mockReturnValueOnce(newCatalog.promise))
  const onChange = vi.fn()
  const props = {
    models: [{ id: 'm' }], onChange, operations: actions,
    disabled: false, attempt: 0, t: (key: keyof typeof en) => en[key],
  }
  const { rerender } = render(<ModelListEditor {...props} catalogProvider="old" probe={{ settingsNs: 'llm-pi-ai', provider: 'old' }} />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).disabled).toBe(true)
  rerender(<ModelListEditor {...props} catalogProvider="new" probe={{ settingsNs: 'llm-pi-ai', provider: 'new' }} />)
  await act(async () => { newCatalog.resolve({ kind: 'found', models: [{ id: 'm', inputModalities: ['text', 'image'] }] }) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).checked).toBe(true)
  await act(async () => { oldCatalog.resolve({ kind: 'found', models: [{ id: 'm', inputModalities: ['text'] }] }) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage }).checked).toBe(true)
  expect(onChange).not.toHaveBeenCalled()
})

it('uses provider input defaults for a model absent from the installed catalog', async () => {
  const onChange = vi.fn()
  render(<ModelListEditor
    models={[{ id: 'custom' }]} onChange={onChange} defaultInput={['image']} catalogProvider="openai"
    probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }} disabled={false} attempt={0} t={key => en[key]}
    operations={operations(() => Promise.resolve({ kind: 'found', models: [] }))}
  />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const text = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputText })
  await waitFor(() => { expect(text.disabled).toBe(false) })
  expect(text.checked).toBe(false)
  fireEvent.click(text)
  expect(onChange).toHaveBeenCalledWith([{ id: 'custom', input: ['text', 'image'] }])
})

it('inherits catalog inputs once an incomplete draft has a model id', async () => {
  const onChange = vi.fn()
  const props = {
    onChange, catalogProvider: 'openai',
    probe: { settingsNs: 'llm-pi-ai', provider: 'openai' },
    disabled: false, attempt: 0, t: (key: keyof typeof en) => en[key],
    operations: operations(() => Promise.resolve({
      kind: 'found', models: [{ id: 'vision', inputModalities: ['text', 'image'] }],
    })),
  }
  const { rerender } = render(<ModelListEditor {...props} models={[{}]} />)
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const image = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage })
  await waitFor(() => { expect(image.disabled).toBe(false) })
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputText }).checked).toBe(true)
  expect(image.checked).toBe(false)
  expect(onChange).not.toHaveBeenCalled()

  const id = screen.getByLabelText<HTMLInputElement>(`${en.modelId} 1`)
  expect(id.value).toBe('')
  fireEvent.change(id, { target: { value: 'vision' } })
  expect(onChange).toHaveBeenCalledExactlyOnceWith([{ id: 'vision' }])
  rerender(<ModelListEditor {...props} models={[{ id: 'vision' }]} />)
  expect(image.checked).toBe(true)
  expect(onChange).toHaveBeenCalledTimes(1)
})

it('restores inherited image input after a failed catalog read is retried manually', async () => {
  const discover = vi.fn<ModelsOperations['discoverModels']>()
    .mockResolvedValueOnce({ kind: 'refused', message: 'Catalog unavailable' })
    .mockResolvedValueOnce({ kind: 'found', models: [{ id: 'vision', inputModalities: ['text', 'image'] }] })
  const onChange = vi.fn()
  render(<ModelListEditor
    models={[{ id: 'vision' }]} onChange={onChange} catalogProvider="openai"
    probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }} disabled={false} attempt={0} t={key => en[key]}
    operations={operations(discover)}
  />)
  await screen.findByText('Catalog unavailable')
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  const image = screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage })
  expect(image.checked).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const picker = await screen.findByRole('dialog', { name: en.fetchTitle })
  fireEvent.click(within(picker).getByRole('button', { name: en.cancel }))
  expect(image.checked).toBe(true)
  expect(screen.queryByText('Catalog unavailable')).toBeNull()
  expect(discover).toHaveBeenCalledTimes(2)
  expect(onChange).not.toHaveBeenCalled()
})

/** Render a custom route's list over local state, reporting every write. */
function renderCustom(
  overrides: Partial<ModelsOperations>, initial: readonly ModelDraft[] = [], more: { defaultInput?: readonly string[] } = {},
) {
  const onChange = vi.fn()
  const actions = operations(vi.fn(), overrides)
  function Host() {
    const [models, setModels] = useState(initial)
    return (
      <ModelListEditor
        models={models} onChange={(next) => { onChange(next); setModels(next) }} operations={actions}
        probe={{ settingsNs: 'llm-pi-ai', api: 'openai-completions' }} reasoningLevels={['off', 'low', 'high']}
        disabled={false} attempt={0} t={key => en[key]} {...more}
      />
    )
  }
  render(<Host />)
  return { onChange }
}

const image = () => screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputImage })
const text = () => screen.getByRole<HTMLInputElement>('checkbox', { name: en.modelInputText })

describe('a custom route', () => {
  it('checks the input types of the same-named built-in model once its id is typed', async () => {
    const describeModelDefaults = vi.fn<ModelsOperations['describeModelDefaults']>((_ns, { models }) => Promise.resolve({
      kind: 'described',
      models: models.map(id => id === 'claude-sonnet-5-5' ? { id, inputModalities: ['text', 'image'], reasoning: true } : { id, reasoning: false }),
    }))
    const { onChange } = renderCustom({ describeModelDefaults })
    fireEvent.click(screen.getByRole('button', { name: en.addModel }))
    expect(image().checked).toBe(false)
    const id = screen.getByLabelText(`${en.modelId} 1`)
    fireEvent.change(id, { target: { value: 'claude' } })
    fireEvent.change(id, { target: { value: 'claude-sonnet-5-5' } })
    await waitFor(() => { expect(image().checked).toBe(true) })
    expect(text().checked).toBe(true)
    // Only the id the typing stopped at was asked about, and showing the answer stores nothing.
    expect(describeModelDefaults).toHaveBeenCalledExactlyOnceWith('llm-pi-ai', { api: 'openai-completions', models: ['claude-sonnet-5-5'] })
    expect(onChange).toHaveBeenLastCalledWith([{ id: 'claude-sonnet-5-5' }])
  })

  it('adds inherited types to the route default, and a stored choice wins over both', async () => {
    renderCustom({
      describeModelDefaults: (_ns, { models }) => Promise.resolve({
        kind: 'described', models: models.map(id => ({ id, inputModalities: ['text'], reasoning: false })),
      }),
    }, [{ id: 'm' }], { defaultInput: ['image'] })
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    await waitFor(() => { expect(text().checked).toBe(true) })
    expect(image().checked).toBe(true)
    fireEvent.click(image())
    expect(image().checked).toBe(false)
  })

  it('reports a refused answer and keeps the route default', async () => {
    renderCustom({ describeModelDefaults: () => Promise.resolve({ kind: 'refused', message: 'no adapter' }) }, [{ id: 'm' }])
    await screen.findByText('no adapter')
    fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
    expect(image().checked).toBe(false)
  })
})

describe('choosing from models.dev', () => {
  const entry = (id: string, parameters?: ModelCatalogEntry['parameters']): ModelCatalogEntry => ({
    id, name: id.toUpperCase(), provider: 'maker', familyPath: [], ...parameters === undefined ? {} : { parameters },
  })
  const KNOWN = entry('known', { contextWindow: 200_000, maxTokens: 64_000, image: true, reasoning: true, efforts: ['low'] })
  const FRESH = entry('fresh', { contextWindow: 400_000, maxTokens: 32_000, image: true, reasoning: true, efforts: ['none', 'low', 'medium'] })
  const PLAIN = entry('plain', { contextWindow: 32_000, maxTokens: 8_000, image: false, reasoning: false })
  const BARE = entry('bare')
  const catalog = (models: readonly ModelCatalogEntry[]) => () => Promise.resolve<CatalogModelsOutcome>({ kind: 'found', models })
  const describeModelDefaults: ModelsOperations['describeModelDefaults'] = (_ns, { models }) => Promise.resolve({
    kind: 'described',
    models: models.map(id => id === 'known' ? { id, inputModalities: ['text', 'image'], reasoning: true } : { id, reasoning: false }),
  })
  const open = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole('button', { name: en.catalogChoose }))
    return screen.findByRole('dialog', { name: en.catalogChoose })
  }

  it('adds the configuration of each chosen model and declares only what it does not inherit', async () => {
    const { onChange } = renderCustom({ describeModelDefaults, listCatalogModels: catalog([KNOWN, FRESH, PLAIN, BARE]) }, [{ id: 'mine' }])
    const dialog = await open()
    for (const name of [/^KNOWN/, /^FRESH/, /^PLAIN/, /^BARE/]) fireEvent.click(await within(dialog).findByRole('checkbox', { name }))
    fireEvent.click(within(dialog).getByRole('button', { name: `${en.catalogAdd} (4)` }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      { id: 'mine' },
      { id: 'known', name: 'KNOWN', contextWindow: 200_000, maxTokens: 64_000 },
      {
        id: 'fresh', name: 'FRESH', contextWindow: 400_000, maxTokens: 32_000,
        input: ['text', 'image'], reasoningEfforts: { off: 'none', low: 'low' },
      },
      { id: 'plain', name: 'PLAIN', contextWindow: 32_000, maxTokens: 8_000, input: ['text'] },
      { id: 'bare', name: 'BARE' },
    ])
  })

  it('shows configured models checked, and finds one by search', async () => {
    renderCustom({ describeModelDefaults, listCatalogModels: catalog([KNOWN, FRESH]) }, [{ id: 'known' }])
    const dialog = await open()
    const known = await within(dialog).findByRole<HTMLInputElement>('checkbox', { name: `KNOWN known 200K · ${en.modelInputImage}` })
    expect([known.checked, known.disabled]).toEqual([true, true])
    fireEvent.change(within(dialog).getByRole('searchbox', { name: en.fetchSearch }), { target: { value: 'fre' } })
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(1)
    const fresh = within(dialog).getByRole<HTMLInputElement>('checkbox', { name: /^FRESH/ })
    fireEvent.click(fresh)
    expect(fresh.checked).toBe(true)
    fireEvent.click(fresh)
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: en.catalogAdd }).disabled).toBe(true)
    fireEvent.change(within(dialog).getByRole('searchbox', { name: en.fetchSearch }), { target: { value: 'zzz' } })
    expect(within(dialog).getByText(en.fetchNoMatches)).toBeTruthy()
  })

  it('renders the first hundred matches and says how many there are', async () => {
    renderCustom({ describeModelDefaults, listCatalogModels: catalog(Array.from({ length: 120 }, (_, at) => entry(`m${String(at)}`))) })
    const dialog = await open()
    await within(dialog).findByText(en.catalogMore.replace('{shown}', '100').replace('{total}', '120'))
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(100)
  })

  it('reports a catalog that cannot be read', async () => {
    renderCustom({ listCatalogModels: () => Promise.resolve({ kind: 'refused', message: 'no catalog' }) })
    const dialog = await open()
    expect((await within(dialog).findByRole('alert')).textContent).toBe('no catalog')
  })

  it('copies the installed entry of a model the route already ships', async () => {
    const onChange = vi.fn()
    const describeOther = vi.fn<ModelsOperations['describeModelDefaults']>()
    render(<ModelListEditor
      models={[]} onChange={onChange} catalogProvider="openai" probe={{ settingsNs: 'llm-pi-ai', provider: 'openai' }}
      disabled={false} attempt={0} t={key => en[key]}
      operations={operations(
        () => Promise.resolve({ kind: 'found', models: [{ id: 'known', name: 'Installed', contextWindow: 1, inputModalities: ['text'] }] }),
        { describeModelDefaults: describeOther, listCatalogModels: catalog([KNOWN]) },
      )}
    />)
    const dialog = await open()
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /^KNOWN/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: `${en.catalogAdd} (1)` }))
    await waitFor(() => { expect(onChange).toHaveBeenCalledWith([{ id: 'known', name: 'Installed', contextWindow: 1, input: ['text'] }]) })
    expect(describeOther).not.toHaveBeenCalled()
  })
})
