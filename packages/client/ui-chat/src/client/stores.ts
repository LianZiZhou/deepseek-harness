/** Per-Session Chat view store. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { ChatStoreState, TurnProcessViewEntry } from './contract/store.ts'
import {
  currentBlocks, EMPTY_EDIT_DRAFT, INLINE_EDIT_OFF, restoreMessages, stageDelete, stageDeleteCall, stageMove,
  type EditBlock, type EditDraft, type EditSnapshot, type InlineEditState,
} from './contract/inline-edit.ts'
import type { TurnProcessSpec } from './contract/turn-process.ts'

type ChatActions = {
  setTurnProcessOpen: (
    draft: ChatStoreState,
    turn: number,
    answerStep: number,
    open: boolean,
  ) => void
  /** Turn edit mode on or off; either way staged changes and the snapshot reset. */
  setInlineEditEnabled: (draft: ChatStoreState, enabled: boolean) => void
  /** Publish a loaded snapshot, or a load failure, while edit mode is on. */
  setInlineEditSnapshot: (draft: ChatStoreState, snapshot: EditSnapshot | null, error: string | null) => void
  /** Open the editor in one Chat row for the given messages. */
  openInlineEditor: (draft: ChatStoreState, key: string, seqs: readonly number[]) => void
  /** Replace the open editor's blocks of one message. */
  changeInlineEditor: (draft: ChatStoreState, seq: number, blocks: readonly EditBlock[]) => void
  /** Stage the open editor's changed messages and close it. */
  stageInlineEditor: (draft: ChatStoreState) => void
  closeInlineEditor: (draft: ChatStoreState) => void
  /** Stage deleting a message and the tool results that answer its calls. */
  deleteInlineMessage: (draft: ChatStoreState, seq: number) => void
  /** Stage deleting one tool call and its result. */
  deleteInlineCall: (draft: ChatStoreState, callId: string) => void
  /** Move a message one step earlier (-1) or later (1) from its staged position. */
  moveInlineMessage: (draft: ChatStoreState, seq: number, delta: -1 | 1) => void
  /** Drop every staged change of the given messages. */
  restoreInlineMessages: (draft: ChatStoreState, seqs: readonly number[]) => void
  discardInlineEdits: (draft: ChatStoreState) => void
  setInlineEditConfirming: (draft: ChatStoreState, confirming: boolean) => void
  /** Mark a rewrite as started. */
  startInlineApply: (draft: ChatStoreState) => void
  /**
   * Settle a rewrite: success clears the draft and the snapshot its seqs addressed; failure keeps the draft.
   * @param error - the Host refusal, or null on success.
   */
  settleInlineApply: (draft: ChatStoreState, error: string | null) => void
}

/** Apply a staged-draft change once a snapshot exists. */
function stage(state: InlineEditState, change: (snapshot: EditSnapshot, draft: EditDraft) => EditDraft): InlineEditState {
  return state.snapshot === null ? state : { ...state, draft: change(state.snapshot, state.draft) }
}

/**
 * Resolve the manual disclosure choice for one Turn.
 * @param state - Chat store snapshot.
 * @param turn - owning Turn.
 * @returns the Turn's stored entry, when present.
 */
export function storedTurnProcessEntry(
  state: Readonly<ChatStoreState>,
  turn: number,
): Readonly<TurnProcessViewEntry> | undefined {
  return state.turnProcesses.find(entry => entry.turn === turn)
}

/**
 * Whether a foldable Turn's process is open: the reader's choice for the current answer generation
 * wins; otherwise the latest completed Turn stays open until the next input, and older Turns fold.
 * @param state - Chat store snapshot.
 * @param spec - the Turn's process specification.
 * @param defaultOpen - whether this Turn is exempt from automatic folding.
 * @returns the effective open state.
 */
export function turnProcessOpen(
  state: Readonly<ChatStoreState>,
  spec: Pick<TurnProcessSpec, 'turn' | 'answerStep'>,
  defaultOpen: boolean,
): boolean {
  const stored = storedTurnProcessEntry(state, spec.turn)
  if (stored === undefined || stored.answerStep !== (spec.answerStep ?? 0)) return defaultOpen
  return stored.collapsed !== true
}

