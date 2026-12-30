// @vitest-environment jsdom
/** The pi-ai request settings: number spelling, schema-owned choices and bounds, headers, and compatibility switches. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { en } from '../src/client/locales.ts'
import type { ModelsKey } from '../src/client/locales.ts'
import { numberText, parseNumberText, requestOptionsSchema } from '../src/client/request-options.ts'
import { RequestOptions } from '../src/client/RequestOptions.tsx'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

const t = (key: ModelsKey): string => en[key]

/** The request settings of the adapter's profile, with its bounds and defaults. */
const Profile = Schema.object({
  reasoning: Schema.union(['off', 'low', 'high']),
  thinkingBudgets: Schema.object({ low: Schema.number().step(1).min(1), high: Schema.number().step(1).min(1) }),
  transport: Schema.union(['auto', 'sse', 'websocket', 'websocket-cached']),
  timeoutMs: Schema.natural(),
  streamIdleTimeoutMs: Schema.number().min(1).max(600_000).default(300_000),
  headers: Schema.dict(Schema.string()),
  defaultContextWindow: Schema.number().step(1).min(1).default(131_072),
  defaultInput: Schema.array(Schema.union(['text', 'image'])).default(['text']),
  maxRequestImageBytes: Schema.number().step(1).min(1).default(10 * 1_048_576),
  maxRequestImages: Schema.number().step(1).min(1).max(100).default(50),
  compat: Schema.object({
    supportsStore: Schema.boolean(),
    maxTokensField: Schema.union(['max_tokens', 'max_completion_tokens']),
    chatTemplateKwargs: Schema.dict(Schema.string()),
  }),
})

const PATH = ['providers', 'relay']

function namespace(base: JsonValue = {}): SettingsNamespaceView {
  return {
    ns: 'llm-pi-ai',
    schema: JSON.parse(JSON.stringify(Schema.object({ providers: Schema.dict(Profile) }).toJSON())) as JsonValue,
    value: {}, base: { providers: { relay: base } }, user: {},
    autoGenerate: true, applies: 'live', secrets: [], revision: 1,
  }
}

function schemaOf(base?: JsonValue) {
  const view = namespace(base)
  return requestOptionsSchema(settingsSchema, settingsSchema.rehydrate(view.schema), view, PATH)
}

/** Mount the groups unfolded over a draft they edit; the returned reader answers the current draft. */
function mount(initial: Record<string, unknown> = {}, compatSwitches: readonly string[] = [], base?: JsonValue) {
  const schema = schemaOf(base)
  let current = initial
  function Draft() {
    const [draft, setDraft] = useState(initial)
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
    current = draft
    return (
      <RequestOptions
        draft={draft} schema={schema} invalid={schema.invalid(draft)} compatSwitches={compatSwitches} t={t} disabled={false}
        open={open}
        onToggle={(id, next) => { setOpen(new Set([...open].filter(group => group !== id).concat(next ? [id] : []))) }}
        onChange={(path, value) => {
          setDraft(previous => value === undefined
            ? settingsSchema.deletePath(previous, path)
            : settingsSchema.setPath(previous, path, value))
        }}
      />
    )
  }
  render(<Draft />)
  return () => current
}

/** Unfold one group and answer the queries inside it. */
function group(title: string) {
  const section = screen.getByRole('region', { name: title })
  const toggle = within(section).getByRole('button', { name: new RegExp(`^${title}`) })
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return within(section)
}

describe('number spelling', () => {
  it('reads and writes stored units through the unit the field is typed in', () => {
    const seconds = { scale: 1000 }
    expect(numberText(90_500, seconds)).toBe('90.5')
    expect(parseNumberText('90.5', seconds)).toBe(90_500)
    expect(parseNumberText(' ', seconds)).toBeUndefined()
    expect(numberText(undefined, seconds)).toBe('')
    expect(parseNumberText('256K', { scale: 1, compact: true })).toBe(256_000)
    expect(numberText(256_000, { scale: 1, compact: true })).toBe('256K')
  })

  it('keeps text that is no positive number, so the draft fails validation instead of losing it', () => {
    expect(parseNumberText('0', { scale: 1 })).toBe('0')
    expect(parseNumberText('1.5', { scale: 1 })).toBe('1.5')
    expect(parseNumberText('soon', { scale: 1000 })).toBe('soon')
    expect(parseNumberText('-4K', { scale: 1, compact: true })).toBe('-4K')
    expect(numberText('soon', { scale: 1000 })).toBe('soon')
  })
})

