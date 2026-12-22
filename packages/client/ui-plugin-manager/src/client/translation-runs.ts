/** 概述译文由插件管理服务持有，切换页面不会中断接收。 */
import type { SessionEventWindow, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** 一份概述最近一次翻译的进度。 */
export interface OverviewTranslationRun {
  /** `incomplete` 表示回合未正常完成，或没有返回正文。 */
  readonly status: 'streaming' | 'done' | 'incomplete'
  /** 已收到的译文 Markdown，不含思考内容。 */
  readonly text: string
  /** 概述位置当前是否显示译文。 */
  readonly shown: boolean
  /** 打开执行翻译的对话。 */
  readonly open: () => void
}

/** 按概述标识索引的翻译，标识来自 `bundleDetailKey`。 */
export type OverviewTranslationRuns = Readonly<Record<string, OverviewTranslationRun>>

/**
 * 读取会话第一个回合的回复正文。输出达到上限后的续写会接在前文之后，调用工具的步骤不属于译文。
 * 每条回复只取最后一个非空文本块，因为进度说明会先以独立文本块发送。
 * @param entries - 会话事件窗口中的条目。
 * @returns 当前正文，以及回合结束后的状态。
 */
export function translationReply(entries: SessionEventWindow['entries']): Pick<OverviewTranslationRun, 'status' | 'text'> {
  let settled = ''
  let live = ''
  let attempt: string | undefined
  for (const { event } of entries) {
    if (event.type === 'assistant/live-chunk') {
      const { attemptId, chunk } = event.data
      if (attemptId !== attempt || (chunk.type === 'block-start' && chunk.blockType === 'text')) live = ''
      attempt = attemptId
      if (chunk.type === 'text-delta') live += chunk.text
    } else if (event.type === 'assistant/message') {
      const { content } = event.data.message
      live = ''
      if (content.some(block => block.type === 'tool-call')) settled = ''
      else settled += content.flatMap(block => block.type === 'text' && block.text.trim() ? [block.text] : []).at(-1) ?? ''
    } else if (event.type === 'assistant/attempt') {
      live = ''
    } else if (event.type === 'turn/end') {
      return { status: event.data.reason.kind === 'completed' && settled.trim() ? 'done' : 'incomplete', text: settled }
    }
  }
  return { status: 'streaming', text: settled + live }
}

/** 跟随翻译会话的首个回合，并发布可在原文与译文间切换的状态。 */
export class OverviewTranslations {
  /** 供概述区域订阅的翻译状态。 */
  readonly store: SnapshotStore<OverviewTranslationRuns> = createSnapshotStore<OverviewTranslationRuns>({})
  private readonly stops = new Map<string, () => void>()
  private disposed = false

  /**
   * 接管会话引用，直到首个回合结束、会话不可用或同一概述重新翻译。
   * @param key - 概述标识。
   * @param reference - 已接受翻译请求的会话引用，由本对象负责释放。
   * @param open - 打开该会话。
   */
  follow(key: string, reference: SessionReference, open: () => void): void {
    if (this.disposed) {
      reference.release()
      return
    }
    this.stops.get(key)?.()
    const { session, eventSource } = reference.binding
    let frame: number | undefined
    const read = (): void => {
      frame = undefined
      const reply = translationReply(eventSource.getSnapshot().entries)
      const { removed, openState } = session.getSnapshot()
      const lost = reply.status === 'streaming' && (removed || openState === 'error')
      this.publish(key, { ...reply, ...lost ? { status: 'incomplete' } : {}, shown: this.store.getSnapshot()[key]?.shown ?? true, open })
      if (lost || reply.status !== 'streaming') stop()
    }
    // 每帧最多发布一次，避免逐个增量重新解析 Markdown。
    const schedule = (): void => { frame ??= requestAnimationFrame(read) }
    const unsubscribe = [eventSource.subscribe(schedule), session.subscribe(schedule)]
    const stop = (): void => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      for (const off of unsubscribe) off()
      this.stops.delete(key)
      reference.release()
    }
    this.stops.set(key, stop)
    this.publish(key, { status: 'streaming', text: '', shown: true, open })
    read()
  }

  /**
   * 切换概述位置显示的版本。
   * @param key - 概述标识。
   * @param shown - 为 true 时显示译文。
   */
  show(key: string, shown: boolean): void {
    const run = this.store.getSnapshot()[key]
    if (run) this.publish(key, { ...run, shown })
  }

  /** 停止接收并释放所有会话引用，后台对话继续运行。 */
  dispose(): void {
    this.disposed = true
    for (const stop of [...this.stops.values()]) stop()
  }

  private publish(key: string, run: OverviewTranslationRun): void {
    this.store.set({ ...this.store.getSnapshot(), [key]: run })
  }
}
