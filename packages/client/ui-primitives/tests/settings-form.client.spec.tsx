// @vitest-environment jsdom
/** The settings form frame: what it says in each state, and that leaving it discards. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsForm } from '../src/client/settings-form/SettingsForm.tsx'
import type { SettingsFormShell } from '../src/client/settings-form/form-model.ts'

afterEach(cleanup)

const labels = {
  unavailable: 'Not loaded.',
  readOnly: 'Read-only.',
  saveFailed: 'Not accepted.',
  save: 'Save',
  saving: 'Saving…',
}

const settled: SettingsFormShell = { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false }

function renderForm(state: Partial<SettingsFormShell> = {}) {
  const onSave = vi.fn()
  const onDiscard = vi.fn()
  render(
    <SettingsForm labels={labels} state={{ ...settled, ...state }} onSave={onSave} onDiscard={onDiscard}>
      <input aria-label="Field" />
    </SettingsForm>,
  )
  return { onSave, onDiscard }
}

it('says the namespace is not served in place of the controls', () => {
  renderForm({ available: false })

  expect(screen.getByRole('status').textContent).toBe(labels.unavailable)
  expect(screen.queryByLabelText('Field')).toBeNull()
})

it('keeps the save inert until something is staged, then saves on click', () => {
  const { onSave } = renderForm()
  expect(screen.getByRole('button', { name: labels.save })).toHaveProperty('disabled', true)
  cleanup()

  const dirty = renderForm({ dirty: true })
  fireEvent.click(screen.getByRole('button', { name: labels.save }))
  expect(dirty.onSave).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
})

it('blocks the save while a draft is invalid or one is in flight, and reports a refused save', () => {
  renderForm({ dirty: true, invalid: true })
  expect(screen.getByRole('button', { name: labels.save })).toHaveProperty('disabled', true)
  cleanup()

  renderForm({ dirty: true, saving: true })
  expect(screen.getByRole('button', { name: labels.saving })).toHaveProperty('disabled', true)
  cleanup()

  renderForm({ dirty: true, failed: true })
  expect(screen.getByRole('status').textContent).toBe(labels.saveFailed)
})

it('says why a save was held back when another writer was first, if the owner has copy for it', () => {
  const props = { state: { ...settled, dirty: true, failed: true, conflict: true }, onSave: vi.fn(), onDiscard: vi.fn() }
  const { rerender } = render(<SettingsForm {...props} labels={{ ...labels, conflict: 'Changed elsewhere.' }}><span /></SettingsForm>)
  expect(screen.getByRole('status').textContent).toBe('Changed elsewhere.')
  rerender(<SettingsForm {...props} labels={labels} saveBar={{ unsaved: 'Unsaved.', discard: 'Discard' }}><span /></SettingsForm>)
  expect(screen.getByRole('status').textContent).toBe(labels.saveFailed)
})

it('says the document is read-only over the controls', () => {
  renderForm({ writable: false })

  expect(screen.getByRole('status').textContent).toBe(labels.readOnly)
  expect(screen.getByLabelText('Field')).toBeTruthy()
})

it.each([true, false])('normalizes the first child inset only when requested (writable=%s)', (writable) => {
  const props = { labels, state: { ...settled, writable }, onSave: vi.fn(), onDiscard: vi.fn() }
  const { container, rerender } = render(<SettingsForm {...props} flushStart><input aria-label="Field" /></SettingsForm>)
  const form = container.firstElementChild
  const input = screen.getByLabelText('Field')
  expect(form?.hasAttribute('data-flush-start')).toBe(true)
  rerender(<SettingsForm {...props}><input aria-label="Field" /></SettingsForm>)
  expect(container.firstElementChild).toBe(form)
  expect(screen.getByLabelText('Field')).toBe(input)
  expect(form?.hasAttribute('data-flush-start')).toBe(false)
})

it('shows the save bar only while there is something to save or a refused save to report', () => {
  const props = { labels, saveBar: { unsaved: 'Unsaved.', discard: 'Discard' }, onSave: vi.fn(), onDiscard: vi.fn() }
  const form = (state: Partial<SettingsFormShell>) => (
    <SettingsForm {...props} state={{ ...settled, ...state }}><input aria-label="Field" /></SettingsForm>
  )
  const { rerender } = render(form({}))
  expect(screen.queryByRole('button')).toBeNull()

  rerender(form({ dirty: true }))
  expect(screen.getByRole('status').textContent).toBe('Unsaved.')
  fireEvent.click(screen.getByRole('button', { name: labels.save }))
  expect(props.onSave).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(props.onDiscard).toHaveBeenCalledOnce()

  rerender(form({ dirty: true, invalid: true }))
  expect(screen.getByRole('button', { name: labels.save })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', false)

  rerender(form({ dirty: true, saving: true }))
  expect(screen.getByRole('button', { name: labels.saving })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', true)

  rerender(form({ dirty: true, failed: true }))
  expect(screen.getByRole('status').textContent).toBe(labels.saveFailed)
})

it('discards when it leaves the page, calling the latest discard it was given', () => {
  const first = vi.fn()
  const second = vi.fn()
  const { rerender, unmount } = render(
    <SettingsForm labels={labels} state={settled} onSave={vi.fn()} onDiscard={first}><span /></SettingsForm>,
  )
  rerender(<SettingsForm labels={labels} state={settled} onSave={vi.fn()} onDiscard={second}><span /></SettingsForm>)

  unmount()

  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledOnce()
})
