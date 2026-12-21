/** 每个聊天流共用一个视口观察器，行的锚点保留在原来的父元素中。 */
import { useEffect, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { ChatNodeOwnerProps } from '../contract/slots.ts'

interface FlowClip {
  readonly height: number
  readonly text: string
}

// 保留有独立锚点、可变高度、编辑状态或单独查找入口的子树。
const RETAIN = [
  '[data-chat-anchor-key]', '[data-chat-motion]', '[data-chat-steering-batch]', '[hidden]', '[aria-expanded=true]',
  'input', 'textarea', 'select', '[contenteditable]', 'img', 'audio', 'video', 'iframe', 'canvas', 'details',
].join(',')

function capture(row: HTMLElement, height: number): FlowClip | null {
  if (height <= 0 || !row.isConnected || row.closest('[hidden]') !== null || row.dataset.chatMotion !== undefined) return null
  const selection = row.ownerDocument.getSelection()
  if (row.contains(row.ownerDocument.activeElement)) return null
  if (selection !== null && !selection.isCollapsed) {
    for (let index = 0; index < selection.rangeCount; index++) {
      if (selection.getRangeAt(index).intersectsNode(row)) return null
    }
  }
  if (row.querySelector('[data-text-interaction-source]') === null || row.querySelector(RETAIN) !== null) return null
  // 只读取排版后的可见文字；不能从消息载荷或隐藏的子节点重建查找文本。
  const text = row.innerText
  return text ? { text, height } : null
}

/** 只在行进出缓冲区时通知对应的席位，最后一个席位离开后断开观察器。 */
export class FlowWindow {
  private observer: IntersectionObserver | undefined
  private readonly listeners = new Map<Element, (clip: FlowClip | null) => void>()
  private readonly pinned = new WeakSet<HTMLElement>()

  /**
   * 保留读者已经操作过的控件及其局部状态。
   * @param event - 行上的焦点或指针事件。
   */
  readonly pin = (event: { currentTarget: HTMLElement }): void => {
    this.pinned.add(event.currentTarget)
  }

  /**
   * 观察一条已完成的消息。
   * @param row - 持续挂载的行锚点。
   * @param update - 传入实测占位信息，回到缓冲区时传入空值。
   * @returns 解除观察的函数。
   */
  observe(row: HTMLElement, update: (clip: FlowClip | null) => void): () => void {
    const column = row.closest('[data-chat-flow]')
    const root = row.closest('[data-conversation-scroll]') ?? column?.parentElement
    this.observer ??= new IntersectionObserver((entries) => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        const listener = this.listeners.get(target)
        if (listener === undefined || !(target instanceof HTMLElement)) continue
        if (isIntersecting || this.pinned.has(target)) listener(null)
        else listener(capture(target, boundingClientRect.height))
      }
    }, { root: root ?? null, rootMargin: '100% 0px' })
    this.listeners.set(row, update)
    this.observer.observe(row)
    return () => {
      this.listeners.delete(row)
      this.observer?.unobserve(row)
      if (this.listeners.size > 0) return
      this.observer?.disconnect()
      this.observer = undefined
    }
  }
}

/**
 * 查找和全选在浏览器执行默认操作前恢复完整内容。浏览器不通知查找结束，故保持到视图卸载。
 * @returns 当前视图的观察器，或在需要完整 DOM 时返回空值。
 */
export function useFlowWindow(): FlowWindow | null {
  const [flow, setFlow] = useState(() => typeof IntersectionObserver === 'undefined' ? null : new FlowWindow())
  useEffect(() => {
    if (flow === null) return
    const restore = (): void => { flushSync(() => { setFlow(null) }) }
    const onKey = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase()
      const command = event.ctrlKey || event.metaKey
      const find = key === 'f3' || (command && (key === 'f' || key === 'g'))
      const selectAll = command && key === 'a' && !(event.target instanceof Element
        && event.target.closest('input, textarea, [contenteditable]') !== null)
      if (find || selectAll) restore()
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('beforematch', restore, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('beforematch', restore, true)
    }
  }, [flow])
  return flow
}

/**
 * 仅复用同一份渲染输入的实测值，节点替换和展示策略变化后重新测量。
 * @param flow - 所属视口；活动、隐藏和分组内的行不参与裁剪。
 * @param ref - 行锚点。
 * @param owner - 当前渲染输入。
 * @returns 屏幕外的文字占位，或空值以挂载完整内容。
 */
export function useFlowClip(
  flow: FlowWindow | null, ref: RefObject<HTMLElement | null>, owner: ChatNodeOwnerProps | null,
): FlowClip | null {
  const [snapshot, setSnapshot] = useState<{ owner: ChatNodeOwnerProps; clip: FlowClip } | null>(null)
  useEffect(() => {
    const row = ref.current
    if (flow === null || row === null || owner === null) return
    return flow.observe(row, (clip) => { setSnapshot(clip === null ? null : { owner, clip }) })
  }, [flow, ref, owner])
  return flow !== null && snapshot?.owner === owner ? snapshot.clip : null
}
