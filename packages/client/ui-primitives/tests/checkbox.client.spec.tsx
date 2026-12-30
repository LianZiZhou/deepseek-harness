// @vitest-environment jsdom
/** The shared checkbox keeps native label activation and controlled state. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Checkbox, CheckboxMark } from '../src/client/Checkbox.tsx'

afterEach(cleanup)

it('requests a checked state through its visible label and follows the owner', () => {
  const onChange = vi.fn()
  const { rerender } = render(<Checkbox label="Images" checked={false} onChange={onChange} />)
  fireEvent.click(screen.getByText('Images'))
  expect(onChange).toHaveBeenLastCalledWith(true)
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Images' }).checked).toBe(false)
  rerender(<Checkbox label="Images" checked onChange={onChange} />)
  fireEvent.click(screen.getByRole('checkbox'))
  expect(onChange).toHaveBeenLastCalledWith(false)
})

it('refuses label activation while disabled', () => {
  const onChange = vi.fn()
  render(<Checkbox label="Images" checked disabled onChange={onChange} />)
  fireEvent.click(screen.getByText('Images'))
  expect(onChange).not.toHaveBeenCalled()
  expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true)
})

it('marks initial modal focus only when requested', () => {
  const view = render(<Checkbox label="Acknowledge" checked={false} onChange={() => {}} />)
  expect(screen.getByRole('checkbox').hasAttribute('data-modal-autofocus')).toBe(false)
  view.rerender(<Checkbox label="Acknowledge" checked={false} onChange={() => {}} modalAutofocus />)
  expect(screen.getByRole('checkbox').hasAttribute('data-modal-autofocus')).toBe(true)
  expect(document.activeElement).not.toBe(screen.getByRole('checkbox'))
})

it('preserves caller hover text', () => {
  const onChange = vi.fn()
  render(<Checkbox label="Office" checked={false} onChange={onChange} title="Office tools" />)
  expect(screen.getByText('Office')).toBeTruthy()
  const input = screen.getByRole('checkbox', { name: 'Office' })
  expect(input.closest('label')?.title).toBe('Office tools')
  fireEvent.click(input)
  expect(onChange).toHaveBeenLastCalledWith(true)
})

it('shows the mixed state of a partly checked group until the owner clears it', () => {
  const view = render(<Checkbox label="Select all" checked={false} indeterminate onChange={() => {}} />)
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select all' }).indeterminate).toBe(true)
  view.rerender(<Checkbox label="Select all" checked onChange={() => {}} />)
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select all' }).indeterminate).toBe(false)
})

it('draws the box of an element that carries the checked state itself', () => {
  const view = render(<span role="treeitem" aria-checked="mixed" aria-selected={false}><CheckboxMark checked="mixed" className="lead" /></span>)
  const box = view.container.querySelector('.lead')!
  expect(box.getAttribute('aria-hidden')).toBe('true')
  expect(box.getAttribute('data-checked')).toBe('mixed')
  view.rerender(<CheckboxMark checked />)
  expect(view.container.querySelector('[data-checked="true"]')).not.toBeNull()
  view.rerender(<CheckboxMark checked={false} />)
  expect(view.container.querySelector('[data-checked]')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
})
