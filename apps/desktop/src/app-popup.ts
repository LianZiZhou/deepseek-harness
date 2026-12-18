/**
 * Renderer popups that the Desktop opens as application windows. A renderer
 * requests one with `window.open('', 'dsh-popup:<name>', features)`; the
 * window stays on `about:blank`, and the opener renders into it.
 */
import type { BrowserWindow, HandlerDetails, WindowOpenHandlerResponse } from 'electron'

/** Frame-name prefix of an application popup. */
export const APP_POPUP_FRAME_PREFIX = 'dsh-popup:'

/**
 * Decide a `window.open` request for an application popup.
 * @param details - Electron's window-open request.
 * @returns an allow response for an `about:blank` application popup, or undefined for any other request.
 */
export function appPopupResponse(details: Pick<HandlerDetails, 'url' | 'frameName'>): WindowOpenHandlerResponse | undefined {
  if (!details.frameName.startsWith(APP_POPUP_FRAME_PREFIX) || details.url !== 'about:blank') return undefined
  return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } }
}

/**
 * Keep an application popup on `about:blank`: it opens no windows and follows no navigation.
 * @param popup - the window Electron created for an allowed request.
 */
export function confineAppPopup(popup: Pick<BrowserWindow, 'webContents'>): void {
  popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  popup.webContents.on('will-navigate', (event) => { event.preventDefault() })
}