/**
 * Create the Chat view store handle.
 * @returns a handle instantiated once per rendered Session scope.
 */
export function createChatStore(): EngineStoreHandle<ChatStoreState, ChatActions> {
  return defineStore({
    init: (): ChatStoreState => ({ turnProcesses: [], inlineEdit: INLINE_EDIT_OFF }),
    actions: {
      setInlineEditEnabled: (draft, enabled) => {
        draft.inlineEdit = enabled ? { ...INLINE_EDIT_OFF, enabled } : INLINE_EDIT_OFF
      },
      setInlineEditSnapshot: (draft, snapshot, error) => {
        const state = draft.inlineEdit
        if (!state.enabled) return
        draft.inlineEdit = { ...state, ...snapshot === null ? {} : { snapshot }, error }
      },
      openInlineEditor: (draft, key, seqs) => {
        const state = draft.inlineEdit
        const { snapshot } = state
        if (snapshot === null) return
        const messages = seqs.filter(seq => snapshot.bySeq[seq] !== undefined)
          .map(seq => ({ seq, blocks: currentBlocks(snapshot, state.draft, seq) }))
        draft.inlineEdit = { ...state, editing: { key, messages } }
      },
      changeInlineEditor: (draft, seq, blocks) => {
        const state = draft.inlineEdit
        if (state.editing === null) return
        const messages = state.editing.messages.map(message => message.seq === seq ? { seq, blocks } : message)
        draft.inlineEdit = { ...state, editing: { ...state.editing, messages } }
      },
      stageInlineEditor: (draft) => {
        const state = draft.inlineEdit
        const { editing } = state
        draft.inlineEdit = { ...stage(state, (snapshot, staged) => {
          let replaced = staged.replaced
          for (const message of editing?.messages ?? []) {
            // Comparing serialized blocks stages only messages whose content or block order changed.
            if (JSON.stringify(message.blocks) !== JSON.stringify(currentBlocks(snapshot, staged, message.seq))) {
              replaced = { ...replaced, [message.seq]: message.blocks }
            }
          }
          return { ...staged, replaced }
        }), editing: null }
      },
      closeInlineEditor: (draft) => {
        draft.inlineEdit = { ...draft.inlineEdit, editing: null }
      },
      deleteInlineMessage: (draft, seq) => {
        draft.inlineEdit = stage(draft.inlineEdit, (snapshot, staged) => stageDelete(snapshot, staged, seq))
      },
      deleteInlineCall: (draft, callId) => {
        draft.inlineEdit = stage(draft.inlineEdit, (snapshot, staged) => stageDeleteCall(snapshot, staged, callId))
      },
      moveInlineMessage: (draft, seq, delta) => {
        draft.inlineEdit = stage(draft.inlineEdit, (snapshot, staged) => stageMove(snapshot, staged, seq, delta))
      },
      restoreInlineMessages: (draft, seqs) => {
        draft.inlineEdit = { ...draft.inlineEdit, draft: restoreMessages(draft.inlineEdit.draft, seqs) }
      },
      discardInlineEdits: (draft) => {
        draft.inlineEdit = { ...draft.inlineEdit, draft: EMPTY_EDIT_DRAFT, editing: null, error: null }
      },
      setInlineEditConfirming: (draft, confirming) => {
        draft.inlineEdit = { ...draft.inlineEdit, confirming }
      },
      startInlineApply: (draft) => {
        draft.inlineEdit = { ...draft.inlineEdit, busy: true }
      },
      settleInlineApply: (draft, error) => {
        const state = draft.inlineEdit
        draft.inlineEdit = error === null
          // An applied rewrite renumbers later events, so the staged seqs no longer address the same messages.
          ? { ...state, busy: false, confirming: false, error: null, draft: EMPTY_EDIT_DRAFT, editing: null, snapshot: null }
          : { ...state, busy: false, confirming: false, error }
      },
      setTurnProcessOpen: (draft, turn, answerStep, open) => {
        const index = draft.turnProcesses.findIndex(entry => entry.turn === turn)
        const next = (open ? { turn, answerStep } : { turn, answerStep, collapsed: true }) satisfies TurnProcessViewEntry
        if (index < 0) draft.turnProcesses.push(next)
        else draft.turnProcesses[index] = next
      },
    },
  })
}
