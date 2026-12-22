// @vitest-environment jsdom
/** The prompt-cache lifetime control: which choices a provider offers, what each group of models gets, and custom values. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmPromptCacheGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { en, zh } from '../src/client/locales.ts'
import type { ModelsKey } from '../src/client/locales.ts'
import {
  cacheChoices, cacheDurationLabel, cacheLifetimeValid, cacheOutcome, cacheSummary, cacheUnitLabel, parseCacheDuration,
} from '../src/client/prompt-cache.ts'
import { PromptCacheField } from '../src/client/PromptCacheField.tsx'

afterEach(cleanup)

const t = (key: ModelsKey): string => en[key]
const tZh = (key: ModelsKey): string => zh[key]

const CLAUDE: LlmPromptCacheGroup = {
  family: 'claude', models: 12, standard: { duration: '5m', writeCost: 1.25 }, extended: { duration: '1h', writeCost: 2 }, custom: true, optional: true,
}
const GPT: LlmPromptCacheGroup = {
  family: 'gpt', models: 7, standard: { duration: '30m', writeCost: 1.25 }, extended: { duration: '12h', writeCost: 2.5 }, custom: true, optional: true,
}
const OLDER_GPT: LlmPromptCacheGroup = { family: 'gpt-fixed', models: 32, standard: { duration: '24h' }, custom: false, optional: false }
const AUTOMATIC: LlmPromptCacheGroup = { family: 'other', models: 25, custom: false, optional: false }
const GATEWAY: LlmPromptCacheGroup = { family: 'other', models: 1, extended: { duration: '24h' }, custom: true, optional: false }

/** Mount the control over a draft it owns, as the editor does. */
function mount(groups: readonly LlmPromptCacheGroup[], options: { value?: string; inherited?: string; official?: boolean } = {}) {
  const changed = vi.fn<(next: string | undefined) => void>()
  function Draft() {
    const [value, setValue] = useState(options.value)
    return (
      <PromptCacheField
        groups={groups} value={value} inherited={options.inherited} official={options.official ?? true} t={t} disabled={false}
        onChange={(next) => { changed(next); setValue(next) }}
      />
    )
  }
  render(<Draft />)
  return changed
}

function choose(name: string): void {
  fireEvent.click(screen.getByRole('radio', { name }))
}

/** The text of each group's row. */
function rows(): string[] {
  return screen.getAllByRole('listitem').map(row => [...row.children].map(cell => cell.textContent).join(' | '))
}

describe('lifetime values', () => {
  it('splits a stored lifetime and accepts only positive whole numbers with a unit', () => {
    expect(parseCacheDuration('45m')).toEqual({ amount: '45', unit: 'm' })
    expect(parseCacheDuration('long')).toBeUndefined()
    expect([undefined, 'none', 'short', 'long', '45m', '2d'].map(cacheLifetimeValid)).toEqual([true, true, true, true, true, true])
    expect(['0m', 'm', '1.5h', 'forever', 30].map(cacheLifetimeValid)).toEqual([false, false, false, false, false])
  })

  it('spells lifetimes and units in the interface language', () => {
    expect(cacheDurationLabel('1h', t)).toBe('1 hour')
    expect(cacheDurationLabel('45m', t)).toBe('45 minutes')
    expect(cacheDurationLabel('5m', tZh)).toBe('5 分钟')
    expect(cacheDurationLabel('odd', t)).toBe('odd')
    expect(cacheUnitLabel('h', t)).toBe('hours')
  })

  it('offers only the choices some model follows', () => {
    expect(cacheChoices([CLAUDE])).toEqual(['none', 'short', 'long', 'custom'])
    expect(cacheChoices([GATEWAY])).toEqual(['short', 'long', 'custom'])
    expect(cacheChoices([AUTOMATIC])).toEqual([])
  })

  it('resolves what a group gets under each setting', () => {
    expect(cacheOutcome(CLAUDE, undefined)).toEqual({ kind: 'lifetime', duration: '5m', writeCost: 1.25, follows: true })
    expect(cacheOutcome(CLAUDE, 'none')).toEqual({ kind: 'off', follows: true })
    expect(cacheOutcome(OLDER_GPT, 'none')).toEqual({ kind: 'lifetime', duration: '24h', follows: false })
    expect(cacheOutcome(OLDER_GPT, 'long')).toEqual({ kind: 'lifetime', duration: '24h', follows: false })
    expect(cacheOutcome(CLAUDE, '1h')).toEqual({ kind: 'lifetime', duration: '1h', writeCost: 2, follows: true })
    expect(cacheOutcome(CLAUDE, '45m')).toEqual({ kind: 'lifetime', duration: '45m', follows: true, unlisted: ['5m', '1h'] })
    expect(cacheOutcome(AUTOMATIC, '45m')).toEqual({ kind: 'automatic', follows: false })
  })

  it('sums a provider up in one phrase', () => {
    expect(cacheSummary([GPT, OLDER_GPT], undefined, t)).toBe('Cache 30 minutes / 24 hours')
    expect(cacheSummary([CLAUDE, AUTOMATIC], 'long', t)).toBe('Cache 1 hour')
    expect(cacheSummary([GPT, OLDER_GPT], 'none', t)).toBe('Cache off')
    expect(cacheSummary([AUTOMATIC], undefined, t)).toBe('Automatic cache')
  })
})

