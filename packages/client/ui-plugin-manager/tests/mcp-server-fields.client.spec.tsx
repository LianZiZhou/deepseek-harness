// @vitest-environment jsdom
/** Editing the rows of the MCP server form. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyDraft, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { libraryEn } from '../src/client/library-locales.ts'
import { McpServerFields, type McpServerFormTranslate } from '../src/client/McpServerFields.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t: McpServerFormTranslate = (key, params = {}) => Object.entries(params)
  .reduce<string>((text, [name, value]) => text.replace(`{${name}}`, String(value)), libraryEn[key])

function Form({ initial }: { readonly initial: ServerDraft }) {
  const [draft, setDraft] = useState(initial)
  return <McpServerFields draft={draft} onChange={setDraft} nameLocked={false} idPrefix="form" problems={[]} t={t} />
}

const values = (group: string, label: RegExp | string) => within(screen.getByRole('group', { name: group }))
  .getAllByLabelText<HTMLInputElement>(label).map(input => input.value)

it('removes the chosen request header and names the icon button in its tooltip', () => {
  vi.useFakeTimers()
  const header = (key: string) => ({ key, value: '1', secret: false })
  render(<Form initial={{ ...emptyDraft(), headers: [header('X-First'), header('X-Second'), header('X-Third')] }} />)
  const second = screen.getAllByRole('button', { name: libraryEn['form.removeRow'] })[1]!
  expect(second.textContent).toBe('')
  fireEvent.pointerEnter(second)
  fireEvent.mouseEnter(second)
  act(() => { vi.advanceTimersByTime(500) })
  expect(screen.getByRole('tooltip').textContent).toBe(libraryEn['form.removeRow'])
  fireEvent.click(second)
  expect(values(libraryEn['form.headers'], libraryEn['form.rowKey'])).toEqual(['X-First', 'X-Third'])
})

it('removes the chosen argument of a local command', () => {
  render(<Form initial={{ ...emptyDraft(), transport: 'stdio', args: ['-y', 'example-server', '--root'] }} />)
  fireEvent.click(screen.getAllByRole('button', { name: libraryEn['form.removeRow'] })[1]!)
  expect(values(libraryEn['form.args'], /^Argument \d$/)).toEqual(['-y', '--root'])
})
