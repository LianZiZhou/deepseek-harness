// @vitest-environment jsdom
/** The multi-line field that grows with its text. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TextArea } from '../src/client/page/TextArea.tsx'

afterEach(cleanup)

describe('the multi-line field', () => {
  it('reports each keystroke and grows with its text', () => {
    const onChange = vi.fn()
    render(<TextArea value="a" onChange={onChange} ariaLabel="body" rows={2} maxRows={4} />)
    const field = screen.getByLabelText('body')
    fireEvent.change(field, { target: { value: 'ab' } })
    expect(onChange).toHaveBeenCalledWith('ab')
    expect(field.getAttribute('style')).toContain('height')
  })

  it('marks itself rejected and refuses edits when disabled', () => {
    render(<TextArea value="" onChange={vi.fn()} ariaLabel="body" invalid monospace disabled />)
    const field = screen.getByLabelText('body')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.hasAttribute('disabled')).toBe(true)
  })
})
