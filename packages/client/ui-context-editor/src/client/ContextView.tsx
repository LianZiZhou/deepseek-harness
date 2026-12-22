/**
 * Context view: the model context the current agent loop sends — derived
 * history, request header, and next-step prompt preview — with an edit mode
 * that rewrites the Session log in place and an any-message fork. Model or
 * reversed order, type and origin filters, message, turn, and thinking folds,
 * and tool call/result links only arrange the shown rows. Edit mode shares its
 * snapshot, draft, and selection with Chat editing; staged moves preview in
 * place and every change stays keyed by the snapshot's seqs.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Checkbox, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconEditOutlineRegular, IconRefreshOutlineRegular, IconSlidersTwoOutlineRegular, JsonTree, Menu, RiskConfirmation, StateDot, Tag,
  type JsonTreeLabels, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import {
  answerableCalls, blankInsert, blocksText, callResults, canMoveTo, currentBlocks, draftEdits, draftSize, isMovable,
  previewOrder, previewText, shiftTarget,
  type EditBlock, type EditMessage, type EditSnapshot, type InsertKind,
} from './model.ts'
import {
  arrangeContextRows, CONTEXT_KINDS, CONTEXT_ORIGINS, contextKind, contextToolLinks, contextTurns, currentSeqs,
  matchesContextFilter, NO_FILTER, toggled, turnOf,
  type ContextFilter, type ContextKind, type ContextOrder, type ContextOrigin, type ContextToolLink,
} from './context-filter.ts'
import type { ContextEditorSettings } from '../settings.ts'
import {
  BlockEditor, DeleteAction, IconAction, InsertForm, InsertMenu, MoveActions, StagedInserts, type EditorTranslate,
} from './EditorParts.tsx'
import type { ContextEditorKey } from './locales.ts'
import type { ContextEditorStore } from './store.ts'
import { applyDraft, useContextLoader, type ContextEditingRemote } from './use-context-editing.ts'
import bar from './Toolbar.module.css'
import css from './ContextView.module.css'

/** How long a row reached through a tool call/result link stays highlighted. */
const HIGHLIGHT_MS = 1600

/** Values the Context view registration injects. */
export interface ContextViewInjected extends ContextEditingRemote {
  hooks: {
    /** Revision of the Session's loaded event window; a change rereads the context. */
    revision: ObservableSnapshot<number>
    /** Accepted context editor preferences. */
    settings: ObservableSnapshot<ContextEditorSettings>
  }
  /** Fork a new Session after `seq` and open it. */
  forkAt: (seq: number) => void
}

/** Props of the Context view. */
export type ContextViewProps = ConvViewProps
  & PropsStore<ContextEditorStore>
  & InjectFace<ContextViewInjected>
  & PropsLocale<'contextEditor'>

/** Each message type wears the Trajectory ledger's tag color for the same kind of row. */
const KIND_TAG = {
  system: { label: 'kind.system', className: bar.system },
  context: { label: 'kind.context', className: bar.context },
  user: { label: 'kind.user', className: bar.user },
  assistant: { label: 'kind.assistant', className: bar.assistant },
  tool: { label: 'kind.tool', className: bar.tool },
} as const satisfies Record<ContextKind, { label: ContextEditorKey; className: string | undefined }>

const ORDER_LABEL = {
  model: 'orderModel',
  reversed: 'orderReversed',
} as const satisfies Record<ContextOrder, ContextEditorKey>

const ORIGIN_LABEL = {
  main: 'origin.main',
  subagent: 'origin.subagent',
} as const satisfies Record<ContextOrigin, ContextEditorKey>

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

/** Store key of the editors a Context row opens. */
const rowKey = (seq: number): string => `context:${String(seq)}`

/**
 * Localized labels of the JSON trees the view shows.
 * @param t - translate.
 * @returns the labels.
 */
