/**
 * Context view: the model context the current agent loop sends — derived
 * history, request header, and next-step prompt preview — with an edit mode
 * that rewrites the Session log in place and an any-message fork. Model or
 * reversed order, type and origin filters, message, turn, and thinking folds,
 * and tool call/result links only arrange the shown rows; staged edits stay
 * keyed by seq, and fold state is cleared when an applied rewrite renumbers them.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  SessionContextValue, SessionEdit, SessionRewriteValue,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Button, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconRefreshOutlineRegular, IconSlidersTwoOutlineRegular, InlineEditor, JsonTree, Menu, RiskConfirmation, Tag,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { jsonTreeLabels } from './TrajectoryTable.tsx'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import {
  blocksText, contextRows, draftEdits, draftIsEmpty, draftThrough, EMPTY_DRAFT, previewText,
  type ContextBlock, type ContextDraft, type ContextRow,
} from './context-content.ts'
import {
  arrangeContextRows, CONTEXT_KINDS, CONTEXT_ORIGINS, contextKind, contextToolLinks, contextTurns, currentSeqs,
  matchesContextFilter, NO_FILTER, toggled, turnOf,
  type ContextFilter, type ContextKind, type ContextOrder, type ContextOrigin, type ContextToolLink,
} from './context-filter.ts'
import type { TrajectoryKey } from './locales.ts'
import bar from './TrajectoryToolbar.module.css'
import ledger from './TrajectoryTable.module.css'
import css from './context-view.module.css'

/** Delay before refetching after the log grows, so a streaming turn refetches at most this often. */
const REFRESH_DELAY_MS = 500
/** How long a row reached through a tool call/result link stays highlighted. */
const HIGHLIGHT_MS = 1600

/** Rewrite request fields the view supplies; the Session id is bound by the registration. */
export interface ContextRewrite {
  readonly expectedCursor: number
  readonly throughSeq: number
  readonly edits: readonly SessionEdit[]
  readonly interrupt?: boolean
  readonly resume?: boolean
}

/** Session-bound operations injected by the trajectory plugin. */
export interface ContextViewInjected {
  /** Read the current model context. */
  load: () => Promise<RemoteResult<SessionContextValue>>
  /** Rewrite the Session log in place. */
  rewrite: (request: ContextRewrite) => Promise<RemoteResult<SessionRewriteValue>>
  /** Fork a new Session after `seq` and open it. */
  forkAt: (seq: number) => void
}

type Pending =
  | { readonly kind: 'apply' }
  | { readonly kind: 'restart'; readonly seq: number }

/** One message being edited: its seq and draft blocks. */
interface Editing {
  readonly seq: number
  readonly blocks: readonly ContextBlock[]
}

/** Each message type wears the Trajectory ledger's tag for the same kind of row. */
const KIND_TAG = {
  system: { label: 'kind.system', className: ledger.systemNeutral },
  context: { label: 'kind.context', className: ledger.contextGreen },
  user: { label: 'kind.user', className: ledger.user },
  assistant: { label: 'kind.assistant', className: ledger.assistantVioletBright },
  tool: { label: 'kind.tool', className: ledger.toolAmber },
} as const satisfies Record<ContextKind, { label: TrajectoryKey; className: string | undefined }>

const ORDER_LABEL = {
  model: 'context.orderModel',
  reversed: 'context.orderReversed',
} as const satisfies Record<ContextOrder, TrajectoryKey>

const ORIGIN_LABEL = {
  main: 'context.origin.main',
  subagent: 'context.origin.subagent',
} as const satisfies Record<ContextOrigin, TrajectoryKey>

/** Menu row ids of the filter and fold menus. */
const kindId = (kind: ContextKind): string => `kind:${kind}`
const originId = (origin: ContextOrigin): string => `origin:${origin}`
const FOLD_ALL = 'fold:all'
const UNFOLD_ALL = 'fold:none'
const FOLD_REASONING = 'fold:reasoning'
const CLEAR_FILTER = 'filter:clear'

