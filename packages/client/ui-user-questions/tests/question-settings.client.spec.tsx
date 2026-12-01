// @vitest-environment jsdom
/** General settings rows for the question wait and subagent questions follow accepted Host state. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore, type ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  QuestionWaitRow, SubagentQuestionsRow, type QuestionSettings, type QuestionSettingsInjected,
} from '../src/client/QuestionSettingsRows.tsx'
import { registerQuestionSettings, SETTINGS_NAMESPACE } from '../src/client/settings.ts'
import { en, type QuestionKey } from '../src/client/locales.ts'

afterEach(cleanup)

function interpolate(text: string, values?: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (_match, name: string) => String(values?.[name]))
}

function fixture(value: QuestionSettings = { allowSubagentQuestions: false }, writable = true) {
  const state = createSnapshotStore<ConfigFormSnapshot<QuestionSettings>>({
    status: 'ready', value, base: {}, user: {}, revision: 0, writable,
  })
  const setTimeout = vi.fn(async (seconds: number | undefined) => {
    state.update((draft) => {
      const { timeout: _previous, ...rest } = draft.value!
      draft.value = seconds === undefined ? rest : { ...rest, timeout: seconds }
    })
    return true
  })
  const setAllowSubagentQuestions = vi.fn(async (allowed: boolean) => {
    state.update((draft) => { draft.value = { ...draft.value!, allowSubagentQuestions: allowed } })
    return true
  })
  const props = {
    useQuestionSettings: <R,>(selector: (value: ConfigFormSnapshot<QuestionSettings>) => R) =>
      useSyncExternalStore(listener => state.subscribe(listener), () => selector(state.getSnapshot())),
    setTimeout,
    setAllowSubagentQuestions,
    t: (key: QuestionKey, values?: Record<string, string | number>) => interpolate(en[key], values),
  } as ComponentProps<typeof QuestionWaitRow>
  return { state, props, setTimeout, setAllowSubagentQuestions }
}

describe('question wait row', () => {
  it('shows the tool default until the user chooses a wait, and clears back to it', async () => {
    const { props, setTimeout } = fixture()
    render(<QuestionWaitRow {...props} />)
    const selector = screen.getByRole('button', { name: en['settings.wait.title'] })
    expect(selector.textContent).toBe(en['settings.wait.default'])

    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('menuitem', { name: en['settings.wait.unlimited'] }))
    await waitFor(() => { expect(selector.textContent).toBe(en['settings.wait.unlimited']) })
    expect(setTimeout).toHaveBeenCalledWith(-1)

    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('menuitem', { name: '5 min' }))
    await waitFor(() => { expect(selector.textContent).toBe('5 min') })
    expect(setTimeout).toHaveBeenLastCalledWith(300)

    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('menuitem', { name: en['settings.wait.default'] }))
    await waitFor(() => { expect(selector.textContent).toBe(en['settings.wait.default']) })
    expect(setTimeout).toHaveBeenLastCalledWith(undefined)
  })

  it('lists a wait written elsewhere as its own choice', () => {
    const { props } = fixture({ timeout: 45, allowSubagentQuestions: false })
    render(<QuestionWaitRow {...props} />)
    const selector = screen.getByRole('button', { name: en['settings.wait.title'] })
    expect(selector.textContent).toBe('45 s')
    fireEvent.click(selector)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Default', '1 min', '2 min', '5 min', '10 min', '30 min', 'No limit', '45 s',
    ])
  })

  it.each(['refused', 'rejected'] as const)('keeps the accepted wait and reports a %s write', async (failure) => {
    const { props, setTimeout } = fixture({ timeout: 120, allowSubagentQuestions: false })
    if (failure === 'refused') setTimeout.mockResolvedValue(false)
    else setTimeout.mockRejectedValue(new Error('Disconnected'))
    render(<QuestionWaitRow {...props} />)
    const selector = screen.getByRole('button', { name: en['settings.wait.title'] })
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('menuitem', { name: '10 min' }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['settings.error'])
    expect(selector.textContent).toBe('2 min')
  })

  it('closes the menu without writing when dismissed', async () => {
    const { props, setTimeout } = fixture()
    render(<QuestionWaitRow {...props} />)
    const selector = screen.getByRole('button', { name: en['settings.wait.title'] })
    fireEvent.click(selector)
    expect(selector.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => { expect(selector.getAttribute('aria-expanded')).toBe('false') })
    expect(setTimeout).not.toHaveBeenCalled()
  })

  it('disables the selector while the Host document is read-only', () => {
    const { props } = fixture(undefined, false)
    render(<QuestionWaitRow {...props} />)
    expect(screen.getByRole('button', { name: en['settings.wait.title'] })).toHaveProperty('disabled', true)
  })
})

describe('subagent questions row', () => {
  it('writes the switch and follows the accepted value', async () => {
    const { props, setAllowSubagentQuestions } = fixture()
    render(<SubagentQuestionsRow {...props} />)
    const toggle = screen.getByRole('switch', { name: en['settings.subagents.title'] })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
    expect(setAllowSubagentQuestions).toHaveBeenCalledWith(true)
  })

  it('keeps the accepted value when the Host refuses the write', async () => {
    const { props, setAllowSubagentQuestions } = fixture()
    setAllowSubagentQuestions.mockResolvedValue(false)
    render(<SubagentQuestionsRow {...props} />)
    fireEvent.click(screen.getByRole('switch'))
    expect((await screen.findByRole('alert')).textContent).toBe(en['settings.error'])
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
  })
})

describe('settings registration', () => {
  it('registers both rows while the Host serves the namespace and removes them on disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SlotRegistry).await()
      const slots = ctx.get('slots') as SlotRegistry
      slots.register({ name: 'root', children: {
        'settings.general.group.interaction.item': { kind: 'list', scope: 'root' },
      } } as never, () => null)
      const form = {
        getSnapshot: vi.fn(), subscribe: vi.fn(), mutate: vi.fn(),
        set: vi.fn(async () => true), unset: vi.fn(async () => true),
      } satisfies ConfigForm<QuestionSettings>
      let serve: (() => void) | undefined
      let withdraw: (() => void) | undefined
      const configForms = {
        get: vi.fn(() => form),
        whileServed: vi.fn((_namespaces: readonly string[], register: () => () => void) => {
          serve = () => { withdraw = register() }
          return () => { withdraw?.() }
        }),
      }
      ctx.provide('configForms', configForms as never)
      const fiber = ctx.plugin({ inject: ['slots', 'configForms'], apply: (scope: Context) => { registerQuestionSettings(scope, 'question') } })
      await fiber.await()
      expect(configForms.get).toHaveBeenCalledWith(SETTINGS_NAMESPACE)
      expect(configForms.whileServed.mock.calls[0]![0]).toEqual([SETTINGS_NAMESPACE])
      expect(slots.entries('settings.general.group.interaction.item')).toHaveLength(0)

      serve!()
      const rows = slots.entries('settings.general.group.interaction.item')
      expect(rows.map(row => row.options)).toMatchObject([
        { id: 'user-questions-wait', order: 40 },
        { id: 'user-questions-subagents', order: 41 },
      ])
      const face = rows[0]!.inject!() as QuestionSettingsInjected & Record<string, unknown>
      expect(face.hooks.questionSettings).toBe(form)
      await face.setTimeout(600)
      await face.setTimeout(undefined)
      await face.setAllowSubagentQuestions(true)
      expect(form.set.mock.calls).toEqual([['timeout', 600], ['allowSubagentQuestions', true]])
      expect(form.unset).toHaveBeenCalledWith('timeout')

      withdraw!()
      expect(slots.entries('settings.general.group.interaction.item')).toHaveLength(0)
      serve!()
      expect(slots.entries('settings.general.group.interaction.item')).toHaveLength(2)
      await fiber.dispose()
      expect(slots.entries('settings.general.group.interaction.item')).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
