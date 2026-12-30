/**
 * Editing controls shared by the Context view and Chat editing: the block
 * editor, the insert menu and form, the delete action with its tool-result
 * choice, and the list of staged inserts.
 */

import { useCallback, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, Menu, Tooltip, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  INSERT_KINDS, insertIsComplete, insertText,
  type EditBlock, type InsertDraft, type InsertKind, type StagedInsert,
} from './model.ts'
import type { ToolResultDeletion } from '../settings.ts'
import type { ContextEditorKey } from './locales.ts'
import type { OpenEditor } from './store.ts'
import css from './Editor.module.css'

/** The bound translate of the plugin's dictionary. */
export type EditorTranslate = PropsLocale<'contextEditor'>['t']

const INSERT_LABEL = {
  'system': 'insert.system',
  'user': 'insert.user',
  'assistant': 'insert.assistant',
  'tool-call': 'insert.toolCall',
  'tool-result': 'insert.toolResult',
} as const satisfies Record<InsertKind, ContextEditorKey>

/** Icon button with the hover label that native icon actions use. */
function LabeledIconButton({ label, children, ...button }: {
  label: string
  children: ReactNode
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-expanded' | 'aria-haspopup' | 'aria-pressed' | 'disabled' | 'onClick'>) {
  return (
    <Tooltip portal label={label} side="bottom" delayMs={500}>
      <button type="button" className={css.iconAction} aria-label={label} {...button}>
        {children}
      </button>
    </Tooltip>
  )
}

/**
 * One labeled icon button that calls `onAction` with its `value`, so callers
 * pass one stable callback for several buttons.
 * @param props - accessible label, disabled state, the value and its handler, and icon.
 * @returns the button.
 */
export function IconAction<V>({ label, disabled, pressed, value, onAction, children }: {
  label: string
  disabled?: boolean
  pressed?: boolean
  value: V
  onAction: (value: V) => void
  children: ReactNode
}) {
  const act = useCallback(() => { onAction(value) }, [onAction, value])
  return (
    <LabeledIconButton label={label} aria-pressed={pressed} disabled={disabled} onClick={act}>
      {children}
    </LabeledIconButton>
  )
}

/**
 * Move-earlier and move-later buttons.
 * @param props - which directions are possible and the move callback.
 * @returns the two buttons.
 */
export function MoveActions({ canUp, canDown, onMove, t }: {
  canUp: boolean
  canDown: boolean
  onMove: (delta: -1 | 1) => void
  t: EditorTranslate
}) {
  return (
    <>
      <IconAction label={t('moveUp')} disabled={!canUp} value={-1 as const} onAction={onMove}>
        <IconChevronUpOutlineRegular size={14} />
      </IconAction>
      <IconAction label={t('moveDown')} disabled={!canDown} value={1 as const} onAction={onMove}>
        <IconChevronDownOutlineRegular size={14} />
      </IconAction>
    </>
  )
}

const WITH_RESULTS = 'delete:with-results'
const KEEP_RESULTS = 'delete:keep-results'

/**
 * A delete button. When the deleted messages or call have answering tool
 * results, the `ask` policy opens a menu that deletes them too or keeps
 * them; `always` deletes them without asking.
 * @param props - the label, the number of answering results, the policy, and the delete callback.
 * @returns the button, with its menu when it asks.
 */
export function DeleteAction({ label, results, policy, onDelete, t }: {
  label: string
  /** Tool results that answer the deleted calls and are not deleted yet. */
  results: number
  policy: ToolResultDeletion
  onDelete: (withResults: boolean) => void
  t: EditorTranslate
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(current => !current) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    onDelete(id === WITH_RESULTS)
  }, [onDelete])
  if (results === 0 || policy === 'always') {
    return (
      <IconAction label={label} value={results > 0} onAction={onDelete}>
        <IconTrashOutlineRegular size={14} />
      </IconAction>
    )
  }
  const items: MenuEntry[] = [
    { id: WITH_RESULTS, label: t('delete.withResults', { count: String(results) }), danger: true },
    { id: KEEP_RESULTS, label: t('delete.onlyMessage') },
  ]
  return (
    <Menu
      open={open}
      onClose={close}
      portal
      autoFocus
      items={items}
      onSelect={select}
      anchor={(
        <LabeledIconButton label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          <IconTrashOutlineRegular size={14} />
        </LabeledIconButton>
      )}
    />
  )
}