/** A link jump: the target seq and a nonce, so jumping to the same row again re-highlights it. */
interface Highlight {
  readonly seq: number
  readonly nonce: number
}

export function ContextView({
  useSession, useAccess, useTrajectory, load, rewrite, forkAt, t,
}: ConvViewProps & InjectFace<ContextViewInjected> & PropsLocale<'trajectory'>) {
  const running = useSession(snapshot => snapshot.running)
  const latestSeq = useTrajectory(snapshot => snapshot.eventNodes.at(-1)?.seq ?? -1)
  const canRewrite = useAccess('session/rewrite')
  const canFork = useAccess('session/fork')
  const [value, setValue] = useState<SessionContextValue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editMode, setEditMode] = useState(false)
  const [draft, setDraft] = useState<ContextDraft>(EMPTY_DRAFT)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [inserting, setInserting] = useState<{ readonly afterSeq: number; readonly text: string } | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [order, setOrder] = useState<ContextOrder>('model')
  const [filter, setFilter] = useState<ContextFilter>(NO_FILTER)
  const [foldedState, setFolded] = useState<ReadonlySet<number>>(() => new Set())
  const [foldedTurnsState, setFoldedTurns] = useState<ReadonlySet<number>>(() => new Set())
  const [foldReasoning, setFoldReasoning] = useState(false)
  const [menu, setMenu] = useState<'filter' | 'fold' | null>(null)
  const [highlightState, setHighlight] = useState<Highlight | null>(null)
  const rowElements = useRef(new Map<number, HTMLLIElement>())
  const generation = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    const result = await load()
    if (current !== generation.current) return
    if (result.ok) {
      setValue(result.value)
      setError(null)
    } else {
      setError(result.error.message)
    }
  }, [load])

  // A staged draft addresses the snapshot it was made against, so edit mode freezes refetches.
  const frozen = editMode && !draftIsEmpty(draft)
  useEffect(() => {
    if (frozen) return
    const timer = setTimeout(() => { void refresh() }, value === null ? 0 : REFRESH_DELAY_MS)
    return () => { clearTimeout(timer) }
    // `value` only selects the first-load delay; a new value must not trigger another load.
  }, [latestSeq, frozen, refresh])

  const rows = useMemo(() => contextRows(value?.messages ?? []), [value])
  const seqs = useMemo(() => new Set(rows.map(row => row.message.seq)), [rows])
  const insertedAfter = useMemo(() => new Set(draft.inserted.map(insert => insert.afterSeq)), [draft.inserted])
  const turns = useMemo(() => contextTurns(rows, insertedAfter), [rows, insertedAfter])
  const links = useMemo(() => contextToolLinks(rows), [rows])
  // View state addresses seqs; seqs missing from the current rows (a pruned or replaced message) drop out.
  const folded = useMemo(() => currentSeqs(foldedState, seqs), [foldedState, seqs])
  const foldedTurns = useMemo(() => currentSeqs(foldedTurnsState, new Set(turns.keys())), [foldedTurnsState, turns])
  const highlight = highlightState !== null && seqs.has(highlightState.seq) ? highlightState : null
  const ownOrigin: ContextOrigin = value?.origin === 'subagent' ? 'subagent' : 'main'
  const shown = useMemo(
    () => arrangeContextRows(rows, turns, { order, filter, foldedTurns }),
    [rows, turns, order, filter, foldedTurns],
  )
  const filterCount = filter.kinds.size + filter.origins.size

  useEffect(() => {
    if (highlight === null) return
    const element = rowElements.current.get(highlight.seq)
    element?.scrollIntoView({ block: 'center' })
    element?.focus({ preventScroll: true })
    const timer = setTimeout(() => { setHighlight(null) }, HIGHLIGHT_MS)
    return () => { clearTimeout(timer) }
  }, [highlight])

  /** Unfold, unfilter, and highlight the row a tool call/result link names. */
  const jumpTo = (seq: number): void => {
    const target = rows.find(row => row.message.seq === seq)
    if (target === undefined) return
    if (folded.has(seq)) setFolded(toggled(folded, seq))
    const head = turnOf(turns, seq)
    if (head !== undefined && foldedTurns.has(head)) setFoldedTurns(toggled(foldedTurns, head))
    if (!matchesContextFilter(target.message, filter)) setFilter(NO_FILTER)
    setHighlight(previous => ({ seq, nonce: (previous?.nonce ?? 0) + 1 }))
  }

  const seqsOfKind = (kind: ContextKind): number[] =>
    rows.filter(row => contextKind(row.message.role) === kind).map(row => row.message.seq)
  const kindFolded = (kind: ContextKind): boolean => {
    const seqs = seqsOfKind(kind)
    return seqs.length > 0 && seqs.every(seq => folded.has(seq))
  }

  const filterItems: MenuEntry[] = [
    { type: 'label', id: 'label:kinds', text: t('context.filterKinds') },
    ...CONTEXT_KINDS.map(kind => ({ id: kindId(kind), label: t(KIND_TAG[kind].label) })),
    { type: 'separator', id: 'separator:origins' },
    { type: 'label', id: 'label:origins', text: t('context.filterOrigins') },
    ...CONTEXT_ORIGINS.map(origin => ({ id: originId(origin), label: t(ORIGIN_LABEL[origin]) })),
  ]
  const selectFilter = (id: string): void => {
    if (id === CLEAR_FILTER) {
      setFilter(NO_FILTER)
      return
    }
    const kind = CONTEXT_KINDS.find(candidate => kindId(candidate) === id)
    if (kind !== undefined) {
      setFilter({ ...filter, kinds: toggled(filter.kinds, kind) })
      return
    }
    const origin = CONTEXT_ORIGINS.find(candidate => originId(candidate) === id)
    if (origin !== undefined) setFilter({ ...filter, origins: toggled(filter.origins, origin) })
  }

  const foldItems: MenuEntry[] = [
    { id: FOLD_ALL, label: t('context.foldAll') },
    { id: UNFOLD_ALL, label: t('context.unfoldAll') },
    { type: 'separator', id: 'separator:kinds' },
    { type: 'label', id: 'label:fold-kinds', text: t('context.foldByKind') },
    ...CONTEXT_KINDS.map(kind => ({ id: kindId(kind), label: t(KIND_TAG[kind].label) })),
    { type: 'separator', id: 'separator:reasoning' },
    { id: FOLD_REASONING, label: t('context.foldReasoning') },
  ]
  const selectFold = (id: string): void => {
    if (id === FOLD_ALL) {
      setFolded(new Set(rows.map(row => row.message.seq)))
      return
    }
    if (id === UNFOLD_ALL) {
      setFolded(new Set())
      setFoldedTurns(new Set())
      setFoldReasoning(false)
      return
    }
    if (id === FOLD_REASONING) {
      setFoldReasoning(!foldReasoning)
      return
    }
    const kind = CONTEXT_KINDS.find(candidate => kindId(candidate) === id)
    if (kind === undefined) return
    const seqs = seqsOfKind(kind)
    const next = new Set(folded)
    if (kindFolded(kind)) for (const seq of seqs) next.delete(seq)
    else for (const seq of seqs) next.add(seq)
    setFolded(next)
  }
  const systemNow = rows.find(row => row.message.role === 'system')
  const nextPrompt = value?.next?.systemPrompt
  const promptChanges = nextPrompt !== undefined && nextPrompt !== (systemNow === undefined ? '' : blocksText(systemNow.blocks))

  const commit = async (): Promise<void> => {
    if (pending === null || value === null) return
    const throughSeq = pending.kind === 'restart' ? pending.seq : value.cursor
    const staged = pending.kind === 'restart' ? draftThrough(draft, throughSeq) : draft
    setBusy(true)
    const result = await rewrite({
      expectedCursor: value.cursor,
      throughSeq,
      edits: draftEdits(staged),
      interrupt: running,
      resume: pending.kind === 'restart',
    })
    setBusy(false)
    setPending(null)
    setAcknowledged(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setDraft(EMPTY_DRAFT)
    setEditing(null)
    // An applied rewrite renumbers later events, so seq-keyed view state would land on other messages.
    setFolded(new Set())
    setFoldedTurns(new Set())
    setHighlight(null)
    await refresh()
  }

  const stageEdit = (): void => {
    if (editing === null) return
    const replaced = new Map(draft.replaced)
    replaced.set(editing.seq, editing.blocks)
    setDraft({ ...draft, replaced })
    setEditing(null)
  }

  const toggleDelete = (seq: number): void => {
    const deleted = new Set(draft.deleted)
    if (deleted.has(seq)) deleted.delete(seq)
    else deleted.add(seq)
    setDraft({ ...draft, deleted })
  }

  const stageInsert = (): void => {
    if (inserting === null || inserting.text.trim() === '') return
    setDraft({ ...draft, inserted: [...draft.inserted, inserting] })
    setInserting(null)
  }

  return (
    <div className={css.root} data-context-view data-conversation-composer-overlay="">
      <div className={bar.root}>
        <div className={bar.inner} role="toolbar" aria-label={t('context.toolbar')}>
          <div className={bar.actions}>
            <button
              type="button"
              className={`${bar.action} ${css.toolbarAction}`}
              disabled={frozen}
              onClick={() => { void refresh() }}
            >
              <IconRefreshOutlineRegular size={12} />
              {t('context.refresh')}
            </button>
            {value !== null && <span className={css.cursor}>{t('context.cursor', { seq: String(value.cursor) })}</span>}
            <button
              type="button"
              className={bar.action}
              aria-label={t('context.orderBy', { order: t(ORDER_LABEL[order]) })}
              title={t('context.order')}
              onClick={() => { setOrder(order === 'model' ? 'reversed' : 'model') }}
            >
              <span className={bar.actionIcon} aria-hidden="true">{order === 'model' ? '↓' : '↑'}</span>
              {t(ORDER_LABEL[order])}
            </button>
            <Menu
              open={menu === 'filter'}
              onClose={() => { setMenu(null) }}
              portal
              autoFocus
              selectedIds={[
                ...[...filter.kinds].map(kindId),
                ...[...filter.origins].map(originId),
              ]}
              items={filterItems}
              {...filterCount > 0 ? { footer: [{ id: CLEAR_FILTER, label: t('context.filterClear') }] } : {}}
              onSelect={selectFilter}
              anchor={(
                <button
                  type="button"
                  className={bar.action}
                  aria-haspopup="menu"
                  aria-expanded={menu === 'filter'}
                  aria-pressed={filterCount > 0}
                  onClick={() => { setMenu(menu === 'filter' ? null : 'filter') }}
                >
                  <IconSlidersTwoOutlineRegular size={12} />
                  {filterCount === 0 ? t('context.filter') : t('context.filterCount', { count: String(filterCount) })}
                </button>
              )}
            />
            <Menu
              open={menu === 'fold'}
              onClose={() => { setMenu(null) }}
              portal
              autoFocus
              selectedIds={[
                ...CONTEXT_KINDS.filter(kindFolded).map(kindId),
                ...foldReasoning ? [FOLD_REASONING] : [],
              ]}
              items={foldItems}
              onSelect={selectFold}
              anchor={(
                <button
                  type="button"
                  className={bar.action}
                  aria-haspopup="menu"
                  aria-expanded={menu === 'fold'}
                  onClick={() => { setMenu(menu === 'fold' ? null : 'fold') }}
                >
                  <span className={bar.actionIcon} aria-hidden="true">⊟</span>
                  {t('context.fold')}
                  <IconChevronDownOutlineRegular size={12} />
                </button>
              )}
            />
          </div>
          <span className={css.spacer} />
          {editMode && !draftIsEmpty(draft) && (
            <span className={css.staged}>
              <span className={css.stagedCount}>{t('context.staged', { count: String(draftEdits(draft).length) })}</span>
              <button type="button" className={bar.action} onClick={() => { setDraft(EMPTY_DRAFT) }}>{t('context.discard')}</button>
              <button type="button" className={css.applyAction} disabled={busy} onClick={() => { setPending({ kind: 'apply' }) }}>
                {t('context.apply')}
              </button>
            </span>
          )}
          {canRewrite && (
            <button
              type="button"
              className={`${bar.control} ${css.editToggle}`}
              role="switch"
              aria-checked={editMode}
              onClick={() => {
                const next = !editMode
                setEditMode(next)
                if (!next) {
                  setDraft(EMPTY_DRAFT)
                  setEditing(null)
                  setInserting(null)
                }
              }}
            >
              <span>{t('context.editMode')}</span>
              <span className={bar.controlTrack} data-on={editMode || undefined} aria-hidden="true">
                <span className={bar.controlThumb} />
              </span>
            </button>
          )}
        </div>
      </div>
      <p className={css.note}>{t('context.note')}</p>
      {error !== null && <p className={css.error} role="alert">{t('context.error', { message: error })}</p>}
      {value === null && error === null && <p className={css.status}>{t('context.loading')}</p>}
      {value !== null && (
        <div className={css.body}>
          {value.request !== undefined && (
            <details className={css.section}>
              <summary>
                <IconChevronRightOutlineRegular size={12} className={css.chevron} />
                {t('context.request')}
              </summary>
              <div className={css.sectionBody}>
                <ContextJson value={value.request} label={t('context.request')} t={t} />
              </div>
            </details>
          )}
          {value.next !== undefined && (
            <details className={css.section}>
              <summary>
                <IconChevronRightOutlineRegular size={12} className={css.chevron} />
                {t('context.nextTools')}
                {promptChanges && <Tag tone="warning">{t('context.promptChanges')}</Tag>}
              </summary>
              <div className={css.sectionBody}>
                {promptChanges && <LongText text={value.next.systemPrompt} className={css.text} t={t} />}
                <ContextJson value={value.next.tools} label={t('context.nextTools')} t={t} />
              </div>
            </details>
          )}
          {shown.length === 0 && rows.length > 0 && <p className={css.status}>{t('context.noMatches')}</p>}
          <ol className={css.messages} aria-label={t('context.messages')}>
            {shown.map(row => (
              <ContextMessageRow
                key={row.message.seq}
                elementRef={(element) => {
                  if (element === null) rowElements.current.delete(row.message.seq)
                  else rowElements.current.set(row.message.seq, element)
                }}
                row={row}
                kind={contextKind(row.message.role)}
                ownOrigin={ownOrigin}
                folded={folded.has(row.message.seq) && editing?.seq !== row.message.seq}
                onToggleFold={() => { setFolded(toggled(folded, row.message.seq)) }}
                turnSize={turns.get(row.message.seq)?.length ?? 0}
                turnFolded={foldedTurns.has(row.message.seq)}
                onToggleTurn={() => { setFoldedTurns(toggled(foldedTurns, row.message.seq)) }}
                foldReasoning={foldReasoning}
                links={links}
                highlighted={highlight?.seq === row.message.seq}
                onJump={jumpTo}
                draftBlocks={draft.replaced.get(row.message.seq)}
                deleted={draft.deleted.has(row.message.seq)}
                inserted={draft.inserted.filter(insert => insert.afterSeq === row.message.seq)}
                reversed={order === 'reversed'}
                editMode={editMode}
                canFork={canFork}
                editing={editing?.seq === row.message.seq ? editing : null}
                onEdit={() => { setEditing({ seq: row.message.seq, blocks: draft.replaced.get(row.message.seq) ?? row.blocks }) }}
                onEditChange={(blocks) => { setEditing({ seq: row.message.seq, blocks }) }}
                onEditSave={stageEdit}
                onEditCancel={() => { setEditing(null) }}
                onDelete={() => { toggleDelete(row.message.seq) }}
                inserting={inserting?.afterSeq === row.message.seq ? inserting.text : null}
                onInsert={() => { setInserting({ afterSeq: row.message.seq, text: '' }) }}
                onInsertChange={(text) => { setInserting({ afterSeq: row.message.seq, text }) }}
                onInsertSave={stageInsert}
                onInsertCancel={() => { setInserting(null) }}
                onRestart={() => { setPending({ kind: 'restart', seq: row.message.seq }) }}
                onFork={() => { forkAt(row.message.seq) }}
                t={t}
              />
            ))}
          </ol>
        </div>
      )}
      <RiskConfirmation
        open={pending !== null}
        title={pending?.kind === 'restart' ? t('context.confirmRestartTitle') : t('context.confirmApplyTitle')}
        description={pending?.kind === 'restart'
          ? t('context.confirmRestart', { seq: String(pending.seq) })
          : t('context.confirmApply')}
        acknowledgeLabel={t('context.acknowledge')}
        cancelLabel={t('context.cancel')}
        closeLabel={t('context.cancel')}
        confirmLabel={pending?.kind === 'restart' ? t('context.restart') : t('context.apply')}
        acknowledged={acknowledged}
        disabled={busy}
        onAcknowledgedChange={setAcknowledged}
        onCancel={() => {
          setPending(null)
          setAcknowledged(false)
        }}
        onConfirm={() => { void commit() }}
      />
    </div>
  )
}

