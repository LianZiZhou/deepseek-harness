/**
 * A named same-origin popup window that hosts the debugger outside the main
 * page. The opener keeps the state; the popup only receives a React portal
 * and mirrored copies of the opener's stylesheets, root attributes, and icon
 * sprite.
 */

/**
 * Frame name of the popup. The `dsh-popup:` prefix is the Desktop rule
 * (`apps/desktop/src/app-popup.ts`) that opens such an `about:blank` request
 * as an application window instead of denying it.
 */
export const DEBUGGER_POPUP_NAME = 'dsh-popup:subagent-debugger'

/** Initial size of the popup; the user can resize it. */
const POPUP_FEATURES = 'popup,width=1080,height=720'

/** One open popup and its teardown. */
export interface DebuggerPopup {
  /** Element in the popup document that receives the portal. */
  readonly root: HTMLElement
  /** Bring the popup to the front where the browser allows it. */
  readonly focus: () => void
  /** Stop mirroring and close the popup. */
  readonly close: () => void
}

/** Opens the popup, or returns undefined when the browser blocks it. */
export type OpenDebuggerPopup = (title: string, onClosed: () => void) => DebuggerPopup | undefined

/**
 * Copy one stylesheet node of the opener into the popup document.
 * @param node - a `style` element or a stylesheet `link` of the opener.
 * @param target - popup document.
 * @returns the copy, or undefined for other nodes.
 */
function copyStyle(node: Node, target: Document): Element | undefined {
  if (node instanceof HTMLStyleElement) {
    const copy = target.createElement('style')
    copy.textContent = node.textContent
    return copy
  }
  if (node instanceof HTMLLinkElement && node.rel === 'stylesheet') {
    const copy = target.createElement('link')
    copy.rel = 'stylesheet'
    // The absolute URL, because the popup document is `about:blank`.
    copy.href = node.href
    return copy
  }
  return undefined
}

/** Marks the icon sprite that ui-theme puts in the body; product icons `<use>` its symbols by id. */
const ICON_SPRITE_SELECTOR = 'svg[data-dsh-icon-sprite]'

/**
 * Whether a node is the opener's icon sprite.
 * @param node - an added or removed body child.
 * @returns true for the sprite element.
 */
function isIconSprite(node: Node): boolean {
  return node instanceof Element && node.matches(ICON_SPRITE_SELECTOR)
}

/**
 * Copy every attribute of one element onto another, replacing the old ones.
 * @param from - opener element.
 * @param to - popup element.
 */
function copyAttributes(from: Element, to: Element): void {
  for (const name of to.getAttributeNames()) to.removeAttribute(name)
  for (const { name, value } of from.attributes) to.setAttribute(name, value)
}

/**
 * Open the debugger popup from the opener window.
 * @param opener - the main page window.
 * @param title - popup document title.
 * @param onClosed - called once when the user closes the popup.
 * @returns the popup, or undefined when the browser blocked it.
 */
export function openDebuggerPopup(opener: Window, title: string, onClosed: () => void): DebuggerPopup | undefined {
  const popup = opener.open('', DEBUGGER_POPUP_NAME, POPUP_FEATURES)
  if (popup === null) return undefined
  const source = opener.document
  const target = popup.document
  copyAttributes(source.documentElement, target.documentElement)
  copyAttributes(source.body, target.body)
  // A popup left by a reloaded opener still holds the old copies.
  target.head.replaceChildren()
  target.body.replaceChildren()
  target.title = title
  const copies = new Map<Node, Element>()
  const mirror = (node: Node): void => {
    const copy = copyStyle(node, target)
    if (copy === undefined) return
    copies.set(node, copy)
    target.head.append(copy)
  }
  for (const node of source.head.childNodes) mirror(node)
  const headObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) mirror(node)
      for (const node of record.removedNodes) {
        copies.get(node)?.remove()
        copies.delete(node)
      }
    }
  })
  headObserver.observe(source.head, { childList: true })
  // Theme and locale live on the root and body attributes.
  const rootObserver = new MutationObserver(() => {
    copyAttributes(source.documentElement, target.documentElement)
    copyAttributes(source.body, target.body)
  })
  rootObserver.observe(source.documentElement, { attributes: true })
  rootObserver.observe(source.body, { attributes: true })
  // Icons reference sprite symbols by id within their own document.
  const spriteObserver = new MutationObserver(() => { mirrorSprites() })
  const mirrorSprites = (): void => {
    for (const copy of target.querySelectorAll(ICON_SPRITE_SELECTOR)) copy.remove()
    spriteObserver.disconnect()
    for (const sprite of source.querySelectorAll(ICON_SPRITE_SELECTOR)) {
      target.body.prepend(target.importNode(sprite, true))
      spriteObserver.observe(sprite, { subtree: true, childList: true, attributes: true, characterData: true })
    }
  }
  mirrorSprites()
  const bodyObserver = new MutationObserver((records) => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(isIconSprite))) mirrorSprites()
  })
  bodyObserver.observe(source.body, { childList: true })
  const root = target.createElement('div')
  root.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;'
  target.body.append(root)

  let open = true
  const dispose = (): void => {
    open = false
    headObserver.disconnect()
    rootObserver.disconnect()
    spriteObserver.disconnect()
    bodyObserver.disconnect()
    popup.removeEventListener('pagehide', closedByUser)
    opener.removeEventListener('pagehide', closeWithOpener)
  }
  const closedByUser = (): void => {
    if (!open) return
    dispose()
    onClosed()
  }
  const closeWithOpener = (): void => { popup.close() }
  popup.addEventListener('pagehide', closedByUser)
  opener.addEventListener('pagehide', closeWithOpener)
  return {
    root,
    focus: () => { popup.focus() },
    close: () => {
      if (!open) return
      dispose()
      popup.close()
    },
  }
}
