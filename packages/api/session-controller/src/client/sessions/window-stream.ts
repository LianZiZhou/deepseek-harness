/** 仅由已打开的会话窗口拥有的一次空闲预读。 */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionPage } from '../../types.ts'
import { SessionEventStream, type ClientSessionPageRequest } from '../transport.ts'
import { remainingPage } from './buffered-pages.ts'

/** 空闲时机只影响是否命中缓存；没有绘制和空闲回调的环境不预读。 */
function whenIdle(signal: AbortSignal, run: () => void): void {
  let cancel: () => void
  const start = () => {
    signal.removeEventListener('abort', cancel)
    run()
  }
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(start)
    cancel = () => { cancelIdleCallback(id) }
  } else if (typeof requestAnimationFrame === 'function') {
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => { timer = setTimeout(start, 0) })
    cancel = () => {
      cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
    }
  } else return
  signal.addEventListener('abort', cancel, { once: true })
}

/** 复用前验证整页：事件已由流逐条校验，这里要求序列连续、紧邻窗口且没有漏掉更早的历史。 */
function fits(page: SessionPage, before: number): boolean {
  const first = before - page.records.length
  return first >= 0 && first < before && page.hasMore === (first > 0)
    && page.records.every((record, index) => record.type === 'event' && record.event.seq === first + index)
}

/** 预读不推进游标。只有正式翻页才会向日志流交付完整的上一页。 */
export class SessionWindowStream extends SessionEventStream {
  private prefetch: AbortController | undefined
  private pending: Promise<void> | undefined
  private cached: SessionPage | undefined

  /**
   * 在首屏打开后安排一页预读，手动操作始终优先。
   * @param request - 紧邻首屏的上一页请求。
   * @param observed - 空闲时是否仍有视图订阅事件窗口。
   */
  prefetchAtIdle(request: ClientSessionPageRequest & { beforeSeq: number }, observed: () => boolean): void {
    if (this.signal.aborted || request.beforeSeq === 0) return
    this.prefetch = new AbortController()
    const { signal } = this.prefetch
    whenIdle(signal, () => {
      if (signal.aborted || !observed()) return
      // 失败或序列不连续只造成未命中，不影响后续显式请求。
      this.pending = super.readPage(request, request.beforeSeq - 1, signal).then((page) => {
        if (!signal.aborted && fits(page, request.beforeSeq)) this.cached = page
      }, () => undefined)
    })
  }

  /** 流或窗口更换后，即使新窗口的起点相同，也不能复用旧页。 */
  discardPrefetch(): void {
    this.prefetch?.abort()
    this.cached = undefined
  }

  /** @inheritdoc */
  override async dispose(): Promise<void> {
    this.discardPrefetch()
    await Promise.all([super.dispose(), this.pending])
  }

  /** @inheritdoc */
  protected override async readPage(
    request: ClientSessionPageRequest,
    through: number,
    signal: AbortSignal,
  ): Promise<SessionPage> {
    const page = this.cached
    const tail = page?.records.at(-1)
    if (page === undefined || tail === undefined || request.beforeSeq !== tail.event.seq + 1) {
      this.discardPrefetch()
      return super.readPage(request, through, signal)
    }
    if (!page.hasMore) {
      this.cached = undefined
      return page
    }
    const next = remainingPage(page.records, request)
    if (next === undefined) {
      this.discardPrefetch()
      return super.readPage(request, through, signal)
    }
    const prefix = await super.readPage(next, through, signal)
    if (this.cached !== page || !fits(prefix, next.beforeSeq)) {
      throw new RemoteError('gateway/internal', 'session history prefix no longer joins the prefetched page', {})
    }
    this.cached = undefined
    return { records: [...prefix.records, ...page.records], hasMore: prefix.hasMore }
  }
}