function formatMessageTime(time: number): string {
  return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function ContextMessageRow({
  elementRef, row, kind, ownOrigin, folded, onToggleFold, turnSize, turnFolded, onToggleTurn,
  foldReasoning, links, highlighted, onJump,
  draftBlocks, deleted, inserted, reversed, editMode, canFork, editing, inserting,
  onEdit, onEditChange, onEditSave, onEditCancel, onDelete,
  onInsert, onInsertChange, onInsertSave, onInsertCancel, onRestart, onFork, t,
}: {
  elementRef: (element: HTMLLIElement | null) => void
  row: ContextRow
  kind: ContextKind
  /** Origin of messages produced in the read Session; other attributed origins are tagged. */
  ownOrigin: ContextOrigin
  folded: boolean
  onToggleFold: () => void
  /** Messages in the turn this human prompt starts; zero for other rows. */
  turnSize: number
  turnFolded: boolean
  onToggleTurn: () => void
  foldReasoning: boolean
  links: ReadonlyMap<string, ContextToolLink>
  highlighted: boolean
  onJump: (seq: number) => void
  draftBlocks: readonly ContextBlock[] | undefined
  deleted: boolean
  /** Staged inserts after this message, in model order. */
  inserted: readonly { readonly text: string }[]
  /** Rows show in reversed order, so inserts after this message render above it. */
  reversed: boolean
  editMode: boolean
  canFork: boolean
  editing: Editing | null
  inserting: string | null
  onEdit: () => void
  onEditChange: (blocks: readonly ContextBlock[]) => void
  onEditSave: () => void
  onEditCancel: () => void
  onDelete: () => void
  onInsert: () => void
  onInsertChange: (text: string) => void
  onInsertSave: () => void
  onInsertCancel: () => void
  onRestart: () => void
  onFork: () => void
} & PropsLocale<'trajectory'>) {
  const { message } = row
  const blocks = draftBlocks ?? row.blocks
  const deletable = message.role !== 'system'
  const tag = KIND_TAG[kind]
  const call = message.toolCallId === undefined ? undefined : links.get(message.toolCallId)?.call
  const origin = message.origin
  const results = blocks.flatMap((block) => {
    if (block.kind !== 'tool-call') return []
    const result = links.get(block.id)?.result
    return result === undefined ? [] : [{ id: block.id, name: block.name, result }]
  })
  const insertedRows = (
    <>
      {(reversed ? [...inserted].reverse() : inserted).map((insert, index) => (
        <div key={index} className={css.inserted}>
          <span className={css.meta}>{t('context.insertedUser')}</span>
          <pre className={css.text}>{insert.text}</pre>
        </div>
      ))}
      {inserting !== null && (
        <InlineEditor
          value={inserting}
          label={t('context.insertAfter')}
          onChange={onInsertChange}
          onSave={onInsertSave}
          onCancel={onInsertCancel}
        />
      )}
    </>
  )
  return (
    <li
      ref={elementRef}
      tabIndex={-1}
      className={css.message}
      data-deleted={deleted || undefined}
      data-edited={draftBlocks !== undefined || undefined}
      data-highlighted={highlighted || undefined}
    >
      {reversed && insertedRows}
      <div className={css.messageHeader}>
        <button
          type="button"
          className={css.foldToggle}
          aria-expanded={!folded}
          aria-label={folded ? t('context.unfoldMessage') : t('context.foldMessage')}
          onClick={onToggleFold}
        >
          <IconChevronRightOutlineRegular size={12} className={css.foldChevron} />
        </button>
        <span className={`${ledger.kindTag} ${tag.className}`}>{t(tag.label)}</span>
        <span className={css.meta}>{t('context.seq', { seq: String(message.seq), event: message.event })}</span>
        <time className={css.meta} dateTime={new Date(message.time).toISOString()}>{formatMessageTime(message.time)}</time>
        {origin !== undefined && origin !== ownOrigin && <Tag tone="neutral">{t(ORIGIN_LABEL[origin])}</Tag>}
        {call !== undefined && message.toolCallId !== undefined && (
          <button
            type="button"
            className={css.link}
            aria-label={t('context.toCallLabel', { id: message.toolCallId })}
            onClick={() => { onJump(call) }}
          >
            {t('context.toCall')}
          </button>
        )}
        {results.map(link => (
          <button
            key={link.id}
            type="button"
            className={css.link}
            aria-label={t('context.toResultLabel', { id: link.id })}
            onClick={() => { onJump(link.result) }}
          >
            {t('context.toResult', { name: link.name })}
          </button>
        ))}
        {turnFolded && (
          <button type="button" className={css.link} onClick={onToggleTurn}>
            {t('context.turnFolded', { count: String(turnSize) })}
          </button>
        )}
        {message.projected === true && <Tag tone="info">{t('context.projected')}</Tag>}
        {message.isError === true && <Tag tone="danger">{t('context.toolError')}</Tag>}
        {draftBlocks !== undefined && <Tag tone="warning">{t('context.edited')}</Tag>}
        {deleted && <Tag tone="danger">{t('context.deleted')}</Tag>}
        <span className={css.rowActions}>
          {turnSize > 0 && (
            <button type="button" className={css.rowAction} aria-pressed={turnFolded} onClick={onToggleTurn}>
              {turnFolded ? t('context.unfoldTurn') : t('context.foldTurn')}
            </button>
          )}
          {canFork && (
            <button type="button" className={css.rowAction} onClick={onFork}>
              <IconBranchOutlineRegular size={12} />
              {t('context.fork')}
            </button>
          )}
          {editMode && (
            <>
              <button type="button" className={css.rowAction} onClick={onEdit}>{t('context.edit')}</button>
              {deletable && (
                <button type="button" className={css.rowAction} onClick={onDelete}>
                  {deleted ? t('context.undelete') : t('context.delete')}
                </button>
              )}
              <button type="button" className={css.rowAction} onClick={onInsert}>{t('context.insertAfter')}</button>
              <button type="button" className={css.rowAction} onClick={onRestart}>{t('context.restartHere')}</button>
            </>
          )}
        </span>
      </div>
      {editing === null
        ? folded
          ? <p className={css.foldedPreview}>{blocksText(blocks)}</p>
          : <ContextBlocks blocks={blocks} foldReasoning={foldReasoning} t={t} />
        : <BlockEditor blocks={editing.blocks} onChange={onEditChange} onSave={onEditSave} onCancel={onEditCancel} t={t} />}
      {!reversed && insertedRows}
    </li>
  )
}

function ContextBlocks({ blocks, foldReasoning, t }: {
  blocks: readonly ContextBlock[]
  foldReasoning: boolean
} & PropsLocale<'trajectory'>) {
  return (
    <div className={css.blocks}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'text':
            return <LongText key={index} text={block.text} className={css.text} t={t} />
          case 'reasoning':
            // The fold choice resets each block's own disclosure.
            return <ReasoningBlock key={`${String(index)}:${String(foldReasoning)}`} text={block.text} folded={foldReasoning} t={t} />
          case 'tool-call':
            return (
              <div key={index} className={css.toolCall}>
                <span className={css.meta}>{t('context.toolCall', { name: block.name, id: block.id })}</span>
                <LongText text={block.arguments} className={css.code} t={t} />
              </div>
            )
          case 'other':
            return <ContextJson key={index} value={block.value} label={block.type} t={t} />
        }
      })}
    </div>
  )
}

