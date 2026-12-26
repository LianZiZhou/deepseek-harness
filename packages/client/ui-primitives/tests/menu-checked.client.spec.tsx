// @vitest-environment jsdom
/** On/off option rows: role, state, trailing check, and keyboard reach. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Menu } from '../src/client/Menu.tsx'

afterEach(cleanup)

it('exposes option rows as checkable items and reserves the space of a cleared check', () => {
  const onSelect = vi.fn<(id: string) => void>()
  render(<Menu open anchor={<button type="button">Options</button>} onClose={() => {}} onSelect={onSelect} items={[
    { id: 'on', label: 'On', checked: true },
    { id: 'off', label: 'Off', checked: false },
    { id: 'action', label: 'Action' },
  ]} />)
  const on = screen.getByRole('menuitemcheckbox', { name: 'On', checked: true })
  const off = screen.getByRole('menuitemcheckbox', { name: 'Off', checked: false })
  const action = screen.getByRole('menuitem', { name: 'Action' })
  expect(on.querySelector('svg')).not.toBeNull()
  expect(off.querySelector('svg')).toBeNull()
  expect(off.childElementCount).toBe(on.childElementCount)
  expect(action.childElementCount).toBe(1)
  expect(action.getAttribute('aria-checked')).toBeNull()

  screen.getByRole('button', { name: 'Options' }).focus()
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(on)
  fireEvent.keyDown(on, { key: 'ArrowDown' })
  fireEvent.click(off)
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('off')
})