/**
 * A button that opens the menu of message kinds to insert.
 * @param props - the button label and the chosen-kind callback.
 * @returns the button and its menu.
 */
export function InsertMenu({ label, onPick, t }: {
  label: string
  onPick: (kind: InsertKind) => void
  t: EditorTranslate
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(current => !current) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    const kind = INSERT_KINDS.find(candidate => candidate === id)
    /* v8 ignore else -- the menu offers only insert kinds. */
    if (kind !== undefined) onPick(kind)
  }, [onPick])
  return (
    <Menu
      open={open}
      onClose={close}
      portal
      autoFocus
      items={INSERT_KINDS.map(kind => ({ id: kind, label: t(INSERT_LABEL[kind]) }))}
      onSelect={select}
      anchor={(
        <LabeledIconButton label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
          <IconPlusOutlineRegular size={14} />
        </LabeledIconButton>
      )}
    />
  )
}

/**
 * Label of one block in the editor.
 * @param block - the edited block.
 * @param t - translate.
 * @returns the localized label.
 */
export function blockLabel(block: EditBlock, t: EditorTranslate): string {
  switch (block.kind) {
    case 'text': return t('block.text')
    case 'reasoning': return t('block.reasoning')
    case 'tool-call': return t('block.arguments', { name: block.name })
    case 'other': return t('block.kept', { type: block.type })
  }
}

/**
 * Block editor for the open editor's messages. With `callId`, the message
 * that owns that call shows only the call's block, as a Chat tool row does.
 * @param props - the open editor, the focused call, and the change, stage, and cancel callbacks.
 * @returns the editor.
 */
export function BlockEditor({ editor, callId, resultSeq, onChange, onStage, onCancel, t }: {
  editor: OpenEditor
  callId?: string | undefined
  /** The tool message shown as the call's result section. */
  resultSeq?: number | undefined
  onChange: (seq: number, blocks: readonly EditBlock[]) => void
  onStage: () => void
  onCancel: () => void
  t: EditorTranslate
}) {
  return (
    <div className={css.editor} data-context-block-editor="">
      {editor.messages.map(({ seq, blocks }) => (
        <MessageBlocks
          key={seq}
          seq={seq}
          blocks={blocks}
          focusedCall={callId !== undefined && seq !== resultSeq ? callId : undefined}
          result={seq === resultSeq}
          onChange={onChange}
          t={t}
        />
      ))}
      <div className={css.editorActions}>
        <Button size="sm" variant="outline" onClick={onCancel}>{t('cancel')}</Button>
        <Button size="sm" variant="primary" onClick={onStage}>{t('stage')}</Button>
      </div>
    </div>
  )
}

