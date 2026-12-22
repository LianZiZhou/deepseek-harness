/** Turn jumps and history-prepend anchoring, independent of DOM measurement. */
import { useEffect, useLayoutEffect, useState } from 'react'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { TurnRailItem } from './turn-rail-items.ts'
import type { ChatReading, ReadingSample } from './use-chat-reading.ts'
import type { ChatViewport } from './use-chat-viewport.ts'

/** History availability and loading operations for the committed Chat window. */
export interface ChatNavigationInput extends Pick<ChatViewSlotProps, 'loadOlder' | 'loadThrough' | 'consumeOlder'> {
  readonly firstSeq: ChatNode['anchorSeq'] | null
  readonly hasMore: boolean
  readonly loadingOlder: boolean
  readonly historyLoadStatus: SessionSnapshot['historyLoadStatus']
  readonly historyShort: boolean
  readonly isOpen: boolean
}

interface TurnJump {
  readonly turn: number
  readonly seq: SessionSeq
  phase: 'loading' | 'settled'
  landing: 'pending' | 'landed' | 'interrupted'
  repageHead: ChatNavigationInput['firstSeq']
}

type HistoryIntent = 'none' | 'auto' | 'manual'

/** Quiet time after a key press before the automatic fill continues, so a long Session never delays typing. */
const FILL_TYPING_PAUSE_MS = 300

/**
 * Run a callback in the browser's next idle period, or after the next paint where idle time is not reported.
 * @param run - callback, never called synchronously.
 * @returns cancellation of a pending call.
 */
function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const idle = requestIdleCallback(run)
    return () => { cancelIdleCallback(idle) }
  }
  let timer: number | undefined
  const frame = requestAnimationFrame(() => { timer = window.setTimeout(run, 0) })
  return () => {
    cancelAnimationFrame(frame)
    window.clearTimeout(timer)
  }
}

