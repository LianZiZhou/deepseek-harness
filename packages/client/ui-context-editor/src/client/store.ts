/**
 * Per-Session context editor store shared by the Context view, the Chat row
 * frames, and the Chat edit bar: one snapshot, one staged draft, one
 * selection, and the open editors, so a change staged in one view shows in
 * the other.
 */

import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import {
  currentBlocks, EMPTY_DRAFT, removeInsert, restoreMessages, stageBlocks, stageDelete, stageDeleteCall, stageInsert,
  stageMoveTo, stageShift,
  type EditBlock, type EditDraft, type EditSnapshot, type InsertDraft,
} from './model.ts'

/** The open block editor: the row that opened it and the draft blocks of each message it edits. */
export interface OpenEditor {
  /** Key of the row that shows the editor: a Chat flow key or `context:<seq>`. */
  readonly key: string
  /** Edited messages in display order. */
  readonly messages: readonly { readonly seq: number; readonly blocks: readonly EditBlock[] }[]
}

/** The open insert form: the row that opened it, the message it follows, and its fields. */
export interface OpenInsert {
  readonly key: string
  readonly afterSeq: number
  readonly message: InsertDraft
}

/** An apply confirmation: apply in place, or apply and restart the agent loop after a message. */
export type EditorConfirm =
  | { readonly kind: 'apply' }
  | { readonly kind: 'restart'; readonly seq: number }

/** Per-Session context editor state. */
export interface ContextEditorState {
  /** Edit mode is on. Leaving it drops the draft. */
  readonly enabled: boolean
  /** Snapshot staged changes address; null until the first load. */
  readonly snapshot: EditSnapshot | null
  /** Last load or Host refusal message. */
  readonly error: string | null
  readonly draft: EditDraft
  /** Selected message seqs, in selection order. */
  readonly selected: readonly number[]
  readonly editor: OpenEditor | null
  readonly inserting: OpenInsert | null
  readonly confirm: EditorConfirm | null
  /** A rewrite is in flight. */
  readonly busy: boolean
}

/** Context editor state with edit mode off and nothing loaded. */
export const CONTEXT_EDITOR_IDLE: ContextEditorState = {
  enabled: false, snapshot: null, error: null, draft: EMPTY_DRAFT, selected: [], editor: null, inserting: null,
  confirm: null, busy: false,
}

/**
 * Whether the state addresses its snapshot's seqs, so a reload would
 * misplace staged changes or open editors.
 * @param state - context editor state.
 * @returns true while a draft, selection, editor, insert form, or rewrite exists.
 */
export function editorFrozen(state: ContextEditorState): boolean {
  const { draft } = state
  return state.busy || state.editor !== null || state.inserting !== null || state.selected.length > 0
    || Object.keys(draft.replaced).length > 0 || draft.deleted.length > 0 || draft.moved.length > 0 || draft.inserted.length > 0
}

type Draft = { -readonly [K in keyof ContextEditorState]: ContextEditorState[K] }

/** Apply a staged-draft change once a snapshot exists. */
function stage(state: Draft, change: (snapshot: EditSnapshot, draft: EditDraft) => EditDraft): void {
  if (state.snapshot !== null) state.draft = change(state.snapshot, state.draft)
}

type ContextEditorActions = {
  /** Turn edit mode on or off; turning it off drops the draft, selection, and editors. */
  setEnabled: (state: Draft, enabled: boolean) => void
  /** Publish a loaded snapshot, or a load failure. A snapshot replaces the selection it may no longer hold. */
  setSnapshot: (state: Draft, snapshot: EditSnapshot | null, error: string | null) => void
  /** Stage deleting messages, optionally with the tool results that answer their calls. */
  deleteMessages: (state: Draft, seqs: readonly number[], withResults: boolean) => void
  /** Stage deleting one tool call, optionally with its result. */
  deleteCall: (state: Draft, callId: string, withResult: boolean) => void
  /** Stage moving messages next to another message. */
  moveTo: (state: Draft, seqs: readonly number[], targetSeq: number, placement: 'before' | 'after') => void
  /** Stage moving messages one place earlier (-1) or later (1). */
  shift: (state: Draft, seqs: readonly number[], delta: -1 | 1) => void
  /** Drop every staged change of the given messages. */
  restore: (state: Draft, seqs: readonly number[]) => void
  /** Drop the whole draft, the selection, and the editors. */
  discard: (state: Draft) => void
  /** Add or remove one message from the selection. */
  toggleSelected: (state: Draft, seq: number) => void
  /** Replace the selection. */
  select: (state: Draft, seqs: readonly number[]) => void
  /** Open the block editor in one row for the given messages. */
  openEditor: (state: Draft, key: string, seqs: readonly number[]) => void
  /** Replace the open editor's blocks of one message. */
  changeEditor: (state: Draft, seq: number, blocks: readonly EditBlock[]) => void
  /** Stage the open editor's changed messages and close it. */
  stageEditor: (state: Draft) => void
  closeEditor: (state: Draft) => void
  /** Open the insert form in one row after a message. */
  startInsert: (state: Draft, key: string, afterSeq: number, message: InsertDraft) => void
  changeInsert: (state: Draft, message: InsertDraft) => void
  /** Stage the open insert and close the form. */
  stageInsert: (state: Draft) => void
  cancelInsert: (state: Draft) => void
  /** Drop one staged insert. */
  removeInsert: (state: Draft, key: number) => void
  setConfirm: (state: Draft, confirm: EditorConfirm | null) => void
  /** Mark a rewrite as started. */
  startApply: (state: Draft) => void
  /**
   * Settle a rewrite: success clears the draft and the snapshot its seqs
   * addressed and leaves Chat edit mode on; failure keeps the draft.
   * @param error - the Host refusal, or null on success.
   */
  settleApply: (state: Draft, error: string | null) => void
}