/** The editable blocks of one message; with `focusedCall`, only that call's block. */
function MessageBlocks({ seq, blocks, focusedCall, result, onChange, t }: {
  seq: number
  blocks: readonly EditBlock[]
  focusedCall: string | undefined
  result: boolean
  onChange: (seq: number, blocks: readonly EditBlock[]) => void
  t: EditorTranslate
}) {
  const shift = useCallback(([index, to]: readonly [number, number]): void => {
    const next = [...blocks]
    next.splice(to, 0, ...next.splice(index, 1))
    onChange(seq, next)
  }, [blocks, onChange, seq])
  const reorderable = focusedCall === undefined && blocks.length > 1
  return blocks.map((block, index) => {
    if (focusedCall !== undefined && (block.kind !== 'tool-call' || block.id !== focusedCall)) return null
    const label = blockLabel(block, t)
    return (
      <div key={`${String(seq)}:${String(block.index)}`} className={css.block}>
        <div className={css.blockHeader}>
          <span className={css.blockLabel}>{result ? `${t('block.result')} · ${label}` : label}</span>
          {reorderable && (
            <span className={css.barActions}>
              <IconAction label={t('block.up')} disabled={index === 0} value={[index, index - 1] as const} onAction={shift}>
                <IconChevronUpOutlineRegular size={12} />
              </IconAction>
              <IconAction label={t('block.down')} disabled={index === blocks.length - 1} value={[index, index + 1] as const} onAction={shift}>
                <IconChevronDownOutlineRegular size={12} />
              </IconAction>
            </span>
          )}
        </div>
        {block.kind !== 'other' && (
          <textarea
            className={block.kind === 'tool-call' ? `${css.textarea} ${css.code}` : css.textarea}
            aria-label={label}
            value={block.kind === 'tool-call' ? block.arguments : block.text}
            onChange={(event) => {
              const value = event.currentTarget.value
              onChange(seq, blocks.map((candidate, at) => at !== index
                ? candidate
                : block.kind === 'tool-call' ? { ...block, arguments: value } : { ...block, text: value }))
            }}
          />
        )}
      </div>
    )
  })
}

/** One call a tool-result insert can answer. */
export interface AnswerableCall {
  readonly id: string
  readonly name: string
  /** The call has no result, or its result is staged for deletion. */
  readonly open: boolean
}

/** Text fields of an insert. */
type InsertField = 'text' | 'reasoning' | 'name' | 'id' | 'arguments' | 'result'

function TextField({ label, field, value, code, onField }: {
  label: string
  field: InsertField
  value: string
  code?: boolean
  onField: (field: InsertField, value: string) => void
}) {
  return (
    <div className={css.block}>
      <span className={css.blockLabel}>{label}</span>
      <textarea
        className={code === true ? `${css.textarea} ${css.code}` : css.textarea}
        aria-label={label}
        value={value}
        onChange={(event) => { onField(field, event.currentTarget.value) }}
      />
    </div>
  )
}

function LineField({ label, field, value, onField }: {
  label: string
  field: InsertField
  value: string
  onField: (field: InsertField, value: string) => void
}) {
  return (
    <label className={css.block}>
      <span className={css.blockLabel}>{label}</span>
      <input className={`${css.input} ${css.code}`} value={value} onChange={(event) => { onField(field, event.currentTarget.value) }} />
    </label>
  )
}

/** Menu field that names the tool call a result answers; it stays disabled while the context has no call. */
function AnsweredCallField({ selectedId, calls, onPick, t }: {
  selectedId: string
  calls: readonly AnswerableCall[]
  onPick: (callId: string) => void
  t: EditorTranslate
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(current => !current) }, [])
  const select = useCallback((callId: string): void => {
    setOpen(false)
    onPick(callId)
  }, [onPick])
  const callLabel = (call: AnswerableCall): string => call.open
    ? t('insert.openCall', { name: call.name, id: call.id })
    : t('insert.call', { name: call.name, id: call.id })
  const selected = calls.find(call => call.id === selectedId)
  return (
    <div className={css.block}>
      <span id={`${id}-label`} className={css.blockLabel}>{t('insert.answers')}</span>
      <Menu
        open={open}
        onClose={close}
        portal
        autoFocus
        minWidthFromAnchor
        items={calls.map(call => ({ id: call.id, label: callLabel(call) }))}
        selectedId={selectedId}
        onSelect={select}
        anchor={(
          <button
            type="button"
            className={css.selector}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-labelledby={`${id}-label ${id}-value`}
            disabled={calls.length === 0}
            onClick={toggle}
          >
            <span id={`${id}-value`} className={css.selectorValue}>
              {selected === undefined ? t('insert.pickCall') : callLabel(selected)}
            </span>
            <IconChevronDownOutlineRegular size={16} className={css.selectorChevron} />
          </button>
        )}
      />
    </div>
  )
}

/**
 * Form for one message being inserted.
 * @param props - the inserted fields, the calls a tool result can answer, and the change, stage, and cancel callbacks.
 * @returns the form.
 */
