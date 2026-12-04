/**
 * Edit-mode chrome around one Chat row: staged-change tags, edit, move, and
 * delete actions for the model-history message the row presents, and the
 * block editor in place of the row while it is open.
 */

import type { ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconEditOutlineRegular, IconTrashOutlineRegular, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ChatNode } from '../contract/chat-nodes.ts'
import {
  currentBlocks, isMovable, moveTarget, type EditBlock, type EditDraft, type EditMessage, type EditSnapshot, type InlineEditing,
} from '../contract/inline-edit.ts'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import css from './InlineEdit.module.css'

/** The model-history message a Chat row presents. */
export type InlineEditTarget =
  /** A user, steering, context, or assistant row: one message. */
  | { readonly kind: 'message'; readonly message: EditMessage }
  /** A tool row: the call block in its assistant message and the answering result message, when logged. */
  | { readonly kind: 'call'; readonly callId: string; readonly owner: EditMessage; readonly result: EditMessage | undefined }

/**
 * Resolve the message a Chat row presents within the edited snapshot.
 * @param node - the Chat row's Node.
 * @param snapshot - the model context staged changes address.
 * @returns the row's target, or `undefined` for rows that present no model-history message the snapshot holds.
 */
export function inlineEditTarget(node: ChatNode, snapshot: EditSnapshot): InlineEditTarget | undefined {
  const message = (seq: number | undefined): InlineEditTarget | undefined => {
    const found = seq === undefined ? undefined : snapshot.bySeq[seq]
    return found === undefined ? undefined : { kind: 'message', message: found }
  }
  switch (node.kind) {
    case 'user':
    case 'steering':
    case 'context':
      return message(node.data.seq)
    case 'assistant-step':
      return message(node.data.finalNode?.seq)
    case 'tool-call': {
      const callId = node.data.root.callId
      const ownerSeq = snapshot.callOwner[callId]
      const owner = ownerSeq === undefined ? undefined : snapshot.bySeq[ownerSeq]
      const resultSeq = snapshot.callResult[callId]
      return owner === undefined
        ? undefined
        : { kind: 'call', callId, owner, result: resultSeq === undefined ? undefined : snapshot.bySeq[resultSeq] }
    }
    // Other rows present notices, commands, and turn chrome rather than model-history messages.
    default:
      return undefined
  }
}

type FrameProps = {
  readonly node: ChatNode
  readonly flowKey: string
  readonly groupPart: string | undefined
  readonly useStore: ChatFlowSlotProps['useStore']
  readonly actions: ChatFlowSlotProps['actions']
  readonly t: ChatFlowSlotProps['t']
  readonly children: ReactNode
}

/**
 * Wrap one Chat row with edit-mode chrome. Outside edit mode, and for rows
 * that present no editable message, the row renders unchanged.
 * @param props - the row's Node, flow key, group part, Chat store, rendered content, and locale.
 * @returns the row content with its edit chrome.
 */
export function InlineEditFrame(props: FrameProps) {
  const enabled = props.useStore(state => state.inlineEdit.enabled)
  return enabled ? <EnabledFrame {...props} /> : props.children
}

function EnabledFrame({ node, flowKey, groupPart, useStore, actions, t, children }: FrameProps) {
  const snapshot = useStore(state => state.inlineEdit.snapshot)
  const draft = useStore(state => state.inlineEdit.draft)
  const editing = useStore(state => state.inlineEdit.editing?.key === flowKey ? state.inlineEdit.editing : null)
  const target = snapshot === null ? undefined : inlineEditTarget(node, snapshot)
  if (snapshot === null || target === undefined) return children
  // A tool row moves its result message; its call block is edited through the assistant message.
  const message = target.kind === 'message' ? target.message : target.result
  const rowMessages = target.kind === 'message' ? [target.message] : [target.owner, ...target.result === undefined ? [] : [target.result]]
  const rowSeqs = rowMessages.map(candidate => candidate.seq)
  const deleted = message !== undefined && draft.deleted.includes(message.seq)
  const replaced = rowSeqs.some(seq => draft.replaced[seq] !== undefined)
  const offset = message === undefined ? 0 : draft.moved[message.seq] ?? 0
  const movable = message !== undefined && isMovable(message) && !deleted
  const canMove = (delta: -1 | 1): boolean => movable
    && (offset + delta === 0 || moveTarget(snapshot, message.seq, offset + delta) !== undefined)
  // A tool result cannot outlive its call, so a tool row deletes the call, and a bare tool message offers no delete.
  const deletable = !deleted && (target.kind === 'call' || (isMovable(target.message) && target.message.role !== 'tool'))
  return (
    <>
      <div className={css.bar} role="toolbar" aria-label={t('inlineEdit.actions')} data-inline-edit-bar="">
        {replaced && <Tag tone="warning">{t('inlineEdit.edited')}</Tag>}
        {deleted && <Tag tone="danger">{t('inlineEdit.deleted')}</Tag>}
        {offset !== 0 && (
          <Tag tone="info">
            {offset < 0
              ? t('inlineEdit.movedUp', { count: String(-offset) })
              : t('inlineEdit.movedDown', { count: String(offset) })}
          </Tag>
        )}
        <span className={css.barActions}>
          {!deleted && (
            <IconAction label={t('inlineEdit.edit')} onClick={() => { actions.openInlineEditor(flowKey, rowSeqs) }}>
              <IconEditOutlineRegular size={14} />
            </IconAction>
          )}
          {movable && (
            <>
              <IconAction label={t('inlineEdit.moveUp')} disabled={!canMove(-1)} onClick={() => { actions.moveInlineMessage(message.seq, -1) }}>
                <IconChevronUpOutlineRegular size={14} />
              </IconAction>
              <IconAction label={t('inlineEdit.moveDown')} disabled={!canMove(1)} onClick={() => { actions.moveInlineMessage(message.seq, 1) }}>
                <IconChevronDownOutlineRegular size={14} />
              </IconAction>
            </>
          )}
          {deletable && (
            <IconAction
              label={target.kind === 'call' ? t('inlineEdit.deleteCall') : t('inlineEdit.delete')}
              onClick={() => {
                if (target.kind === 'call') actions.deleteInlineCall(target.callId)
                else actions.deleteInlineMessage(target.message.seq)
              }}
            >
              <IconTrashOutlineRegular size={14} />
            </IconAction>
          )}
          {(deleted || replaced || offset !== 0) && (
            <button type="button" className={css.textAction} onClick={() => { actions.restoreInlineMessages(rowSeqs) }}>
              {t('inlineEdit.restore')}
            </button>
          )}
        </span>
      </div>
      {editing !== null
        ? <BlockEditor target={target} editing={editing} actions={actions} t={t} />
        : deleted
          ? <div className={css.deleted}>{children}</div>
          : replaced
            ? <DraftPreview target={target} messages={rowMessages} snapshot={snapshot} draft={draft} groupPart={groupPart} t={t} />
            : children}
    </>
  )
}

