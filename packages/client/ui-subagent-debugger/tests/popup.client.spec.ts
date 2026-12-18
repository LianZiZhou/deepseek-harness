// @vitest-environment jsdom
/** The popup window: style and root-attribute mirroring, and closing from either side. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEBUGGER_POPUP_NAME, openDebuggerPopup } from '../src/client/popup.ts'

/** A popup stand-in with its own document. */
function fakePopup() {
  const target = document.implementation.createHTMLDocument('')
  const events = new EventTarget()
  return Object.assign(events, { document: target, close: vi.fn(), focus: vi.fn() })
}

afterEach(() => {
  document.head.replaceChildren()
  document.documentElement.removeAttribute('data-theme')
})

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('debugger popup', () => {
  it('returns undefined when the browser blocks the popup', () => {
    const opener = { open: vi.fn(() => null) } as never as Window
    expect(openDebuggerPopup(opener, 'Debugger', vi.fn())).toBeUndefined()
  })

  it('mirrors stylesheets and root attributes, and reports a close by the user once', async () => {
    const style = document.createElement('style')
    style.textContent = '.a { color: red }'
    document.head.append(style)
    document.documentElement.setAttribute('data-theme', 'dark')
    const sprite = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    sprite.setAttribute('data-dsh-icon-sprite', '')
    sprite.innerHTML = '<symbol id="dsw-icon-a-regular"></symbol>'
    document.body.prepend(sprite)
    const popup = fakePopup()
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as never)
    const onClosed = vi.fn()
    const handle = openDebuggerPopup(window, 'Debugger', onClosed)!
    expect(open).toHaveBeenCalledWith('', DEBUGGER_POPUP_NAME, expect.stringContaining('popup'))
    expect(popup.document.title).toBe('Debugger')
    expect(popup.document.head.querySelector('style')?.textContent).toBe('.a { color: red }')
    expect(popup.document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(popup.document.body.contains(handle.root)).toBe(true)
    expect(popup.document.getElementById('dsw-icon-a-regular')).not.toBeNull()
    sprite.innerHTML = '<symbol id="dsw-icon-b-regular"></symbol>'
    await flush()
    expect(popup.document.getElementById('dsw-icon-a-regular')).toBeNull()
    expect(popup.document.getElementById('dsw-icon-b-regular')).not.toBeNull()
    sprite.remove()
    await flush()
    expect(popup.document.getElementById('dsw-icon-b-regular')).toBeNull()

    const later = document.createElement('link')
    later.rel = 'stylesheet'
    later.href = '/late.css'
    document.head.append(later)
    document.documentElement.setAttribute('data-theme', 'light')
    await flush()
    expect(popup.document.head.querySelector('link')?.getAttribute('href')).toBe(new URL('/late.css', location.href).href)
    expect(popup.document.documentElement.getAttribute('data-theme')).toBe('light')
    later.remove()
    await flush()
    expect(popup.document.head.querySelector('link')).toBeNull()

    popup.dispatchEvent(new Event('pagehide'))
    popup.dispatchEvent(new Event('pagehide'))
    expect(onClosed).toHaveBeenCalledOnce()
    open.mockRestore()
  })

  it('closes the popup without reporting a user close, and when the opener unloads', () => {
    const popup = fakePopup()
    const open = vi.spyOn(window, 'open').mockReturnValue(popup as never)
    const onClosed = vi.fn()
    openDebuggerPopup(window, 'Debugger', onClosed)!.close()
    expect(popup.close).toHaveBeenCalledOnce()
    popup.dispatchEvent(new Event('pagehide'))
    expect(onClosed).not.toHaveBeenCalled()

    const second = fakePopup()
    open.mockReturnValue(second as never)
    openDebuggerPopup(window, 'Debugger', vi.fn())
    window.dispatchEvent(new Event('pagehide'))
    expect(second.close).toHaveBeenCalledOnce()
    open.mockRestore()
  })
})