export function InsertForm({ message, calls, onChange, onStage, onCancel, t }: {
  message: InsertDraft
  calls: readonly AnswerableCall[]
  onChange: (message: InsertDraft) => void
  onStage: () => void
  onCancel: () => void
  t: EditorTranslate
}) {
  return (
    <div className={`${css.editor} ${css.insertForm}`} data-context-insert-form="">
      <span className={css.formTitle}>{t(INSERT_LABEL[message.kind])}</span>
      <InsertFields message={message} calls={calls} onChange={onChange} t={t} />
      <div className={css.editorActions}>
        <Button size="sm" variant="outline" onClick={onCancel}>{t('cancel')}</Button>
        <Button size="sm" variant="primary" disabled={!insertIsComplete(message)} onClick={onStage}>{t('stage')}</Button>
      </div>
    </div>
  )
}

function InsertFields({ message, calls, onChange, t }: {
  message: InsertDraft
  calls: readonly AnswerableCall[]
  onChange: (message: InsertDraft) => void
  t: EditorTranslate
}) {
  const setField = useCallback((field: InsertField, value: string): void => {
    onChange({ ...message, [field]: value })
  }, [message, onChange])
  const setError = useCallback((isError: boolean): void => {
    /* v8 ignore else -- only tool-call and tool-result forms show the error box. */
    if (message.kind === 'tool-call' || message.kind === 'tool-result') onChange({ ...message, isError })
  }, [message, onChange])
  const setAnswered = useCallback((toolCallId: string): void => {
    /* v8 ignore else -- only the tool-result form shows the call field. */
    if (message.kind === 'tool-result') onChange({ ...message, toolCallId })
  }, [message, onChange])
  switch (message.kind) {
    case 'system':
    case 'user':
      return <TextField label={t('block.text')} field="text" value={message.text} onField={setField} />
    case 'assistant':
      return (
        <>
          <TextField label={t('block.reasoning')} field="reasoning" value={message.reasoning} onField={setField} />
          <TextField label={t('block.text')} field="text" value={message.text} onField={setField} />
        </>
      )
    case 'tool-call':
      return (
        <>
          <LineField label={t('insert.toolName')} field="name" value={message.name} onField={setField} />
          <LineField label={t('insert.callId')} field="id" value={message.id} onField={setField} />
          <TextField label={t('insert.arguments')} field="arguments" code value={message.arguments} onField={setField} />
          <TextField label={t('block.result')} field="result" value={message.result} onField={setField} />
          <Checkbox label={t('insert.isError')} checked={message.isError} onChange={setError} />
        </>
      )
    case 'tool-result':
      return (
        <>
          <AnsweredCallField selectedId={message.toolCallId} calls={calls} onPick={setAnswered} t={t} />
          <TextField label={t('block.text')} field="text" value={message.text} onField={setField} />
          <Checkbox label={t('insert.isError')} checked={message.isError} onChange={setError} />
        </>
      )
  }
}

/**
 * Staged inserts after one message, each with a remove button.
 * @param props - the staged inserts and the remove callback.
 * @returns the list, or nothing when there are none.
 */
export function StagedInserts({ inserts, onRemove, t }: {
  inserts: readonly StagedInsert[]
  onRemove: (key: number) => void
  t: EditorTranslate
}) {
  if (inserts.length === 0) return null
  return (
    <ul className={css.inserts} aria-label={t('insert.staged')}>
      {inserts.map(insert => (
        <li key={insert.key} className={css.inserted}>
          <div className={css.blockHeader}>
            <span className={css.blockLabel}>{t('insert.stagedKind', { kind: t(INSERT_LABEL[insert.message.kind]) })}</span>
            <span className={css.barActions}>
              <button type="button" className={css.textAction} onClick={() => { onRemove(insert.key) }}>{t('insert.remove')}</button>
            </span>
          </div>
          <pre className={css.previewText}>{insertText(insert.message)}</pre>
        </li>
      ))}
    </ul>
  )
}
