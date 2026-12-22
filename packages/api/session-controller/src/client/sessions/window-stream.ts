/** 仅由已打开的会话窗口拥有的空闲预读，每次最多一页。 */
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

/** 两个请求是否要求主机在同一处切出同一页。 */
function samePage(left: ClientSessionPageRequest, right: ClientSessionPageRequest): boolean {
  return left.beforeSeq === right.beforeSeq && left.maxMessages === right.maxMessages
    && left.turnWindow?.minMessages === right.turnWindow?.minMessages
    && left.turnWindow?.minTurns === right.turnWindow?.minTurns
    && left.turnWindow?.maxEvents === right.turnWindow?.maxEvents
    && left.turnWindow?.maxBytes === right.turnWindow?.maxBytes
}

/** 预读不推进游标。只有正式翻页才会向日志流交付完整的上一页。 */
export class SessionWindowStream extends SessionEventStream {
  private prefetch: AbortController | undefined
  private pending: Promise<void> | undefined
  /** 已经发出的预读请求；仍在等待空闲时为空。 */
  private requested: ClientSessionPageRequest | undefined
  private cached: SessionPage | undefined

  /**
   * 在首屏打开或自动补齐一页后安排一页预读，手动操作始终优先。
   * @param request - 紧邻当前窗口的上一页请求。
   * @param observed - 空闲时是否仍有视图订阅事件窗口。
   */
  prefetchAtIdle(request: ClientSessionPageRequest & { beforeSeq: number }, observed: () => boolean): void {
    this.discardPrefetch()
    // 内存中的上一页无需预读，而且读取会把它移出缓冲。
    if (this.signal.aborted || request.beforeSeq === 0 || this.hasBufferedPage) return
    this.prefetch = new AbortController()
    const { signal } = this.prefetch
    whenIdle(signal, () => {
      if (signal.aborted || !observed()) return
      this.requested = request
      // 失败或序列不连续只造成未命中，不影响后续显式请求。
      this.pending = super.readPage(request, request.beforeSeq - 1, signal).then((page) => {
        if (!signal.aborted && fits(page, request.beforeSeq)) this.cached = page
      }, () => undefined)
    })
  }

  /** 流或窗口更换后，即使新窗口的起点相同，也不能复用旧页。 */
  discardPrefetch(): void {
    this.prefetch?.abort()
    this.requested = undefined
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
    // 自动补齐请求的正是这一页，等待已发出的预读即可；手动翻页的预算不同，不在此等待。
    const prefetched = this.requested !== undefined && samePage(this.requested, request)
    if (prefetched) {
      await this.pending
      signal.throwIfAborted()
    }
    const page = this.cached
    const tail = page?.records.at(-1)
    if (page === undefined || tail === undefined || request.beforeSeq !== tail.event.seq + 1) {
      this.discardPrefetch()
      return super.readPage(request, through, signal)
    }
    if (prefetched || !page.hasMore) {
      this.discardPrefetch()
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