export function jsonTreeLabels(t: EditorTranslate): JsonTreeLabels {
  return {
    copyValue: t('copy.value'),
    copyJson: t('copy.json'),
    copyPath: t('copy.path'),
    copyPrettyJson: t('copy.prettyJson'),
    copyCompactJson: t('copy.compactJson'),
    copied: t('copied'),
    copyFailed: t('copy.failed'),
    collapseNode: t('collapse'),
    expandNode: t('expand'),
    copyButtonTitle: action => t('copy.optionsHint', { action }),
  }
}

/**
 * Render the Context view of one Session.
 * @param props - Session seats, the shared editor store, the context read, rewrite, and fork, and locale.
 * @returns the view.
 */
export function ContextView({
  useSession, useAccess, useStore, actions, useRevision, useSettings, load, rewrite, forkAt, t,
}: ContextViewProps) {
  const running = useSession(snapshot => snapshot.running)
  const revision = useRevision(value => value)
  const policy = useSettings(settings => settings.toolResults)
  const canRewrite = useAccess('session/rewrite')
  const canFork = useAccess('session/fork')
  const state = useStore(current => current)
  const { snapshot, draft, selected, enabled: editMode } = state
  const [acknowledged, setAcknowledged] = useState(false)
  const [order, setOrder] = useState<ContextOrder>('model')
  const [filter, setFilter] = useState<ContextFilter>(NO_FILTER)
  const [foldedState, setFolded] = useState<ReadonlySet<number>>(() => new Set())
  const [foldedTurnsState, setFoldedTurns] = useState<ReadonlySet<number>>(() => new Set())
  const [foldReasoning, setFoldReasoning] = useState(false)
  const [menu, setMenu] = useState<'filter' | 'fold' | null>(null)
  const [highlightState, setHighlight] = useState<Highlight | null>(null)
  const rowElements = useRef(new Map<number, HTMLLIElement>())
  const refresh = useContextLoader({ active: true, revision, state, actions, load })
  const frozen = editMode && draftSize(draft) > 0

  // Staged moves preview in place; filters and folds then arrange the previewed order.
  const messages = useMemo((): readonly EditMessage[] => {
    if (snapshot === null) return []
    return previewOrder(snapshot, draft).flatMap((seq) => {
      const message = snapshot.bySeq[seq]
      /* v8 ignore next -- previewOrder yields only snapshot seqs. */
      return message === undefined ? [] : [message]
    })
  }, [snapshot, draft])
  const seqs = useMemo(() => new Set(messages.map(message => message.seq)), [messages])
  const insertedAfter = useMemo(
    () => new Set(draft.inserted.filter(insert => insert.message.kind === 'user').map(insert => insert.afterSeq)),
    [draft.inserted],
  )
  const turns = useMemo(() => contextTurns(messages, insertedAfter), [messages, insertedAfter])
  const links = useMemo(() => contextToolLinks(snapshot?.messages ?? []), [snapshot])
  // View state addresses seqs; seqs missing from the current snapshot (a pruned or replaced message) drop out.
  const folded = useMemo(() => currentSeqs(foldedState, seqs), [foldedState, seqs])
  const foldedTurns = useMemo(() => currentSeqs(foldedTurnsState, new Set(turns.keys())), [foldedTurnsState, turns])
  const highlight = highlightState !== null && seqs.has(highlightState.seq) ? highlightState : null
  const ownOrigin: ContextOrigin = snapshot?.value.origin === 'subagent' ? 'subagent' : 'main'
  const shown = useMemo(
    () => arrangeContextRows(messages, turns, { order, filter, foldedTurns }),
    [messages, turns, order, filter, foldedTurns],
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
  const jumpTo = useCallback((seq: number): void => {
    const target = snapshot?.bySeq[seq]
    /* v8 ignore if -- tool links name only messages of the loaded snapshot. */
    if (target === undefined) return
    if (folded.has(seq)) setFolded(toggled(folded, seq))
    const head = turnOf(turns, seq)
    if (head !== undefined && foldedTurns.has(head)) setFoldedTurns(toggled(foldedTurns, head))
    if (!matchesContextFilter(target, filter)) setFilter(NO_FILTER)
    setHighlight(previous => ({ seq, nonce: (previous?.nonce ?? 0) + 1 }))
  }, [snapshot, folded, turns, foldedTurns, filter])
  const toggleFold = useCallback((seq: number): void => { setFolded(previous => toggled(previous, seq)) }, [])
  const toggleTurn = useCallback((seq: number): void => { setFoldedTurns(previous => toggled(previous, seq)) }, [])
  const registerRow = useCallback((seq: number, element: HTMLLIElement | null): void => {
    if (element === null) rowElements.current.delete(seq)
    else rowElements.current.set(seq, element)
  }, [])
  const closeMenu = useCallback((): void => { setMenu(null) }, [])

  const seqsOfKind = useCallback(
    (kind: ContextKind): number[] => messages.filter(message => contextKind(message.role) === kind).map(message => message.seq),
    [messages],
  )
  const kindFolded = useCallback((kind: ContextKind): boolean => {
    const ofKind = seqsOfKind(kind)
    return ofKind.length > 0 && ofKind.every(seq => folded.has(seq))
  }, [seqsOfKind, folded])

  const filterItems: MenuEntry[] = [
    { type: 'label', id: 'label:kinds', text: t('filterKinds') },
    ...CONTEXT_KINDS.map(kind => ({ id: kindId(kind), label: t(KIND_TAG[kind].label) })),
    { type: 'separator', id: 'separator:origins' },
    { type: 'label', id: 'label:origins', text: t('filterOrigins') },
    ...CONTEXT_ORIGINS.map(origin => ({ id: originId(origin), label: t(ORIGIN_LABEL[origin]) })),
  ]
  const selectFilter = useCallback((id: string): void => {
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
    /* v8 ignore else -- the menu offers only kind, origin, and clear items. */
    if (origin !== undefined) setFilter({ ...filter, origins: toggled(filter.origins, origin) })
  }, [filter])

  const foldItems: MenuEntry[] = [
    { id: FOLD_ALL, label: t('foldAll') },
    { id: UNFOLD_ALL, label: t('unfoldAll') },
    { type: 'separator', id: 'separator:kinds' },
    { type: 'label', id: 'label:fold-kinds', text: t('foldByKind') },
    ...CONTEXT_KINDS.map(kind => ({ id: kindId(kind), label: t(KIND_TAG[kind].label) })),
    { type: 'separator', id: 'separator:reasoning' },
    { id: FOLD_REASONING, label: t('foldReasoning') },
  ]
  const selectFold = useCallback((id: string): void => {
    if (id === FOLD_ALL) {
      setFolded(new Set(messages.map(message => message.seq)))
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
    /* v8 ignore if -- the menu offers only fold commands and kind items. */
    if (kind === undefined) return
    const ofKind = seqsOfKind(kind)
    const next = new Set(folded)
    if (kindFolded(kind)) for (const seq of ofKind) next.delete(seq)
    else for (const seq of ofKind) next.add(seq)
    setFolded(next)
  }, [messages, foldReasoning, seqsOfKind, kindFolded, folded])
  const value = snapshot?.value
  const systemNow = messages.find(message => message.role === 'system')
  const nextPrompt = value?.next?.systemPrompt
  const promptChanges = nextPrompt !== undefined && nextPrompt !== (systemNow === undefined ? '' : blocksText(systemNow.blocks))
  const staged = draftSize(draft)
  const labels = useMemo(() => jsonTreeLabels(t), [t])

  const commit = useCallback((): void => {
    void applyDraft(state, actions, rewrite, running).then(() => {
      setAcknowledged(false)
      // An applied rewrite renumbers later events, so seq-keyed view state would land on other messages.
      setFolded(new Set())
      setFoldedTurns(new Set())
      setHighlight(null)
    })
  }, [state, actions, rewrite, running])
  const cancelConfirm = useCallback((): void => {
    actions.setConfirm(null)
    setAcknowledged(false)
  }, [actions])
  const moveSelected = useCallback((delta: -1 | 1): void => { actions.shift(selected, delta) }, [actions, selected])
  const deleteSelected = useCallback(
    (withResults: boolean): void => { actions.deleteMessages(selected, withResults) },
    [actions, selected],
  )
  const rowProps: Omit<ContextRowShared, 'snapshot'> = {
    state, editMode, order, actions, policy, canFork, forkAt, ownOrigin, folded, foldedTurns, turns, links,
    highlightSeq: highlight?.seq, foldReasoning, labels, registerRow, toggleFold, toggleTurn, jumpTo, t,
  }

  return (
    <div className={css.root} data-context-view data-conversation-composer-overlay="">
      <div className={bar.root}>
        <div className={bar.inner} role="toolbar" aria-label={t('toolbar')}>
          <div className={bar.actions}>
            <button type="button" className={bar.action} disabled={frozen} onClick={refresh}>
              <IconRefreshOutlineRegular size={12} />
              {t('refresh')}
            </button>
            {snapshot !== null && <span className={css.cursor}>{t('cursor', { seq: String(snapshot.cursor) })}</span>}
            <button
              type="button"
              className={bar.action}
              aria-label={t('orderBy', { order: t(ORDER_LABEL[order]) })}
              title={t('order')}
              onClick={() => { setOrder(order === 'model' ? 'reversed' : 'model') }}
            >
              <span className={bar.actionIcon} aria-hidden="true">{order === 'model' ? '↓' : '↑'}</span>
              {t(ORDER_LABEL[order])}
            </button>
            <Menu
              open={menu === 'filter'}
              onClose={closeMenu}
              portal
              autoFocus
              selectedIds={[...[...filter.kinds].map(kindId), ...[...filter.origins].map(originId)]}
              items={filterItems}
              {...filterCount > 0 ? { footer: [{ id: CLEAR_FILTER, label: t('filterClear') }] } : {}}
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
                  {filterCount === 0 ? t('filter') : t('filterCount', { count: String(filterCount) })}
                </button>
              )}
            />
            <Menu
              open={menu === 'fold'}
              onClose={closeMenu}
              portal
              autoFocus
              selectedIds={[...CONTEXT_KINDS.filter(kindFolded).map(kindId), ...foldReasoning ? [FOLD_REASONING] : []]}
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
                  {t('fold')}
                  <IconChevronDownOutlineRegular size={12} />
                </button>
              )}
            />
          </div>
          <span className={css.spacer} />
          {editMode && snapshot !== null && selected.length > 0 && (
            <span className={css.staged} role="group" aria-label={t('selectionActions')}>
              <span className={css.selectedCount}>{t('selected', { count: String(selected.length) })}</span>
              <MoveActions
                canUp={shiftTarget(snapshot, draft, selected, -1) !== undefined}
                canDown={shiftTarget(snapshot, draft, selected, 1) !== undefined}
                onMove={moveSelected}
                t={t}
              />
              <DeleteAction
                label={t('deleteSelected')}
                results={callResults(snapshot, draft, selected).length}
                policy={policy}
                onDelete={deleteSelected}
                t={t}
              />
              <button type="button" className={bar.action} onClick={() => { actions.select([]) }}>{t('clearSelection')}</button>
            </span>
          )}
          {editMode && staged > 0 && (
            <span className={css.staged}>
              <span className={css.stagedCount}>{t('staged', { count: String(staged) })}</span>
              <button type="button" className={bar.action} onClick={() => { actions.discard() }}>{t('discard')}</button>
              <button
                type="button"
                className={css.applyAction}
                disabled={state.busy || draftEdits(draft).length === 0}
                onClick={() => { actions.setConfirm({ kind: 'apply' }) }}
              >
                {t('apply')}
              </button>
            </span>
          )}
          {canRewrite && (
            <button
              type="button"
              className={bar.control}
              role="switch"
              aria-checked={editMode}
              onClick={() => { actions.setEnabled(!editMode) }}
            >
              <span>{t('mode')}</span>
              <span className={bar.controlTrack} data-on={editMode || undefined} aria-hidden="true">
                <span className={bar.controlThumb} />
              </span>
            </button>
          )}
        </div>
      </div>
      <p className={css.note}>{t('note')}</p>
      {state.error !== null && <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      {snapshot === null && state.error === null && (
        <div className={css.loading} role="status" aria-label={t('loadingContext')}><StateDot state="ongoing" /></div>
      )}
      {snapshot !== null && value !== undefined && (
        <div className={css.body}>
          {value.request !== undefined && (
            <details className={css.section}>
              <summary>
                <IconChevronRightOutlineRegular size={12} className={css.chevron} />
                {t('request')}
              </summary>
              <div className={css.sectionBody}>
                <ContextJson value={value.request} label={t('request')} labels={labels} />
              </div>
            </details>
          )}
          {value.next !== undefined && (
            <details className={css.section}>
              <summary>
                <IconChevronRightOutlineRegular size={12} className={css.chevron} />
                {t('nextTools')}
                {promptChanges && <Tag tone="warning">{t('promptChanges')}</Tag>}
              </summary>
              <div className={css.sectionBody}>
                {promptChanges && <LongText text={value.next.systemPrompt} className={css.text} t={t} />}
                <ContextJson value={value.next.tools} label={t('nextTools')} labels={labels} />
              </div>
            </details>
          )}
          {shown.length === 0 && messages.length > 0 && <p className={css.status}>{t('noMatches')}</p>}
          <ol className={css.messages} aria-label={t('messages')}>
            {shown.map(message => (
              <ContextRow key={message.seq} message={message} snapshot={snapshot} {...rowProps} />
            ))}
          </ol>
        </div>
      )}
      <RiskConfirmation
        open={state.confirm !== null}
        title={state.confirm?.kind === 'restart' ? t('confirm.restartTitle') : t('confirm.applyTitle')}
        description={state.confirm?.kind === 'restart'
          ? t('confirm.restart', { seq: String(state.confirm.seq) })
          : t('confirm.apply')}
        acknowledgeLabel={t('confirm.acknowledge')}
        cancelLabel={t('cancel')}
        closeLabel={t('cancel')}
        confirmLabel={state.confirm?.kind === 'restart' ? t('restart') : t('apply')}
        acknowledged={acknowledged}
        disabled={state.busy}
        onAcknowledgedChange={setAcknowledged}
        onCancel={cancelConfirm}
        onConfirm={commit}
      />
    </div>
  )
}