function BlockEditor({ blocks, onChange, onSave, onCancel, t }: {
  blocks: readonly ContextBlock[]
  onChange: (blocks: readonly ContextBlock[]) => void
  onSave: () => void
  onCancel: () => void
} & PropsLocale<'trajectory'>) {
  const update = (index: number, next: ContextBlock): void => {
    onChange(blocks.map((block, at) => at === index ? next : block))
  }
  return (
    <div className={css.blocks}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'text':
          case 'reasoning':
            return (
              <textarea
                key={index}
                className={css.editor}
                aria-label={block.kind === 'text' ? t('context.editText') : t('context.reasoning')}
                value={block.text}
                onChange={(event) => { update(index, { ...block, text: event.currentTarget.value }) }}
              />
            )
          case 'tool-call':
            return (
              <div key={index} className={css.toolCall}>
                <span className={css.meta}>{t('context.toolCall', { name: block.name, id: block.id })}</span>
                <textarea
                  className={`${css.editor} ${css.codeEditor}`}
                  aria-label={t('context.editArguments')}
                  value={block.arguments}
                  onChange={(event) => { update(index, { ...block, arguments: event.currentTarget.value }) }}
                />
              </div>
            )
          case 'other':
            return <p key={index} className={css.meta}>{t('context.keptBlock', { type: block.type })}</p>
        }
      })}
      <div className={css.editorActions}>
        <Button size="sm" variant="outline" onClick={onCancel}>{t('context.cancel')}</Button>
        <Button size="sm" variant="primary" onClick={onSave}>{t('context.stage')}</Button>
      </div>
    </div>
  )
}