describe('PromptCacheField', () => {
  it('names the documented lifetimes and stores nothing for the default', () => {
    const changed = mount([CLAUDE])
    expect(screen.getAllByRole('radio').map(option => option.textContent)).toEqual(['Off', '5 minutesDefault', '1 hour', 'Custom'])
    expect(rows()).toEqual(['12 models | 5 minutes | Write price 1.25×'])
    choose('1 hour')
    expect(changed).toHaveBeenLastCalledWith('long')
    expect(rows()).toEqual(['12 models | 1 hour | Write price 2×'])
    choose('Off')
    expect(changed).toHaveBeenLastCalledWith('none')
    expect(rows()).toEqual(['12 models | Not cached | '])
    choose('5 minutesDefault')
    expect(changed).toHaveBeenLastCalledWith(undefined)
  })

  it('stores the default by name when a lower layer sets another lifetime', () => {
    const changed = mount([CLAUDE], { inherited: 'long' })
    expect(screen.getByRole('radio', { name: '1 hour' }).getAttribute('aria-checked')).toBe('true')
    choose('5 minutesDefault')
    expect(changed).toHaveBeenLastCalledWith('short')
  })

  it('says which models ignore the setting', () => {
    mount([GPT, OLDER_GPT], { value: 'none' })
    expect(rows()).toEqual(['GPT-5.6 and later7 models | Not cached | ', 'Earlier GPT models32 models | 24 hours | Fixed, cannot be turned off'])
    choose('12 hours')
    expect(rows()).toEqual(['GPT-5.6 and later7 models | 12 hours | Write price 2.5×', 'Earlier GPT models32 models | 24 hours | Fixed by the provider'])
  })

  it('starts a custom lifetime from the one in effect and edits its amount and unit', () => {
    const changed = mount([CLAUDE], { value: 'long' })
    choose('Custom')
    expect(changed).toHaveBeenLastCalledWith('1h')
    const amount = screen.getByRole<HTMLInputElement>('textbox', { name: 'Custom lifetime' })
    const unit = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Unit' })
    expect([...unit.options].map(option => option.text)).toEqual(['minutes', 'hours', 'days'])
    fireEvent.change(unit, { target: { value: 'm' } })
    fireEvent.change(amount, { target: { value: '4x5' } })
    expect(changed).toHaveBeenLastCalledWith('45m')
    fireEvent.keyDown(amount, { key: 'ArrowUp' })
    expect(changed).toHaveBeenLastCalledWith('46m')
    fireEvent.keyDown(amount, { key: 'ArrowDown' })
    fireEvent.keyDown(amount, { key: 'Enter' })
    expect(changed).toHaveBeenLastCalledWith('45m')
    expect(rows()).toEqual(['12 models | 45 minutes | The official API accepts only 5 minutes and 1 hour and will reject the requests'])
    // Another choice keeps the typed lifetime for the next time.
    choose('Off')
    choose('Custom')
    expect(changed).toHaveBeenLastCalledWith('45m')
  })

  it('goes on to the amount after a mouse click only', () => {
    mount([CLAUDE])
    const custom = screen.getByRole('radio', { name: 'Custom' })
    fireEvent.pointerDown(custom, { pointerType: 'mouse' })
    choose('Custom')
    const amount = screen.getByRole<HTMLInputElement>('textbox', { name: 'Custom lifetime' })
    expect(document.activeElement).toBe(amount)
    expect([amount.selectionStart, amount.selectionEnd]).toEqual([0, 1])
    choose('Off')
    fireEvent.pointerDown(custom, { pointerType: 'touch' })
    choose('Custom')
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Custom lifetime' }))
    choose('1 hour')
    const longest = screen.getByRole('radio', { name: '1 hour' })
    longest.focus()
    fireEvent.keyDown(longest, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(custom)
  })

  it('marks an amount of zero or nothing as invalid', () => {
    const changed = mount([CLAUDE], { value: '45m' })
    const amount = screen.getByRole<HTMLInputElement>('textbox', { name: 'Custom lifetime' })
    fireEvent.change(amount, { target: { value: '' } })
    expect(changed).toHaveBeenLastCalledWith('m')
    expect(amount.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText(en.cacheCustomInvalid).id).toBe(amount.getAttribute('aria-describedby'))
    expect(rows()).toEqual(['12 models | 5 minutes | Write price 1.25×'])
  })

  it('leaves the verdict on an undocumented lifetime to an endpoint that is not the vendor’s', () => {
    mount([{ ...CLAUDE, models: 1 }, GATEWAY], { value: '90s', official: false })
    expect(within(screen.getByRole('combobox', { name: 'Unit' })).getByRole('option', { name: 'seconds' })).toBeTruthy()
    expect(rows()).toEqual([
      `Claude models1 model | 90 seconds | ${en.cacheRelayDecides}`, `Other models1 model | 90 seconds | ${en.cacheRelayDecides}`,
    ])
  })

  it('shows only what happens when the provider decides alone', () => {
    mount([AUTOMATIC])
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(rows()).toEqual(['25 models | Automatic | '])
  })

  it('names the segments of a gateway whose lifetimes are partly unknown', () => {
    mount([GATEWAY])
    expect(screen.getAllByRole('radio').map(option => option.textContent)).toEqual(['Default', '24 hours', 'Custom'])
    expect(rows()).toEqual(['1 model | Automatic | '])
    choose('Custom')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Custom lifetime' }).value).toBe('24')
  })
})
