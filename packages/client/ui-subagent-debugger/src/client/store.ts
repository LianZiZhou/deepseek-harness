/**
 * Browser state of the subagent message debugger: every held message in
 * arrival order, the window's visibility and selection, and the pending
 * answers that resolve the Host's forwarded waterfall.
 */

import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentDebuggerDecision, SubagentDebuggerInterceptRequest } from '@deepseek-ai/dsh-subagent-message-debugger/types'

/** Outcome of one held message. */
export type DebuggerEntryStatus =
  /** Waiting for the user. */
  | 'pending'
  /** Delivered unchanged. */
  | 'sent'
  /** Delivered with edited text. */
  | 'edited'
  /** Stopped by the user. */
  | 'interrupted'
  /** The sender stopped waiting or the tree closed before the user answered. */
  | 'cancelled'
  /** Shown read-only; the Host delivered it without holding it. */
  | 'observed'

/** One held message and its outcome. */
export interface DebuggerEntry extends Omit<SubagentDebuggerInterceptRequest, 'agent' | 'signal'> {
  /** Root Session of the subagent tree, when the browser knows it. */
  readonly rootSessionId?: SessionId
  status: DebuggerEntryStatus
  /** Text that was delivered after an edit. */
  sentText?: string
}

/** Debugger window state. */
export interface DebuggerState {
  /** Held messages, oldest first. */
  entries: DebuggerEntry[]
  open: boolean
  /** Selected entry id. */
  selected?: string
}

/** Most answered and read-only entries kept for review; pending entries are never dropped. */
export const MAX_ANSWERED_ENTRIES = 200

/** Debugger store with the actions the window and the waterfall listener call. */
export interface DebuggerStore {
  readonly state: ObservableSnapshot<DebuggerState>
  /**
   * Show one held message and wait for the user's answer. A new message opens the window and selects itself
   * when no other pending message is selected. A read-only message is listed without opening the window or
   * changing the selection, and answers at once.
   * @param request - the held or read-only message.
   * @param rootSessionId - root Session of the tree, when known.
   * @returns the user's decision, or a pass-through `send` once the hold's signal aborts or for a read-only message.
   */
  readonly hold: (request: Omit<SubagentDebuggerInterceptRequest, 'agent'>, rootSessionId: SessionId | undefined) => Promise<SubagentDebuggerDecision>
  /**
   * Answer one pending message.
   * @param id - entry id.
   * @param decision - send unchanged, send edited text, or interrupt.
   */
  readonly answer: (id: string, decision: SubagentDebuggerDecision) => void
  /**
   * Show or hide the window.
   * @param open - requested visibility.
   */
  readonly setOpen: (open: boolean) => void
  /**
   * Select one entry.
   * @param id - entry id.
   */
  readonly select: (id: string) => void
  /** Drop every answered entry. */
  readonly clearAnswered: () => void
}

/**
 * Classify a browser decision for the entry list.
 * @param decision - the decision the browser sent.
 * @returns the entry status the decision produces.
 */
function statusOf(decision: SubagentDebuggerDecision): DebuggerEntryStatus {
  if (decision.action === 'interrupt') return 'interrupted'
  return decision.text === undefined ? 'sent' : 'edited'
}

/**
 * Create the debugger store.
 * @returns the store and its actions.
 */
export function createDebuggerStore(): DebuggerStore {
  const state = createSnapshotStore<DebuggerState>({ entries: [], open: false })
  const waiters = new Map<string, (decision: SubagentDebuggerDecision) => void>()

  const trim = (draft: DebuggerState): void => {
    const answered = draft.entries.filter(item => item.status !== 'pending')
    if (answered.length <= MAX_ANSWERED_ENTRIES) return
    const drop = new Set(answered.slice(0, answered.length - MAX_ANSWERED_ENTRIES).map(item => item.id))
    draft.entries = draft.entries.filter(item => !drop.has(item.id))
    if (draft.selected !== undefined && drop.has(draft.selected)) delete draft.selected
  }

  const settle = (id: string, status: DebuggerEntryStatus, decision: SubagentDebuggerDecision): void => {
    const resolve = waiters.get(id)
    if (resolve === undefined) return
    waiters.delete(id)
    state.update((draft) => {
      const entry = draft.entries.find(item => item.id === id)
      if (entry === undefined) return
      entry.status = status
      if (decision.action === 'send' && decision.text !== undefined) entry.sentText = decision.text
      trim(draft)
      if (draft.selected === id) {
        const next = draft.entries.find(item => item.status === 'pending')
        if (next !== undefined) draft.selected = next.id
      }
    })
    resolve(decision)
  }

  return {
    state,
    hold: (request, rootSessionId) => {
      const { signal, ...fields } = request
      const root = rootSessionId === undefined ? {} : { rootSessionId }
      if (fields.readOnly) {
        state.update((draft) => {
          draft.entries.push({ ...fields, ...root, status: 'observed' })
          trim(draft)
        })
        return Promise.resolve({ action: 'send' })
      }
      const settled = Promise.withResolvers<SubagentDebuggerDecision>()
      waiters.set(fields.id, settled.resolve)
      state.update((draft) => {
        draft.entries.push({ ...fields, ...root, status: 'pending' })
        const selected = draft.entries.find(item => item.id === draft.selected)
        if (selected === undefined || selected.status !== 'pending') draft.selected = fields.id
        draft.open = true
      })
      if (signal !== undefined) {
        const cancel = (): void => { settle(fields.id, 'cancelled', { action: 'send' }) }
        if (signal.aborted) cancel()
        else signal.addEventListener('abort', cancel, { once: true })
      }
      return settled.promise
    },
    answer: (id, decision) => {
      settle(id, statusOf(decision), decision)
    },
    setOpen: (open) => { state.update((draft) => { draft.open = open }) },
    select: (id) => { state.update((draft) => { draft.selected = id }) },
    clearAnswered: () => {
      state.update((draft) => {
        draft.entries = draft.entries.filter(item => item.status === 'pending')
        if (!draft.entries.some(item => item.id === draft.selected)) delete draft.selected
      })
    },
  }
}
