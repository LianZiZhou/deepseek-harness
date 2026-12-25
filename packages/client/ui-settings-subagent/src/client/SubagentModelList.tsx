/**
 * The models agents may choose, as one tree: search, filters, and grouping over it, and bulk steps that edit the card's
 * draft. A checkbox is the setting itself, so there is no separate selection mode.
 */

import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react'
import {
  ActionMenu, Button, Checkbox, ChoiceMenu, FailureNotice, GlyphButton, IconChevronsUpDownOutlineRegular, IconKeyboardOutlineRegular,
  IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, Input, isBehindModal, PageRowsSkeleton, SegmentedControl, ShortcutKeys, Tooltip,
  useRetryNotice, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { GroupHeader, ModelRow } from './SubagentModelRows.tsx'
import {
  groupModels, invertModels, isNarrowed, listItems, matchModels, modelsBetween, selectionState, selectModels, startsFolded,
  type ModelListBasis, type ModelListConditions, type ModelListFacet, type ModelListGroup, type ModelListGrouping, type ModelListItem,
  type ModelListScope,
} from './model-list.ts'
import type {
  SubagentModelCandidate, SubagentModelSelectionCardFace, SubagentModelSelectionCardState,
} from './subagent-model-selection-card-controller.ts'
import css from './SubagentModelList.module.css'

/** Plain state and actions supplied by the model-selection fields. */
export type SubagentModelListProps = PropsLocale<'settings.subagent'>
  & Pick<SubagentModelSelectionCardFace, 'selectModels' | 'retryCatalog'>
  & { readonly state: SubagentModelSelectionCardState }

/** Models up to which the list shows no search, filters, or grouping. */
const PLAIN_UP_TO = 4
const SKELETON_ROWS = 4

const EVERY_MODEL: ModelListConditions = { query: '', scope: 'all', facets: new Set() }
const FACETS: readonly ModelListFacet[] = ['reasoning', 'images', 'changed']
const TYPING = 'input:not([type=checkbox]), textarea, select, [contenteditable=true], [role=menu], [role=dialog]'

/** The line a range starts from, and the selection that range is computed on, so a shorter range gives models back. */
interface Anchor {
  readonly id: string
  readonly include: boolean
  readonly base: ReadonlySet<string>
  /** The line the range reaches now. */
  readonly end: string
  readonly extended: boolean
}

/** Steps taken on one draft. */
interface Steps {
  readonly generation: number
  /** Selections before each step, for undo. */
  readonly undo: readonly ReadonlySet<string>[]
  readonly anchor: Anchor | undefined
}

/** Key caps of the platform's command and Shift keys. */
function modifierKeys(): { readonly command: string; readonly shift: string } {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? { command: '⌘', shift: '⇧' } : { command: 'Ctrl', shift: 'Shift' }
}

/** The list item an event happened on, unless it happened on a control inside the item. */
function itemIdOf(event: MouseEvent): string | undefined {
  if (!(event.target instanceof Element) || event.target.closest('button') !== null) return undefined
  return event.target.closest<HTMLElement>('[role=treeitem]')?.dataset.item
}

/**
 * Render the models agents may choose.
 * @param props - the card state, its locale, and the actions that stage a selection and reload the catalog.
 * @returns the toolbar, the bulk row, and the tree, or the state that stands in for them.
 */
export function SubagentModelList({ state, t, selectModels: stage, retryCatalog }: SubagentModelListProps): ReactNode {
  const { candidates, selectedKeys, savedKeys, draftGeneration } = state
  const locked = !state.writable || state.saving
  const [conditions, setConditions] = useState(EVERY_MODEL)
  const [grouping, setGrouping] = useState<ModelListGrouping>('provider')
  const [basis, setBasis] = useState<ModelListBasis>({ selected: selectedKeys, saved: savedKeys })
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map())
  // A search or filter opens every group; folds made on its result go away with it.
  const [resultFolds, setResultFolds] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [steps, setSteps] = useState<Steps>({ generation: draftGeneration, undo: [], anchor: undefined })
  const [current, setCurrent] = useState<string>()
  const [reach, setReach] = useState<string>()
  const [taught, setTaught] = useState(false)
  const tree = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const moveFocus = useRef(false)

  if (steps.generation !== draftGeneration) {
    setSteps({ generation: draftGeneration, undo: [], anchor: undefined })
    setBasis({ selected: selectedKeys, saved: savedKeys })
  }

  const index = useMemo(() => new TextSearchIndex(candidates, model => ({
    fuzzy: [model.modelName, model.model, model.providerName, model.vendor], substring: [model.description],
  })), [candidates])
  const narrowed = isNarrowed(conditions)
  // Ticking a model leaves the result alone: a row cleared under "selected" stays until the conditions change.
  const result = useMemo(() => matchModels(index, conditions, basis), [index, conditions, basis])
  const { catalogFailures, catalogLoaded } = state
  const groups = useMemo(
    () => groupModels(result, { candidates, catalogFailures, catalogLoaded }, grouping, {
      narrowed, unknownVendor: t('subagentModelListUnknownVendor'), stale: t('subagentModelSelectionUnavailableGroup'),
    }),
    [result, candidates, catalogFailures, catalogLoaded, grouping, narrowed, t],
  )
  const folded = useCallback((group: ModelListGroup): boolean => narrowed
    ? resultFolds.get(group.id) ?? false
    : folds.get(group.id) ?? startsFolded(group, candidates.length), [narrowed, resultFolds, folds, candidates.length])
  const items = useMemo(() => listItems(groups, folded), [groups, folded])
  const anchor = steps.anchor !== undefined && items.some(item => item.id === steps.anchor?.id) ? steps.anchor : undefined
  const tabStop = items.some(item => item.id === current) ? current : items[0]?.id
  const reached = useMemo(() => {
    if (reach === undefined || anchor === undefined || locked) return new Set<string>()
    const ends = [items.findIndex(item => item.id === anchor.id), items.findIndex(item => item.id === reach)]
    return new Set(items.slice(Math.min(...ends), Math.max(...ends) + 1).map(item => item.id))
  }, [reach, anchor, locked, items])

  useLayoutEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    const line = tree.current?.querySelector<HTMLElement>('[role=treeitem][tabindex="0"]')
    line?.focus({ preventScroll: true })
    line?.scrollIntoView({ block: 'nearest' })
  })
  useEffect(() => {
    const listen = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      if (search.current === null || isBehindModal(search.current)) return
      if (event.target instanceof Element && event.target.closest(TYPING) !== null) return
      event.preventDefault()
      search.current.focus()
    }
    document.addEventListener('keydown', listen)
    return () => { document.removeEventListener('keydown', listen) }
  }, [])

  const goTo = useCallback((id: string | undefined): void => {
    if (id === undefined) return
    moveFocus.current = true
    setCurrent(id)
  }, [])
  const narrow = useCallback((next: Partial<ModelListConditions>): void => {
    setConditions(previous => ({ ...previous, ...next }))
    setBasis({ selected: selectedKeys, saved: savedKeys })
    setResultFolds(new Map())
    setSteps(previous => ({ ...previous, anchor: undefined }))
  }, [selectedKeys, savedKeys])
  const fold = useCallback((changed: readonly ModelListGroup[], closed: boolean): void => {
    const change = (previous: ReadonlyMap<string, boolean>): ReadonlyMap<string, boolean> =>
      new Map([...previous, ...changed.map(group => [group.id, closed] as const)])
    if (narrowed) setResultFolds(change)
    else setFolds(change)
  }, [narrowed])

  /** Stage a selection as one step that undo takes back; a range that only moves its end stays the same step. */
  const step = useCallback((next: ReadonlySet<string>, start?: Anchor, same = false): void => {
    setSteps(previous => ({ ...previous, anchor: start, undo: same ? previous.undo : [...previous.undo, selectedKeys] }))
    stage(next)
  }, [selectedKeys, stage])
  const toggle = useCallback((item: ModelListItem): void => {
    const models = item.model === undefined ? item.group.models : [item.model]
    if (locked || models.length === 0) return
    const include = selectionState(models, selectedKeys) !== 'all'
    const next = selectModels(selectedKeys, models, include)
    step(next, { id: item.id, include, base: next, end: item.id, extended: false })
  }, [locked, selectedKeys, step])
  const extend = useCallback((from: Anchor, to: string): void => {
    if (locked) return
    const next = selectModels(from.base, modelsBetween(items, from.id, to), from.include)
    step(next, { ...from, end: to, extended: true }, from.extended)
    setTaught(true)
  }, [locked, items, step])
  const change = useCallback((next: ReadonlySet<string>): void => { if (!locked) step(next) }, [locked, step])
  const whole = selectionState(result, selectedKeys)
  const toggleAll = useCallback((): void => {
    change(selectModels(selectedKeys, result, whole !== 'all'))
  }, [change, selectedKeys, result, whole])
  const invert = useCallback((): void => { change(invertModels(selectedKeys, result)) }, [change, selectedKeys, result])
  const clear = useCallback((): void => { change(selectModels(selectedKeys, result, false)) }, [change, selectedKeys, result])
  const undo = useCallback((): void => {
    const last = steps.undo.at(-1)
    if (locked || last === undefined) return
    setSteps(previous => ({ ...previous, anchor: undefined, undo: previous.undo.slice(0, -1) }))
    stage(last)
  }, [steps.undo, locked, stage])

  const click = useCallback((event: MouseEvent<HTMLDivElement>): void => {
    const id = itemIdOf(event)
    const item = items.find(entry => entry.id === id)
    if (item === undefined) return
    const onCheckbox = event.target instanceof Element && event.target.closest('[data-check]') !== null
    if (event.shiftKey && anchor !== undefined) extend(anchor, item.id)
    else if (item.model === undefined && !event.shiftKey && !onCheckbox) fold([item.group], !folded(item.group))
    else toggle(item)
    goTo(item.id)
  }, [items, anchor, extend, fold, folded, toggle, goTo])
  const point = useCallback((event: MouseEvent<HTMLDivElement>): void => {
    setReach(event.shiftKey ? itemIdOf(event) : undefined)
  }, [])
  const leave = useCallback((): void => { setReach(undefined) }, [])

  const press = useCallback((event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || !(event.target instanceof Element) || event.target.getAttribute('role') !== 'treeitem') return
    const at = items.findIndex(item => item.id === tabStop)
    const item = items[at]
    if (item === undefined) return
    const actions = { toggleAll, invert, undo, toggle, extend, fold, goTo }
    const action = keyAction({ event, items, at, item, anchor, folded, selectedKeys, locked, actions })
    if (action === undefined) return
    event.preventDefault()
    action()
  }, [items, tabStop, anchor, folded, selectedKeys, locked, toggleAll, invert, undo, toggle, extend, fold, goTo])
  const searchKeys = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && conditions.query !== '') {
      event.stopPropagation()
      narrow({ query: '' })
    } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault()
      goTo(items.find(item => item.model !== undefined)?.id)
    }
  }, [conditions.query, narrow, goTo, items])

  const notice = useRetryNotice(
    state.catalogStatus === 'error' ? t('subagentModelSelectionLoadFailed') : undefined, state.catalogStatus === 'loading', retryCatalog,
  )
  const showAll = useCallback((): void => { narrow(EVERY_MODEL) }, [narrow])
  const { message, ...retry } = notice
  const failure = message === undefined ? null
    : <FailureNotice message={message} retryLabel={t('subagentModelSelectionRetry')} role="status" {...retry} />
  if (!catalogLoaded && state.catalogStatus !== 'error' && message === undefined) {
    return <PageRowsSkeleton label={t('subagentModelSelectionLoading')} rows={SKELETON_ROWS} />
  }
  if (candidates.length === 0 && catalogFailures.length === 0) {
    return failure ?? <p className={css.notice}>{t('subagentModelSelectionEmpty')}</p>
  }
  const selectedResults = result.filter(model => selectedKeys.has(model.key)).length
  const found = narrowed && result.length > 0
  const teach = !taught && anchor !== undefined && !anchor.extended && items.length > 2
  const row = (group: ModelListGroup, model: SubagentModelCandidate, several: boolean): ReactNode => (
    <ModelRow key={model.key} model={model} checked={selectedKeys.has(model.key)} isDefault={model.key === state.defaultKey}
      stale={group.kind === 'stale'} owner={group.kind !== 'listed' ? undefined
        : grouping === 'vendor' ? model.providerName : several ? model.vendor ?? '' : undefined}
      tabbable={tabStop === model.key} ranged={reached.has(model.key)} t={t} />
  )
  return (
    <div className={css.root}>
      {failure}
      {candidates.length > PLAIN_UP_TO || narrowed ? (
        <ModelListToolbar conditions={conditions} grouping={grouping} total={candidates.length} selected={selectedKeys.size}
          open={groups.some(group => group.models.length > 0 && !folded(group))} groups={groups} searchRef={search} t={t}
          onNarrow={narrow} onGroup={setGrouping} onFold={fold} onSearchKey={searchKeys} />
      ) : null}
      <div className={css.card}>
        <BulkRow t={t} whole={whole} locked={locked} none={result.length === 0} canClear={selectedResults > 0}
          label={found ? t('subagentModelListSelectResults', { count: String(result.length) }) : t('subagentModelListSelectAll')}
          note={teach ? t('subagentModelListRangeHint') : found ? t('subagentModelListSelectedCount', { count: String(selectedResults) }) : ''}
          teaching={teach} onAll={toggleAll} onInvert={invert} onClear={clear} />
        {items.length === 0 ? (
          <div className={css.empty}>
            <p>{t(noneSelected(conditions) ? 'subagentModelListNoneSelected' : 'subagentModelListNoMatch')}</p>
            <Button variant="outline" size="sm" onClick={showAll}>
              {t(noneSelected(conditions) ? 'subagentModelListShowAll' : 'subagentModelListClearConditions')}
            </Button>
          </div>
        ) : (
          <div ref={tree} role="tree" aria-label={t('subagentModelSelectionAllowed')} aria-disabled={locked || undefined}
            className={css.tree} onClick={click} onMouseMove={point} onMouseLeave={leave} onKeyDown={press}
          >
            {groups.map((group) => {
              const closed = folded(group)
              const chosen = group.models.filter(model => selectedKeys.has(model.key))
              const several = new Set(group.models.flatMap(model => model.vendor ?? [])).size > 1
              return (
                <div key={group.id} role="none" className={css.group}>
                  <GroupHeader group={group} folded={closed} state={selectionState(group.models, selectedKeys)} selected={chosen.length}
                    summary={closed ? chosen.map(model => model.modelName).join(', ') : ''} retrying={state.catalogStatus === 'loading'}
                    onRetry={retryCatalog} tabbable={tabStop === group.id} ranged={reached.has(group.id)} t={t} />
                  {closed || group.models.length === 0 ? null : (
                    <div role="group" className={css.rows}>{group.models.map(model => row(group, model, several))}</div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

/** Whether an empty result only says that nothing is selected yet. */
function noneSelected({ query, scope, facets }: ModelListConditions): boolean {
  return scope === 'selected' && query.trim() === '' && facets.size === 0
}

/** Actions a key can start on the focused line. */
interface KeyActions {
  readonly toggleAll: () => void
  readonly invert: () => void
  readonly undo: () => void
  readonly toggle: (item: ModelListItem) => void
  readonly extend: (from: Anchor, to: string) => void
  readonly fold: (groups: readonly ModelListGroup[], closed: boolean) => void
  readonly goTo: (id: string | undefined) => void
}

/** What a key does on the focused line, or undefined for a key the list leaves alone. */
function keyAction({ event, items, at, item, anchor, folded, selectedKeys, locked, actions }: {
  readonly event: KeyboardEvent
  readonly items: readonly ModelListItem[]
  readonly at: number
  readonly item: ModelListItem
  readonly anchor: Anchor | undefined
  readonly folded: (group: ModelListGroup) => boolean
  readonly selectedKeys: ReadonlySet<string>
  readonly locked: boolean
  readonly actions: KeyActions
}): (() => void) | undefined {
  const { group, model } = item
  if (event.metaKey || event.ctrlKey) {
    const letter = event.key.toLowerCase()
    if (letter === 'a' && !event.shiftKey) return actions.toggleAll
    if (letter === 'i' && event.shiftKey) return actions.invert
    return letter === 'z' && !event.shiftKey ? actions.undo : undefined
  }
  const walk = (direction: 1 | -1): (() => void) => () => {
    let to = at + direction
    if (!event.shiftKey || locked) {
      actions.goTo(items[to]?.id)
      return
    }
    // An open header would add its whole group for as long as it is the end of the range.
    const isOpenHeader = (line: ModelListItem | undefined): boolean => line !== undefined && line.model === undefined && !folded(line.group)
    while (isOpenHeader(items[to])) to += direction
    const target = items[to]
    if (target === undefined) return
    const models = model === undefined ? group.models : [model]
    const start = anchor?.end === item.id ? anchor
      : { id: item.id, include: true, base: selectModels(selectedKeys, models, true), end: item.id, extended: false }
    actions.extend(start, target.id)
    actions.goTo(target.id)
  }
  switch (event.key) {
    case 'ArrowDown': return walk(1)
    case 'ArrowUp': return walk(-1)
    case 'Home': return () => { actions.goTo(items[0]?.id) }
    case 'End': return () => { actions.goTo(items.at(-1)?.id) }
    case 'ArrowLeft': return () => {
      if (model === undefined) actions.fold([group], true)
      else actions.goTo(group.id)
    }
    case 'ArrowRight': return () => {
      if (model !== undefined) return
      if (folded(group)) actions.fold([group], false)
      else if (group.models.length > 0) actions.goTo(items[at + 1]?.id)
    }
    case 'Enter': return () => {
      if (model === undefined) actions.fold([group], !folded(group))
      else actions.toggle(item)
    }
    case ' ': return () => {
      if (event.shiftKey && anchor !== undefined) actions.extend(anchor, item.id)
      else actions.toggle(item)
    }
    default: return undefined
  }
}

const GROUPINGS: readonly ModelListGrouping[] = ['provider', 'vendor']

/** Search, filters, scope, grouping, and fold-all, which stay in view while the list scrolls. */
function ModelListToolbar({ conditions, grouping, total, selected, open, groups, searchRef, t, onNarrow, onGroup, onFold, onSearchKey }: {
  readonly conditions: ModelListConditions
  readonly grouping: ModelListGrouping
  readonly total: number
  readonly selected: number
  /** Whether any group shows its models. */
  readonly open: boolean
  readonly groups: readonly ModelListGroup[]
  readonly searchRef: { current: HTMLInputElement | null }
  readonly onNarrow: (next: Partial<ModelListConditions>) => void
  readonly onGroup: (next: ModelListGrouping) => void
  readonly onFold: (groups: readonly ModelListGroup[], closed: boolean) => void
  readonly onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void
} & PropsLocale<'settings.subagent'>): ReactNode {
  const id = useId()
  const { facets } = conditions
  const find = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onNarrow({ query: event.target.value }) }, [onNarrow])
  const filter = useCallback((chosen: string): void => {
    onNarrow({ facets: new Set(FACETS.filter(facet => facets.has(facet) !== (facet === chosen))) })
  }, [onNarrow, facets])
  const show = useCallback((scope: ModelListScope): void => { onNarrow({ scope }) }, [onNarrow])
  const arrange = useCallback((chosen: string): void => {
    // The groups of the other arrangement start without folds or a range of their own.
    onNarrow({})
    onGroup(chosen === 'vendor' ? 'vendor' : 'provider')
  }, [onNarrow, onGroup])
  const foldAll = useCallback((): void => { onFold(groups, open) }, [onFold, groups, open])
  const filters: readonly MenuEntry[] = [
    { type: 'label', id: 'capabilities', text: t('subagentModelListCapabilities') },
    { id: 'reasoning', label: t('subagentModelListReasoning') },
    { id: 'images', label: t('subagentModelListImages') },
    { type: 'separator', id: 'draft' },
    { id: 'changed', label: t('subagentModelListChanged') },
  ]
  return (
    <div className={css.toolbar}>
      <Input ref={searchRef} type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.search as string}
        placeholder={t('subagentModelListSearch')} aria-label={t('subagentModelListSearch')} value={conditions.query}
        onChange={find} onKeyDown={onSearchKey} />
      <ActionMenu label={t('subagentModelListFilter')} icon={<IconSlidersTwoOutlineRegular size={16} aria-hidden="true" />}
        active={facets.size > 0} items={filters} selectedIds={[...facets]} onSelect={filter} />
      <span className={css.arrange}>
        <SegmentedControl<ModelListScope> id={id} kind="radio" className={css.scope} label={t('subagentModelListScope')} value={conditions.scope}
          onChange={show} options={[
            { value: 'all', label: t('subagentModelListScopeAll'), note: String(total) },
            { value: 'selected', label: t('subagentModelListScopeSelected'), note: String(selected) },
          ]} />
        <span className={css.grouping}>
          <ChoiceMenu bare label={t('subagentModelListGrouping')} value={t(`subagentModelListBy.${grouping}`)} selected={grouping}
            items={GROUPINGS.map(value => ({ id: value, label: t(`subagentModelListBy.${value}`) }))} onSelect={arrange} />
        </span>
        <GlyphButton label={t(open ? 'subagentModelListFoldAll' : 'subagentModelListOpenAll')} onClick={foldAll}>
          <IconChevronsUpDownOutlineRegular size={16} aria-hidden="true" />
        </GlyphButton>
      </span>
    </div>
  )
}

/** The bulk steps over the whole result, folded groups included, and the list of keys. */
function BulkRow({ t, whole, label, note, teaching, locked, none, canClear, onAll, onInvert, onClear }: {
  readonly whole: ReturnType<typeof selectionState>
  readonly label: string
  readonly note: string
  /** Whether the note explains the Shift+click range, which a touch screen lacks. */
  readonly teaching: boolean
  readonly locked: boolean
  readonly none: boolean
  readonly canClear: boolean
  readonly onAll: () => void
  readonly onInvert: () => void
  readonly onClear: () => void
} & PropsLocale<'settings.subagent'>): ReactNode {
  const [keysOpen, setKeysOpen] = useState(false)
  const keysId = useId()
  const showKeys = useCallback((): void => { setKeysOpen(open => !open) }, [])
  const { command, shift } = modifierKeys()
  const keys: readonly { readonly label: string; readonly keys: readonly string[] }[] = [
    { label: t('subagentModelListKeyRange'), keys: [shift, t('subagentModelListKeyClick')] },
    { label: t('subagentModelListKeyRangeRow'), keys: [shift, '↑', '↓'] },
    { label: t('subagentModelListKeyToggle'), keys: [t('subagentModelListKeySpace')] },
    { label: t('subagentModelListKeyAll'), keys: [command, 'A'] },
    { label: t('subagentModelListInvert'), keys: [command, shift, 'I'] },
    { label: t('subagentModelListKeyUndo'), keys: [command, 'Z'] },
    { label: t('subagentModelListKeyMove'), keys: ['↑', '↓'] },
    { label: t('subagentModelListKeyFold'), keys: ['←', '→'] },
    { label: t('subagentModelListKeySearch'), keys: ['/'] },
  ]
  return (
    <>
      <div className={css.bulk}>
        <Checkbox className={css.all} label={label} checked={whole === 'all'} indeterminate={whole === 'some'}
          disabled={locked || none} onChange={onAll} />
        <span className={css.note} data-teaching={teaching || undefined} aria-live="polite">{note}</span>
        <Tooltip label={t('subagentModelListInvert')} shortcutKeys={[command, shift, 'I']} side="bottom" delayMs={300} portal>
          <Button variant="ghost" size="sm" disabled={locked || none} onClick={onInvert}>{t('subagentModelListInvert')}</Button>
        </Tooltip>
        <Button variant="ghost" size="sm" disabled={locked || !canClear} onClick={onClear}>{t('subagentModelListClear')}</Button>
        <span className={css.keysButton}>
          <Tooltip label={t('subagentModelListKeys')} side="bottom" delayMs={300} portal>
            <Button variant="ghost" size="sm" aria-label={t('subagentModelListKeys')} aria-expanded={keysOpen} aria-controls={keysId}
              icon={<IconKeyboardOutlineRegular size={16} aria-hidden="true" />} onClick={showKeys} />
          </Tooltip>
        </span>
      </div>
      <dl id={keysId} className={css.keys} hidden={!keysOpen}>
        {keys.map(entry => (
          <div key={entry.label}>
            <dt>{entry.label}</dt>
            <dd><ShortcutKeys keys={entry.keys} /></dd>
          </div>
        ))}
      </dl>
    </>
  )
}