describe('RequestOptions', () => {
  it('shows the default each untouched field keeps and counts the changed ones on the heading', () => {
    const draft = mount({}, [], { defaultContextWindow: 200_000 })
    const connection = group(en.optionsConnection)
    const idle = connection.getByRole<HTMLInputElement>('textbox', { name: en.optionIdleTimeout })
    expect(idle.placeholder).toBe('300')
    expect(connection.getByRole<HTMLInputElement>('textbox', { name: en.optionTimeout }).placeholder).toBe(en.optionAutomatic)
    // The composition layer's value is what a cleared field returns to.
    expect(group(en.optionsDefaults).getByRole<HTMLInputElement>('textbox', { name: en.contextWindow }).placeholder).toBe('200K')
    fireEvent.change(idle, { target: { value: '45.5' } })
    expect(draft()).toEqual({ streamIdleTimeoutMs: 45_500 })
    expect(connection.getByText('1 set')).toBeTruthy()
    fireEvent.change(idle, { target: { value: '' } })
    expect(draft()).toEqual({})
    expect(connection.queryByText('1 set')).toBeNull()
  })

  it('offers the choices of the schema and clears one through its default', () => {
    const draft = mount({ reasoning: 'high', thinkingBudgets: { low: 1024 } })
    const reasoning = group(en.optionsReasoning)
    const level = reasoning.getByRole<HTMLSelectElement>('combobox', { name: en.optionReasoning })
    expect([...level.options].map(option => option.text)).toEqual([en.optionAutomatic, 'off', 'low', 'high'])
    expect(level.value).toBe('high')
    fireEvent.change(level, { target: { value: '' } })
    expect(draft()).toEqual({ thinkingBudgets: { low: 1024 } })
    fireEvent.change(reasoning.getByRole('textbox', { name: en.optionBudgetHigh }), { target: { value: '32K' } })
    expect(draft()).toEqual({ thinkingBudgets: { low: 1024, high: 32_000 } })
  })

  it.each([
    { stored: {}, base: undefined, options: [en.optionAutomatic, 'SSE', 'WebSocket', en.optionTransportCached] },
    { stored: { transport: 'auto' }, base: undefined, options: [en.optionAutomatic, en.optionAutomatic, 'SSE', 'WebSocket', en.optionTransportCached] },
    { stored: {}, base: { transport: 'sse' }, options: ['Default (SSE)', en.optionAutomatic, 'SSE', 'WebSocket', en.optionTransportCached] },
  ])('names the transports and lists automatic once unless it is stored or overrides a default: $stored $base', ({ stored, base, options }) => {
    mount(stored, [], base)
    const transport = group(en.optionsConnection).getByRole<HTMLSelectElement>('combobox', { name: en.optionTransport })
    expect([...transport.options].map(option => option.text)).toEqual(options)
  })

  it('marks a value outside the schema’s bounds and keeps the typed text', () => {
    const draft = mount()
    const images = group(en.optionsImages)
    const count = images.getByRole<HTMLInputElement>('textbox', { name: en.optionMaxImages })
    fireEvent.change(count, { target: { value: '101' } })
    expect(count.getAttribute('aria-invalid')).toBe('true')
    expect(images.getByText(en.optionInvalid).id).toBe(count.getAttribute('aria-describedby'))
    fireEvent.change(count, { target: { value: 'many' } })
    expect(count.value).toBe('many')
    expect(schemaOf().invalid(draft())).toEqual(new Set(['maxRequestImages']))
    fireEvent.change(images.getByRole('textbox', { name: en.optionMaxImageBytes }), { target: { value: '2.5' } })
    expect(draft()).toEqual({ maxRequestImages: 'many', maxRequestImageBytes: 2_621_440 })
  })

  it('stores the input types of undescribed models as a list', () => {
    const draft = mount()
    const types = group(en.optionsDefaults).getByRole<HTMLSelectElement>('combobox', { name: en.modelInputTypes })
    expect(types.options[0]!.text).toBe('Default (Text)')
    fireEvent.change(types, { target: { value: 'text,image' } })
    expect(draft()).toEqual({ defaultInput: ['text', 'image'] })
    expect(types.value).toBe('text,image')
    fireEvent.change(types, { target: { value: '' } })
    expect(draft()).toEqual({})
  })

  it('edits headers as rows and stores only the named ones', () => {
    const draft = mount({ headers: { 'x-team': 'a' } })
    const connection = group(en.optionsConnection)
    fireEvent.click(connection.getByRole('button', { name: en.optionHeaderAdd }))
    const names = (): HTMLInputElement[] => connection.getAllByRole('textbox', { name: en.optionHeaderName })
    expect(names().map(input => input.value)).toEqual(['x-team', ''])
    expect(draft()).toEqual({ headers: { 'x-team': 'a' } })
    fireEvent.change(names()[1]!, { target: { value: 'x-trace' } })
    fireEvent.change(connection.getAllByRole('textbox', { name: en.optionHeaderValue })[1]!, { target: { value: 'on' } })
    expect(draft()).toEqual({ headers: { 'x-team': 'a', 'x-trace': 'on' } })
    for (const remove of connection.getAllByRole('button', { name: en.optionHeaderRemove }).toReversed()) fireEvent.click(remove)
    expect(draft()).toEqual({})
  })

  it('offers the switches the route reads, by their configuration keys', () => {
    const draft = mount({}, ['supportsStore', 'maxTokensField', 'chatTemplateKwargs', 'unknownSwitch'])
    const compat = group(en.optionsCompat)
    expect(compat.getAllByRole('combobox').map(select => select.closest('div')?.textContent?.split(en.optionAutomatic)[0]))
      .toEqual(['supportsStore', 'maxTokensField'])
    fireEvent.change(compat.getByRole('combobox', { name: 'supportsStore' }), { target: { value: 'false' } })
    fireEvent.change(compat.getByRole('combobox', { name: 'maxTokensField' }), { target: { value: 'max_tokens' } })
    expect(draft()).toEqual({ compat: { supportsStore: false, maxTokensField: 'max_tokens' } })
    expect(compat.getByText('2 set')).toBeTruthy()
    fireEvent.change(compat.getByRole('combobox', { name: 'supportsStore' }), { target: { value: '' } })
    expect(draft()).toEqual({ compat: { maxTokensField: 'max_tokens' } })
  })

  it('leaves the compatibility group out when the route reads no switch', () => {
    mount({}, [])
    expect(screen.queryByRole('region', { name: en.optionsCompat })).toBeNull()
  })
})