/** Values every Context view row shares. */
interface ContextRowShared {
  state: ContextViewProps['useStore'] extends (select: (state: infer S) => unknown) => unknown ? S : never
  snapshot: EditSnapshot
  editMode: boolean
  order: ContextOrder
  actions: ContextViewProps['actions']
  policy: ContextEditorSettings['toolResults']
  canFork: boolean
  forkAt: (seq: number) => void
  ownOrigin: ContextOrigin
  folded: ReadonlySet<number>
  foldedTurns: ReadonlySet<number>
  turns: ReadonlyMap<number, readonly number[]>
  links: ReadonlyMap<string, ContextToolLink>
  highlightSeq: number | undefined
  foldReasoning: boolean
  labels: JsonTreeLabels
  registerRow: (seq: number, element: HTMLLIElement | null) => void
  toggleFold: (seq: number) => void
  toggleTurn: (seq: number) => void
  jumpTo: (seq: number) => void
  t: EditorTranslate
}

/** One context message row with its edit actions, editor, and staged inserts. */
function ContextRow({
  message, state, snapshot, editMode, order, actions, policy, canFork, forkAt, ownOrigin, folded, foldedTurns, turns,
  links, highlightSeq, foldReasoning, labels, registerRow, toggleFold, toggleTurn, jumpTo, t,
}: ContextRowShared & { message: EditMessage }) {
  const seq = message.seq
  const key = rowKey(seq)
  const { draft, selected } = state
  const deleted = draft.deleted.includes(seq)
  const movable = editMode && isMovable(snapshot, message) && !deleted
  const editor = state.editor?.key === key ? state.editor : null
  const inserting = state.inserting?.key === key ? state.inserting : null
  const inserts = draft.inserted.filter(insert => insert.afterSeq === seq)
  const insertRows = (
    <>
      <StagedInserts
        inserts={order === 'reversed' ? [...inserts].reverse() : inserts}
        onRemove={actions.removeInsert}
        t={t}
      />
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
  const placeable = movable && selected.length > 0 && !selected.includes(seq)
  const highlighted = highlightSeq === seq
  const toggleSelected = useCallback((): void => { actions.toggleSelected(seq) }, [actions, seq])
  const edit = useCallback((): void => { actions.openEditor(key, [seq]) }, [actions, key, seq])
  const move = useCallback((delta: -1 | 1): void => { actions.shift([seq], delta) }, [actions, seq])
  const remove = useCallback((withResults: boolean): void => { actions.deleteMessages([seq], withResults) }, [actions, seq])
  const pick = useCallback((kind: InsertKind): void => {
    const open = answerableCalls(snapshot, draft).find(call => call.open)
    actions.startInsert(key, seq, blankInsert(kind, open?.id))
  }, [actions, draft, key, seq, snapshot])
  return (
    <li
      ref={(element) => { registerRow(seq, element) }}
      tabIndex={-1}
      className={css.message}
      data-edit-mode={editMode || undefined}
      data-deleted={deleted || undefined}
      data-edited={draft.replaced[seq] !== undefined || undefined}
      data-selected={selected.includes(seq) || undefined}
      data-highlighted={highlighted || undefined}
    >
      {order === 'reversed' && insertRows}
      <ContextMessageHeader
        message={message}
        ownOrigin={ownOrigin}
        folded={folded.has(seq) && editor === null}
        onToggleFold={toggleFold}
        turnSize={turns.get(seq)?.length ?? 0}
        turnFolded={foldedTurns.has(seq)}
        onToggleTurn={toggleTurn}
        links={links}
        blocks={currentBlocks(snapshot, draft, seq)}
        onJump={jumpTo}
        edited={draft.replaced[seq] !== undefined}
        deleted={deleted}
        moved={draft.moved.some(move => move.seq === seq)}
        t={t}
      >
        {editMode && movable && (
          <Checkbox
            label={t('select')}
            className={css.select}
            checked={selected.includes(seq)}
            onChange={toggleSelected}
          />
        )}
        {canFork && (
          <button type="button" className={css.rowAction} onClick={() => { forkAt(seq) }}>
            <IconBranchOutlineRegular size={12} />
            {t('fork')}
          </button>
        )}
        {editMode && (
          <>
            {placeable && (
              <>
                <button
                  type="button"
                  className={css.rowAction}
                  disabled={!canMoveTo(snapshot, draft, selected, seq)}
                  onClick={() => { actions.moveTo(selected, seq, 'before') }}
                >
                  {t('placeBefore')}
                </button>
                <button
                  type="button"
                  className={css.rowAction}
                  disabled={!canMoveTo(snapshot, draft, selected, seq)}
                  onClick={() => { actions.moveTo(selected, seq, 'after') }}
                >
                  {t('placeAfter')}
                </button>
              </>
            )}
            {!deleted && (
              <IconAction label={t('edit')} value={undefined} onAction={edit}>
                <IconEditOutlineRegular size={14} />
              </IconAction>
            )}
            {movable && (
              <MoveActions
                canUp={shiftTarget(snapshot, draft, [seq], -1) !== undefined}
                canDown={shiftTarget(snapshot, draft, [seq], 1) !== undefined}
                onMove={move}
                t={t}
              />
            )}
            <InsertMenu
              label={t('insertAfter')}
              onPick={pick}
              t={t}
            />
            {movable && (
              <DeleteAction
                label={t('delete')}
                results={callResults(snapshot, draft, [seq]).length}
                policy={policy}
                onDelete={remove}
                t={t}
              />
            )}
            {(deleted || draft.replaced[seq] !== undefined || draft.moved.some(move => move.seq === seq)) && (
              <button type="button" className={css.rowAction} onClick={() => { actions.restore([seq]) }}>
                {t('restore')}
              </button>
            )}
            <button type="button" className={css.rowAction} onClick={() => { actions.setConfirm({ kind: 'restart', seq }) }}>
              {t('restartHere')}
            </button>
          </>
        )}
      </ContextMessageHeader>
      {editor === null
        ? folded.has(seq)
          ? <p className={css.foldedPreview}>{blocksText(currentBlocks(snapshot, draft, seq))}</p>
          : <ContextBlocks blocks={currentBlocks(snapshot, draft, seq)} foldReasoning={foldReasoning} labels={labels} t={t} />
        : (
          <BlockEditor
            editor={editor}
            onChange={actions.changeEditor}
            onStage={actions.stageEditor}
            onCancel={actions.closeEditor}
            t={t}
          />
        )}
      {order === 'model' && insertRows}
    </li>
  )
}

function formatMessageTime(time: number): string {
  return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function ContextMessageHeader({
  message, ownOrigin, folded, onToggleFold, turnSize, turnFolded, onToggleTurn, links, blocks, onJump,
  edited, deleted, moved, children, t,
}: {
  message: EditMessage
  /** Origin of messages produced in the read Session; other attributed origins are tagged. */
  ownOrigin: ContextOrigin
  folded: boolean
  onToggleFold: (seq: number) => void
  /** Messages in the turn this human prompt starts; zero for other rows. */
  turnSize: number
  turnFolded: boolean
  onToggleTurn: (seq: number) => void
  links: ReadonlyMap<string, ContextToolLink>
  /** The message's staged or logged blocks. */
  blocks: readonly EditBlock[]
  onJump: (seq: number) => void
  edited: boolean
  deleted: boolean
  moved: boolean
  /** Row actions after the turn fold toggle. */
  children: ReactNode
  t: EditorTranslate
}) {
  const tag = KIND_TAG[contextKind(message.role)]
  const call = message.toolCallId === undefined ? undefined : links.get(message.toolCallId)?.call
  const origin = message.origin
  const results = blocks.flatMap((block) => {
    if (block.kind !== 'tool-call') return []
    const result = links.get(block.id)?.result
    return result === undefined ? [] : [{ id: block.id, name: block.name, result }]
  })
  return (
    <div className={css.messageHeader}>
      <button
        type="button"
        className={css.foldToggle}
        aria-expanded={!folded}
        aria-label={folded ? t('unfoldMessage') : t('foldMessage')}
        onClick={() => { onToggleFold(message.seq) }}
      >
        <IconChevronRightOutlineRegular size={12} className={css.foldChevron} />
      </button>
      <span className={`${bar.kindTag} ${tag.className}`}>{t(tag.label)}</span>
      <span className={css.meta}>{t('seq', { seq: String(message.seq), event: message.event })}</span>
      <time className={css.meta} dateTime={new Date(message.time).toISOString()}>{formatMessageTime(message.time)}</time>
      {origin !== undefined && origin !== ownOrigin && <Tag tone="neutral">{t(ORIGIN_LABEL[origin])}</Tag>}
      {call !== undefined && message.toolCallId !== undefined && (
        <button
          type="button"
          className={css.link}
          aria-label={t('toCallLabel', { id: message.toolCallId })}
          onClick={() => { onJump(call) }}
        >
          {t('toCall')}
        </button>
      )}
      {results.map(link => (
        <button
          key={link.id}
          type="button"
          className={css.link}
          aria-label={t('toResultLabel', { id: link.id })}
          onClick={() => { onJump(link.result) }}
        >
          {t('toResult', { name: link.name })}
        </button>
      ))}
      {turnFolded && (
        <button type="button" className={css.link} onClick={() => { onToggleTurn(message.seq) }}>
          {t('turnFolded', { count: String(turnSize) })}
        </button>
      )}
      {message.projected === true && <Tag tone="info">{t('tag.projected')}</Tag>}
      {message.isError === true && <Tag tone="danger">{t('tag.toolError')}</Tag>}
      {edited && <Tag tone="warning">{t('tag.edited')}</Tag>}
      {moved && <Tag tone="info">{t('tag.moved')}</Tag>}
      {deleted && <Tag tone="danger">{t('tag.deleted')}</Tag>}
      <span className={css.rowActions}>
        {turnSize > 0 && (
          <button type="button" className={css.rowAction} aria-pressed={turnFolded} onClick={() => { onToggleTurn(message.seq) }}>
            {turnFolded ? t('unfoldTurn') : t('foldTurn')}
          </button>
        )}
        {children}
      </span>
    </div>
  )
}

function ContextBlocks({ blocks, foldReasoning, labels, t }: {
  blocks: readonly EditBlock[]
  foldReasoning: boolean
  labels: JsonTreeLabels
  t: EditorTranslate
}) {
  return (
    <div className={css.blocks}>
      {blocks.map((block) => {
        switch (block.kind) {
          case 'text':
            return <LongText key={block.index} text={block.text} className={css.text} t={t} />
          case 'reasoning':
            // The fold choice resets each block's own disclosure.
            return <ReasoningBlock key={`${String(block.index)}:${String(foldReasoning)}`} text={block.text} folded={foldReasoning} t={t} />
          case 'tool-call':
            return (
              <div key={block.index} className={css.toolCall}>
                <span className={css.meta}>{t('toolCall', { name: block.name, id: block.id })}</span>
                <LongText text={block.arguments} className={css.code} t={t} />
              </div>
            )
          case 'other':
            return <ContextJson key={block.index} value={block.value} label={block.type} labels={labels} />
        }
      })}
    </div>
  )
}

/** One reasoning block; folded thinking shows only a disclosure until opened. */
function ReasoningBlock({ text, folded, t }: { text: string; folded: boolean; t: EditorTranslate }) {
  const [open, setOpen] = useState(!folded)
  return (
    <div className={css.toolCall}>
      <button type="button" className={css.reasoningToggle} aria-expanded={open} onClick={() => { setOpen(!open) }}>
        <IconChevronRightOutlineRegular size={12} className={css.foldChevron} />
        {t('block.reasoning')}
      </button>
      {open && <LongText text={text} className={css.reasoning} label={t('block.reasoning')} t={t} />}
    </div>
  )
}

/** One text block, collapsed to its first lines when long. */
function LongText({ text, className, label, t }: {
  text: string
  className: string | undefined
  label?: string
  t: EditorTranslate
}) {
  const [expanded, setExpanded] = useState(false)
  const preview = previewText(text)
  if (preview === undefined) return <pre className={className} aria-label={label}>{text}</pre>
  return (
    <>
      <pre className={className} aria-label={label}>{expanded ? text : preview}</pre>
      <button type="button" className={css.more} aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
        {expanded ? t('showLess') : t('showMore')}
      </button>
    </>
  )
}

function ContextJson({ value, label, labels }: { value: JsonValue; label: string; labels: JsonTreeLabels }) {
  if (typeof value !== 'object' || value === null) return <pre className={css.text}>{JSON.stringify(value)}</pre>
  return <JsonTree data={value} label={label} copyable labels={labels} />
}
