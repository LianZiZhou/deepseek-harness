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

  it('leaves room for its padding and border, so text within maxRows does not scroll', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(76)
    const style = document.createElement('style')
    style.textContent = 'textarea { box-sizing: border-box; padding: 5px 10px; border: 1px solid; line-height: 22px }'
    document.head.append(style)
    try {
      const { rerender } = render(<TextArea value={'a\nb\nc'} onChange={vi.fn()} ariaLabel="body" rows={1} maxRows={4} />)
      const field = screen.getByLabelText('body')
      expect(field.style.height).toBe('78px')
      // Four whole rows of 22px, 10px of padding, and 2px of border.
      height.mockReturnValue(500)
      rerender(<TextArea value={'a\n'.repeat(20)} onChange={vi.fn()} ariaLabel="body" rows={1} maxRows={4} />)
      expect(field.style.height).toBe('100px')
    }
    finally {
      height.mockRestore()
      style.remove()
    }
  })

  it('marks itself rejected and refuses edits when disabled', () => {
    render(<TextArea value="" onChange={vi.fn()} ariaLabel="body" invalid monospace disabled />)
    const field = screen.getByLabelText('body')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(field.hasAttribute('disabled')).toBe(true)
  })
})