/**
 * Create the per-Session context editor store. One handle serves every
 * registration of the plugin, so the views share one mount per Session.
 * @returns the store handle.
 */
export function createContextEditorStore(): EngineStoreHandle<ContextEditorState, ContextEditorActions> {
  return defineStore({
    init: (): ContextEditorState => CONTEXT_EDITOR_IDLE,
    actions: {
      setEnabled: (state, enabled) => {
        state.enabled = enabled
        if (enabled) return
        state.draft = EMPTY_DRAFT
        state.selected = []
        state.editor = null
        state.inserting = null
        state.confirm = null
        state.error = null
      },
      setSnapshot: (state, snapshot, error) => {
        state.error = error
        if (snapshot === null) return
        state.snapshot = snapshot
        state.selected = state.selected.filter(seq => snapshot.bySeq[seq] !== undefined)
      },
      deleteMessages: (state, seqs, withResults) => {
        stage(state, (snapshot, draft) => stageDelete(snapshot, draft, seqs, withResults))
        state.selected = []
      },
      deleteCall: (state, callId, withResult) => {
        stage(state, (snapshot, draft) => stageDeleteCall(snapshot, draft, callId, withResult))
      },
      moveTo: (state, seqs, targetSeq, placement) => {
        stage(state, (snapshot, draft) => stageMoveTo(snapshot, draft, seqs, targetSeq, placement))
      },
      shift: (state, seqs, delta) => {
        stage(state, (snapshot, draft) => stageShift(snapshot, draft, seqs, delta))
      },
      restore: (state, seqs) => {
        state.draft = restoreMessages(state.draft, seqs)
      },
      discard: (state) => {
        state.draft = EMPTY_DRAFT
        state.selected = []
        state.editor = null
        state.inserting = null
        state.error = null
      },
      toggleSelected: (state, seq) => {
        state.selected = state.selected.includes(seq)
          ? state.selected.filter(candidate => candidate !== seq)
          : [...state.selected, seq]
      },
      select: (state, seqs) => {
        state.selected = [...seqs]
      },
      openEditor: (state, key, seqs) => {
        const { snapshot, draft } = state
        if (snapshot === null) return
        const messages = seqs.filter(seq => snapshot.bySeq[seq] !== undefined)
          .map(seq => ({ seq, blocks: currentBlocks(snapshot, draft, seq) }))
        state.editor = { key, messages }
        state.inserting = null
      },
      changeEditor: (state, seq, blocks) => {
        const { editor } = state
        if (editor === null) return
        state.editor = { ...editor, messages: editor.messages.map(message => message.seq === seq ? { seq, blocks } : message) }
      },
      stageEditor: (state) => {
        /* v8 ignore next -- Stage renders only inside an open editor. */
        const messages = state.editor?.messages ?? []
        stage(state, (snapshot, draft) => messages.reduce(
          (next, message) => stageBlocks(snapshot, next, message.seq, message.blocks),
          draft,
        ))
        state.editor = null
      },
      closeEditor: (state) => {
        state.editor = null
      },
      startInsert: (state, key, afterSeq, message) => {
        state.inserting = { key, afterSeq, message }
        state.editor = null
      },
      changeInsert: (state, message) => {
        if (state.inserting !== null) state.inserting = { ...state.inserting, message }
      },
      stageInsert: (state) => {
        const { inserting } = state
        if (inserting === null) return
        state.draft = stageInsert(state.draft, inserting.afterSeq, inserting.message)
        state.inserting = null
      },
      cancelInsert: (state) => {
        state.inserting = null
      },
      removeInsert: (state, key) => {
        state.draft = removeInsert(state.draft, key)
      },
      setConfirm: (state, confirm) => {
        state.confirm = confirm
      },
      startApply: (state) => {
        state.busy = true
      },
      settleApply: (state, error) => {
        state.busy = false
        state.confirm = null
        state.error = error
        if (error !== null) return
        // An applied rewrite renumbers later events, so the staged seqs no longer address the same messages.
        state.draft = EMPTY_DRAFT
        state.selected = []
        state.editor = null
        state.inserting = null
        state.snapshot = null
      },
    },
  })
}

/** The store handle type every registration of the plugin shares. */
export type ContextEditorStore = ReturnType<typeof createContextEditorStore>
