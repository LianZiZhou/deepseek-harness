/** Application popups: which `window.open` requests open a window, and how the window is confined. */
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { appPopupResponse, confineAppPopup } from '../src/app-popup.ts'

describe('application popups', () => {
  it('allows only a blank page with the popup frame-name prefix', () => {
    expect(appPopupResponse({ url: 'about:blank', frameName: 'dsh-popup:subagent-debugger' })).toMatchObject({ action: 'allow' })
    expect(appPopupResponse({ url: 'about:blank', frameName: '_blank' })).toBeUndefined()
    expect(appPopupResponse({ url: 'https://example.com/', frameName: 'dsh-popup:subagent-debugger' })).toBeUndefined()
  })

  it('keeps the popup from opening windows or navigating', () => {
    const webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() })
    confineAppPopup({ webContents } as never)
    const handler = webContents.setWindowOpenHandler.mock.calls[0]![0] as () => { action: string }
    expect(handler()).toEqual({ action: 'deny' })
    const navigation = { preventDefault: vi.fn() }
    webContents.emit('will-navigate', navigation, 'https://example.com/')
    expect(navigation.preventDefault).toHaveBeenCalledOnce()
  })
})