/** One reasoning block; folded thinking shows only a disclosure until opened. */
function ReasoningBlock({ text, folded, t }: { text: string; folded: boolean } & PropsLocale<'trajectory'>) {
  const [open, setOpen] = useState(!folded)
  return (
    <div className={css.toolCall}>
      <button type="button" className={css.reasoningToggle} aria-expanded={open} onClick={() => { setOpen(!open) }}>
        <IconChevronRightOutlineRegular size={12} className={css.foldChevron} />
        {t('context.reasoning')}
      </button>
      {open && <LongText text={text} className={css.reasoning} label={t('context.reasoning')} t={t} />}
    </div>
  )
}

/** One text block, collapsed to its first lines when long. */
function LongText({ text, className, label, t }: {
  text: string
  className: string | undefined
  label?: string
} & PropsLocale<'trajectory'>) {
  const [expanded, setExpanded] = useState(false)
  const preview = previewText(text)
  if (preview === undefined) return <pre className={className} aria-label={label}>{text}</pre>
  return (
    <>
      <pre className={className} aria-label={label}>{expanded ? text : preview}</pre>
      <button type="button" className={css.more} aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
        {expanded ? t('context.showLess') : t('context.showMore')}
      </button>
    </>
  )
}

function ContextJson({ value, label, t }: { value: JsonValue; label: string } & PropsLocale<'trajectory'>) {
  if (typeof value !== 'object' || value === null) return <pre className={css.text}>{JSON.stringify(value)}</pre>
  return <JsonTree data={value} label={label} copyable labels={jsonTreeLabels(t)} />
}
