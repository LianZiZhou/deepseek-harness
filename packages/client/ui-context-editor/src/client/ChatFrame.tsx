/**
 * Edit-mode chrome around one Chat row: selection, staged-change tags, edit,
 * move, insert, and delete actions for the model-history message the row
 * presents, the block editor in place of the row while it is open, and the
 * inserts staged after it.
 */

import { useCallback, type ReactNode } from 'react'
import { Checkbox, IconEditOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  HocShare, InjectFace, PropsLocale, PropsRuntime, PropsStore, SlotMap,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { chatEditTarget, targetMessages, targetTail, type ChatEditTarget } from './chat-target.ts'
import {
  answerableCalls, blankInsert, callResults, canMoveTo, currentBlocks, isMovable, shiftTarget,
  type EditBlock, type EditDraft, type EditMessage, type EditSnapshot, type InsertKind,
} from './model.ts'
import type { ContextEditorSettings } from '../settings.ts'
import {
  BlockEditor, blockLabel, DeleteAction, IconAction, InsertForm, InsertMenu, MoveActions, StagedInserts, type EditorTranslate,
} from './EditorParts.tsx'
import type { ContextEditorStore } from './store.ts'
import css from './Editor.module.css'

/** Values the Chat frame registration injects. */
export interface ChatFrameInjected {
  hooks: {
    /** Accepted context editor preferences. */
    settings: ObservableSnapshot<ContextEditorSettings>
  }
}

/** Props of the Chat row frame layer. */
export type ChatFrameProps = PropsRuntime<'conversation.chat.node.frame'>
  & HocShare<SlotMap['conversation.chat.node.frame']>
  & PropsStore<ContextEditorStore>
  & InjectFace<ChatFrameInjected>
  & PropsLocale<'contextEditor'>

/**
 * Wrap one Chat row with edit-mode chrome. Outside edit mode, and for rows
 * that present no editable message, the row renders unchanged.
 * @param props - the row's Node, flow key, group part, rendered content, store, preferences, and locale.
 * @returns the row content with its edit chrome.
 */
export function ChatFrame(props: ChatFrameProps): ReactNode {
  const enabled = props.useStore(state => state.enabled)
  return enabled ? <EnabledFrame {...props} /> : props.children
}

function EnabledFrame(props: ChatFrameProps): ReactNode {
  const snapshot = props.useStore(state => state.snapshot)
  const target = snapshot === null ? undefined : chatEditTarget(props.node, snapshot)
  if (snapshot === null || target === undefined) return props.children
  return <TargetFrame {...props} snapshot={snapshot} target={target} />
}

function TargetFrame({ flowKey, groupPart, children, useStore, actions, useSettings, t, snapshot, target }: ChatFrameProps & {
  snapshot: EditSnapshot
  target: ChatEditTarget
}): ReactNode {
  const draft = useStore(state => state.draft)
  const selected = useStore(state => state.selected)
  const editor = useStore(state => state.editor?.key === flowKey ? state.editor : null)
  const inserting = useStore(state => state.inserting?.key === flowKey ? state.inserting : null)
  const policy = useSettings(settings => settings.toolResults)
  const rowMessages = targetMessages(target)
  const rowSeqs = rowMessages.map(message => message.seq)
  // A tool row moves its result message; its call block is edited through the assistant message.
  const moved = target.kind === 'message' ? target.message : target.result
  const deleted = target.kind === 'message'
    ? draft.deleted.includes(target.message.seq)
    : draft.deleted.includes(target.owner.seq) || !currentBlocks(snapshot, draft, target.owner.seq)
      .some(block => block.kind === 'tool-call' && block.id === target.callId)
  const replaced = rowSeqs.some(seq => draft.replaced[seq] !== undefined)
  const movedStaged = moved !== undefined && draft.moved.some(move => move.seq === moved.seq)
  const movable = moved !== undefined && isMovable(snapshot, moved) && !deleted
  const selectable = target.kind === 'message' && isMovable(snapshot, target.message) && !deleted
  const isSelected = target.kind === 'message' && selected.includes(target.message.seq)
  const tail = targetTail(target)
  const inserts = groupPart === 'reasoning' ? [] : draft.inserted.filter(insert => insert.afterSeq === tail)
  const placeable = movable && selected.length > 0 && !selected.includes(moved.seq)
  const resultCount = target.kind === 'message'
    ? callResults(snapshot, draft, [target.message.seq]).length
    : target.result !== undefined && !draft.deleted.includes(target.result.seq) ? 1 : 0
  const deletable = !deleted && (target.kind === 'call' || isMovable(snapshot, target.message))
  const ownSeq = target.kind === 'message' ? target.message.seq : undefined
  const movedSeq = moved?.seq
  const seqsKey = rowSeqs.join(',')
  const toggleSelected = useCallback((): void => {
    /* v8 ignore else -- only message rows show the selection box. */
    if (ownSeq !== undefined) actions.toggleSelected(ownSeq)
  }, [actions, ownSeq])
  const edit = useCallback((): void => {
    actions.openEditor(flowKey, seqsKey.split(',').map(Number))
  }, [actions, flowKey, seqsKey])
  const move = useCallback((delta: -1 | 1): void => {
    /* v8 ignore else -- move actions show only for rows with a movable message. */
    if (movedSeq !== undefined) actions.shift([movedSeq], delta)
  }, [actions, movedSeq])
  const pick = useCallback((kind: InsertKind): void => {
    const open = answerableCalls(snapshot, draft).find(call => call.open)
    actions.startInsert(flowKey, tail, blankInsert(kind, open?.id))
  }, [actions, draft, flowKey, snapshot, tail])
  const callId = target.kind === 'call' ? target.callId : undefined
  const remove = useCallback((withResults: boolean): void => {
    if (callId !== undefined) {
      actions.deleteCall(callId, withResults)
      return
    }
    /* v8 ignore else -- a row is a call row or a message row. */
    if (ownSeq !== undefined) actions.deleteMessages([ownSeq], withResults)
  }, [actions, callId, ownSeq])
  return (
    <>
      <div className={css.bar} role="toolbar" aria-label={t('rowActions')} data-context-edit-bar="" data-selected={isSelected || undefined}>
        {selectable && (
          <Checkbox
            label={t('select')}
            className={css.select}
            checked={isSelected}
            onChange={toggleSelected}
          />
        )}
        {replaced && <Tag tone="warning">{t('tag.edited')}</Tag>}
        {deleted && <Tag tone="danger">{t('tag.deleted')}</Tag>}
        {movedStaged && <Tag tone="info">{t('tag.moved')}</Tag>}
        <span className={css.barActions}>
          {placeable && (
            <span className={css.actionGroup}>
              <button
                type="button"
                className={css.textAction}
                disabled={!canMoveTo(snapshot, draft, selected, moved.seq)}
                onClick={() => { actions.moveTo(selected, moved.seq, 'before') }}
              >
                {t('placeBefore')}
              </button>
              <button
                type="button"
                className={css.textAction}
                disabled={!canMoveTo(snapshot, draft, selected, moved.seq)}
                onClick={() => { actions.moveTo(selected, moved.seq, 'after') }}
              >
                {t('placeAfter')}
              </button>
            </span>
          )}
          <span className={css.actionGroup}>
            {!deleted && (
              <IconAction label={t('edit')} value={undefined} onAction={edit}>
                <IconEditOutlineRegular size={14} />
              </IconAction>
            )}
            {movable && (
              <MoveActions
                canUp={shiftTarget(snapshot, draft, [moved.seq], -1) !== undefined}
                canDown={shiftTarget(snapshot, draft, [moved.seq], 1) !== undefined}
                onMove={move}
                t={t}
              />
            )}
            <InsertMenu
              label={t('insertAfter')}
              onPick={pick}
              t={t}
            />
            {deletable && (
              <DeleteAction
                label={target.kind === 'call' ? t('deleteCall') : t('delete')}
                results={resultCount}
                policy={policy}
                onDelete={remove}
                t={t}
              />
            )}
            {(deleted || replaced || movedStaged) && (
              <button type="button" className={css.textAction} onClick={() => { actions.restore(rowSeqs) }}>
                {t('restore')}
              </button>
            )}
          </span>
        </span>
      </div>
      {editor !== null
        ? (
          <BlockEditor
            editor={editor}
            callId={target.kind === 'call' ? target.callId : undefined}
            resultSeq={target.kind === 'call' ? target.result?.seq : undefined}
            onChange={actions.changeEditor}
            onStage={actions.stageEditor}
            onCancel={actions.closeEditor}
            t={t}
          />
        )
        : deleted
          ? <div className={css.deleted}>{children}</div>
          : replaced
            ? <DraftPreview target={target} messages={rowMessages} snapshot={snapshot} draft={draft} groupPart={groupPart} t={t} />
            : children}
      <StagedInserts inserts={inserts} onRemove={actions.removeInsert} t={t} />
      {inserting !== null && (
        <InsertForm
          message={inserting.message}
          calls={answerableCalls(snapshot, draft)}
          onChange={actions.changeInsert}
          onStage={actions.stageInsert}
          onCancel={actions.cancelInsert}
          t={t}
        />
      )}
    </>
  )
}

/** Plain-text preview of a staged replacement; an assistant row's reasoning part shows only its reasoning. */
function DraftPreview({ target, messages, snapshot, draft, groupPart, t }: {
  target: ChatEditTarget
  /** Messages the row presents, in display order. */
  messages: readonly EditMessage[]
  snapshot: EditSnapshot
  draft: EditDraft
  groupPart: string | undefined
  t: EditorTranslate
}) {
  const shows = (seq: number, block: EditBlock): boolean => {
    if (target.kind === 'call' && seq === target.owner.seq) return block.kind === 'tool-call' && block.id === target.callId
    if (groupPart === 'reasoning') return block.kind === 'reasoning'
    return groupPart !== 'response' || block.kind !== 'reasoning'
  }
  const shown = messages.flatMap(({ seq }) => currentBlocks(snapshot, draft, seq)
    .filter(block => shows(seq, block))
    .map(block => ({ key: `${String(seq)}:${String(block.index)}`, block })))
  return (
    <div className={css.preview}>
      {shown.map(({ key, block }) => (
        <div key={key} className={css.block}>
          <span className={css.blockLabel}>{blockLabel(block, t)}</span>
          {block.kind !== 'other' && (
            <pre className={block.kind === 'tool-call' ? `${css.previewText} ${css.code}` : css.previewText}>
              {block.kind === 'tool-call' ? block.arguments : block.text}
            </pre>
          )}
        </div>
      ))}
    </div>
  )
}