/** Owns one replaceable turn jump and the anchor retained while history loads. */
export class ChatNavigation {
  private jump: TurnJump | null = null
  private settleFrame: number | null = null
  private historyFrame: number | null = null
  private historyIntent: HistoryIntent = 'none'
  private historyRequested = false
  /** The page being prepared completes the opening window; the fill that asked for it also consumes it. */
  private fillPage = false
  private fillStopped = false
  private cancelFill: (() => void) | null = null
  private typedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly viewport: ChatViewport,
    private readonly reading: ChatReading,
    private input: ChatNavigationInput,
    private readonly onBusyTurn: (turn: number | null) => void,
    private readonly onHistoryIntent: (intent: HistoryIntent) => void = () => {},
    private readonly onFilling: (filling: boolean) => void = () => {},
  ) {}

  /**
   * Adopt committed history availability without starting a request.
   * @param input - history state from the latest committed render.
   */
  setInput(input: ChatNavigationInput): void {
    this.input = input
    this.historyRequested = false
    if (input.historyLoadStatus === 'idle' || input.historyLoadStatus === 'error') this.fillPage = false
    if (!input.isOpen || input.historyLoadStatus === 'error' || !input.hasMore) this.setHistoryIntent('none')
  }

  /** Cancel navigation when opening a Chat view. */
  reset(): void {
    this.cancel()
  }

  /** Cancel local callbacks; late history completions cannot revive a task. */
  dispose(): void {
    this.clearTask()
    if (this.historyFrame !== null) cancelAnimationFrame(this.historyFrame)
    this.historyFrame = null
    this.cancelFill?.()
    this.cancelFill = null
  }

  /** Release the jump, paging anchor, and busy indicator without cancelling shared history I/O. */
  cancel(): void {
    this.setHistoryIntent('none')
    this.clearTask()
    this.onBusyTurn(null)
  }

  /** Release a jump after reader input without cancelling an accepted history click. */
  readerInteracted(): void {
    this.clearTask()
    this.onBusyTurn(null)
  }

  private clearTask(): void {
    this.cancelFrame()
    this.jump = null
    this.viewport.stopPreserving()
    this.viewport.cancelHistoryPrepend()
  }

  /**
   * Replace the current jump with an explicit turn selection.
   * @param item - loaded anchor or unloaded turn to fetch before landing.
   */
  readonly navigateToTurn = (item: TurnRailItem): void => {
    if (item.anchor.kind === 'loaded') {
      this.cancel()
      const landing = this.viewport.scrollToTurn(item.turn)
      if (landing === null) return
      this.reading.acceptNavigation(landing)
      if (this.input.loadingOlder) this.viewport.beginPreserving(landing.position)
      return
    }
    this.cancel()
    this.viewport.beginPreserving()
    this.reading.pauseFollowing()
    const jump: TurnJump = {
      turn: item.turn,
      seq: item.anchor.seq,
      phase: 'loading',
      landing: 'pending',
      repageHead: null,
    }
    this.jump = jump
    this.onBusyTurn(jump.turn)
    this.request(jump)
  }

  /** Request and consume one page, retaining the click until success, exhaustion, or failure. */
  readonly loadEarlier = (): void => {
    this.cancel()
    this.setHistoryIntent('manual')
    this.reading.pauseFollowing()
    if (this.input.historyLoadStatus === 'error') {
      this.historyRequested = true
      this.input.loadOlder()
    } else this.requestHistoryCheck()
  }

  private setHistoryIntent(intent: HistoryIntent): void {
    if (intent === this.historyIntent) return
    this.historyIntent = intent
    this.onHistoryIntent(intent)
  }

  /** Coalesce event-driven checks; waiting never schedules its own next frame. */
  requestHistoryCheck(): void {
    if (!this.input.isOpen) return
    const fill = this.historyIntent === 'none' && (this.fillPage || this.fillNeeded())
    this.onFilling(fill)
    if (fill) { this.scheduleFill(); return }
    if (this.input.historyLoadStatus === 'error') return
    if (this.historyIntent === 'none' && (this.input.historyLoadStatus !== 'idle'
      || !this.input.hasMore || this.reading.followingTail)) return
    if (this.historyFrame !== null || typeof requestAnimationFrame !== 'function') return
    this.historyFrame = requestAnimationFrame(() => {
      this.historyFrame = null
      this.checkHistory()
    })
  }

  /** Whether the window holds less than one ordinary page, or the transcript leaves room in its viewport. */
  private fillNeeded(): boolean {
    const { hasMore, historyLoadStatus, historyShort } = this.input
    return hasMore && historyLoadStatus !== 'error' && this.jump === null && !this.fillStopped
      && (historyShort || this.viewport.underfilled())
  }

  private scheduleFill(): void {
    if (typeof requestAnimationFrame !== 'function') return
    if (this.cancelFill !== null) return
    const typingPause = this.typedAt + FILL_TYPING_PAUSE_MS - performance.now()
    if (typingPause > 0) {
      const timer = window.setTimeout(() => { this.cancelFill = null; this.scheduleFill() }, typingPause)
      this.cancelFill = () => { window.clearTimeout(timer) }
      return
    }
    this.cancelFill = whenIdle(() => { this.cancelFill = null; this.fillHistory() })
  }

  /** Put the next step of the fill behind a key press in this window. */
  readonly readerTyped = (): void => {
    this.typedAt = performance.now()
    if (this.cancelFill === null) return
    this.cancelFill()
    this.cancelFill = null
    this.scheduleFill()
  }

  /** Take one step of the automatic fill: ask for one page, or consume the page that arrived. */
  private fillHistory(): void {
    const { isOpen, historyLoadStatus, loadOlder } = this.input
    if (!isOpen || this.jump !== null || this.historyRequested || this.historyIntent !== 'none') return
    if (historyLoadStatus === 'idle') {
      if (!this.fillNeeded()) { this.onFilling(false); return }
      this.fillPage = true
      this.historyRequested = true
      loadOlder({ fill: true })
      return
    }
    if (historyLoadStatus !== 'pendingConsumption') return
    const mode = this.viewport.historyConsumption()
    // Releasing the input reports a check of its own; the end of an animation does not.
    if (mode === 'touch' || mode === 'pointer') return
    if (mode === 'motion') { this.scheduleFill(); return }
    if (this.reading.followingTail) { this.consumeHistory('native'); return }
    if (mode === 'inner-scroll' || mode === 'unavailable') {
      // A check follows the end of the scroll. Where the browser does not report it, the button takes over.
      if (!('onscrollend' in window)) {
        this.fillStopped = true
        this.fillPage = false
        this.onFilling(false)
      }
      return
    }
    if (!this.consumeAnchored(mode)) this.consumeHistory('native')
  }

  private checkHistory(): void {
    const input = this.input
    if (!input.isOpen || this.jump !== null || this.historyRequested || input.loadingOlder) return
    if (input.historyLoadStatus === 'error') return
    if (input.historyLoadStatus === 'pendingConsumption') {
      if (this.historyIntent === 'none') return
      if (this.reading.followingTail && this.historyIntent === 'auto') {
        this.setHistoryIntent('none')
        return
      }
      if (this.historyIntent === 'manual') {
        this.viewport.beginManualPaging()
        this.reading.pauseFollowing()
        this.consumeHistory('preserve')
        return
      }
      const mode = this.viewport.historyConsumption()
      switch (mode) {
        case 'touch':
        case 'inner-scroll':
          return
        case 'motion':
        case 'pointer':
        case 'unavailable':
          this.setHistoryIntent('none')
          return
        case 'prepend':
        case 'preserve':
        case 'native':
          if (!this.consumeAnchored(mode)) this.setHistoryIntent('none')
          return
      }
    }
    if (!input.hasMore || this.historyIntent !== 'manual' && (this.reading.followingTail
      || !this.viewport.confirmHistoryStart())) return
    if (this.historyIntent === 'none') this.setHistoryIntent('auto')
    this.historyRequested = true
    input.loadOlder()
  }

  /** Consume the waiting page behind the anchor the mode needs. @returns false when no row can hold the position. */
  private consumeAnchored(mode: 'native' | 'preserve' | 'prepend'): boolean {
    if (mode === 'prepend' && !this.viewport.beginHistoryPrepend() && this.input.firstSeq !== null) return false
    if (mode === 'preserve') {
      this.viewport.beginPreserving()
      if (!this.viewport.preserving) this.viewport.beginPaging()
      if (!this.viewport.preserving && this.input.firstSeq !== null) return false
      this.reading.pauseFollowing()
    }
    this.consumeHistory(mode)
    return true
  }

  private consumeHistory(mode: 'native' | 'preserve' | 'prepend'): void {
    this.historyRequested = true
    if (this.input.consumeOlder()) this.setHistoryIntent('none')
    else {
      this.historyRequested = false
      if (mode === 'preserve') this.viewport.stopPreserving()
      if (mode === 'prepend') this.viewport.cancelHistoryPrepend()
    }
  }

  /**
   * Preserve reader ownership across pending history work.
   * @param sample - settled reader movement that can update or interrupt an anchor.
   */
  readerSampled(sample: ReadingSample): void {
    if (sample.movedByReader && this.jump?.landing === 'landed') this.jump.landing = 'interrupted'
    if (sample.followingTail || sample.movedByReader) this.viewport.stopPreserving()
  }

  /**
   * Preserve one paging anchor after a commit or a later size change, regardless of head identity.
   * @returns whether the retained anchor handled the layout change.
   */
  contentCommitted(): boolean {
    if (!this.viewport.preserving || this.reading.pending) return false
    if (this.landJump(false)) return true
    const landing = this.viewport.preserve()
    if (landing === null) return false
    this.reading.preservePosition(landing)
    return true
  }

  /** Land, retry, or complete the current jump against the committed window. */
  reconcile(): void {
    const jump = this.jump
    if (jump === null || this.reading.pending) return
    if (jump.phase === 'loading') {
      if (jump.landing === 'pending') this.landJump(false)
      return
    }
    if (this.input.loadingOlder) return
    if (this.landJump(true)) return
    const uncovered = this.input.firstSeq === null || this.input.firstSeq > jump.seq
    if (uncovered && this.input.hasMore && jump.repageHead !== this.input.firstSeq) {
      jump.repageHead = this.input.firstSeq
      this.viewport.beginPreserving()
      this.request(jump)
      return
    }
    const fallback = this.viewport.scrollToTurnAtOrAfter(jump.turn)
    this.cancel()
    if (fallback !== null) this.reading.acceptNavigation(fallback)
  }

  private landJump(settle: boolean): boolean {
    const jump = this.jump
    if (jump === null) return false
    if (jump.landing === 'interrupted') {
      if (settle) { this.cancel(); return true }
      return false
    }
    const landing = this.viewport.scrollToTurn(jump.turn)
    if (landing === null) return false
    this.reading.acceptNavigation(landing)
    if (settle) this.cancel()
    else {
      this.viewport.beginPreserving(landing.position)
      jump.landing = 'landed'
    }
    return true
  }

  private request(jump: TurnJump): void {
    jump.phase = 'loading'
    const settled = (): void => {
      if (this.jump !== jump) return
      jump.phase = 'settled'
      this.cancelFrame()
      if (typeof requestAnimationFrame !== 'function') this.reconcile()
      else this.settleFrame = requestAnimationFrame(() => {
        this.settleFrame = null
        if (this.jump === jump) this.reconcile()
      })
    }
    void this.input.loadThrough(jump.seq).then(settled, settled)
  }

  private cancelFrame(): void {
    if (this.settleFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.settleFrame)
    this.settleFrame = null
  }
}