function IconAction({ label, disabled, onClick, children }: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button type="button" className={css.iconAction} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}

/** The call a tool row edits within its assistant message; other messages are edited whole. */
function sectionCall(target: InlineEditTarget, seq: number): string | undefined {
  return target.kind === 'call' && seq === target.owner.seq ? target.callId : undefined
}

function sectionShows(callId: string | undefined, block: EditBlock): boolean {
  return callId === undefined || (block.kind === 'tool-call' && block.id === callId)
}

function blockLabel(block: EditBlock, t: ChatFlowSlotProps['t']): string {
  switch (block.kind) {
    case 'text': return t('inlineEdit.text')
    case 'reasoning': return t('inlineEdit.reasoning')
    case 'tool-call': return t('inlineEdit.arguments', { name: block.name })
    case 'other': return t('inlineEdit.kept', { type: block.type })
  }
}

function BlockEditor({ target, editing, actions, t }: {
  target: InlineEditTarget
  editing: InlineEditing
  actions: ChatFlowSlotProps['actions']
  t: ChatFlowSlotProps['t']
}) {
  return (
    <div className={css.editor} data-inline-editor="">
      {editing.messages.map(({ seq, blocks }) => {
        const callId = sectionCall(target, seq)
        const update = (next: readonly EditBlock[]): void => { actions.changeInlineEditor(seq, next) }
        const shift = (index: number, to: number): void => {
          const next = [...blocks]
          next.splice(to, 0, ...next.splice(index, 1))
          update(next)
        }
        return blocks.map((block, index) => {
          if (!sectionShows(callId, block)) return null
          const reorderable = callId === undefined && blocks.length > 1
          return (
            <div key={`${String(seq)}:${String(block.index)}`} className={css.block}>
              <div className={css.blockHeader}>
                <span className={css.blockLabel}>
                  {callId === undefined && target.kind === 'call' ? `${t('inlineEdit.result')} · ` : ''}
                  {blockLabel(block, t)}
                </span>
                {reorderable && (
                  <span className={css.barActions}>
                    <IconAction label={t('inlineEdit.blockUp')} disabled={index === 0} onClick={() => { shift(index, index - 1) }}>
                      <IconChevronUpOutlineRegular size={12} />
                    </IconAction>
                    <IconAction label={t('inlineEdit.blockDown')} disabled={index === blocks.length - 1} onClick={() => { shift(index, index + 1) }}>
                      <IconChevronDownOutlineRegular size={12} />
                    </IconAction>
                  </span>
                )}
              </div>
              {block.kind !== 'other' && (
                <textarea
                  className={block.kind === 'tool-call' ? `${css.textarea} ${css.code}` : css.textarea}
                  aria-label={blockLabel(block, t)}
                  value={block.kind === 'tool-call' ? block.arguments : block.text}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    update(blocks.map((candidate, at) => at !== index
                      ? candidate
                      : block.kind === 'tool-call' ? { ...block, arguments: value } : { ...block, text: value }))
                  }}
                />
              )}
            </div>
          )
        })
      })}
      <div className={css.editorActions}>
        <Button size="sm" variant="outline" onClick={() => { actions.closeInlineEditor() }}>{t('inlineEdit.cancel')}</Button>
        <Button size="sm" variant="primary" onClick={() => { actions.stageInlineEditor() }}>{t('inlineEdit.stage')}</Button>
      </div>
    </div>
  )
}

/** Plain-text preview of a staged replacement; an assistant row's reasoning part shows only its reasoning. */
function DraftPreview({ target, messages, snapshot, draft, groupPart, t }: {
  target: InlineEditTarget
  /** Messages the row presents, in display order. */
  messages: readonly EditMessage[]
  snapshot: EditSnapshot
  draft: EditDraft
  groupPart: string | undefined
  t: ChatFlowSlotProps['t']
}) {
  const shown = messages.flatMap(({ seq }) => {
    const callId = sectionCall(target, seq)
    return currentBlocks(snapshot, draft, seq).filter((block) => {
      if (callId !== undefined) return sectionShows(callId, block)
      if (groupPart === 'reasoning') return block.kind === 'reasoning'
      return groupPart !== 'response' || block.kind !== 'reasoning'
    }).map(block => ({ key: `${String(seq)}:${String(block.index)}`, block }))
  })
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