/**
 * Retain one navigation owner for the component's lifetime.
 * @param viewport - turn-aware DOM operations.
 * @param reading - reading and follow policy receiving navigation landings.
 * @param input - committed history state and load operations.
 * @returns the navigation owner, its visible busy turn, and the state of history paging and of the automatic fill.
 */
export function useChatNavigation(
  viewport: ChatViewport, reading: ChatReading, input: ChatNavigationInput,
): {
  navigation: ChatNavigation
  busyTurn: number | null
  historyPending: boolean
  historyProcessing: boolean
  historyFilling: boolean
} {
  const [busyTurn, setBusyTurn] = useState<number | null>(null)
  const [historyIntent, setHistoryIntent] = useState<HistoryIntent>('none')
  // An opening window counts as filling until the first commit measures it.
  const [historyFilling, setHistoryFilling] = useState(true)
  const [navigation] = useState(() => new ChatNavigation(
    viewport, reading, input, setBusyTurn, setHistoryIntent, setHistoryFilling,
  ))
  useLayoutEffect(() => { navigation.setInput(input) }, [navigation, input])
  useEffect(() => {
    if (!historyFilling) return
    window.addEventListener('keydown', navigation.readerTyped, { capture: true })
    return () => { window.removeEventListener('keydown', navigation.readerTyped, { capture: true }) }
  }, [navigation, historyFilling])
  useLayoutEffect(() => () => { navigation.dispose() }, [navigation])
  return {
    navigation, busyTurn, historyFilling,
    historyPending: historyIntent === 'manual', historyProcessing: historyIntent !== 'none',
  }
}
