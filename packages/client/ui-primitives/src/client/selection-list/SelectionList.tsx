/**
 * Items chosen by ticking them, as one tree: search, filters, and folding over it, bulk steps, and ranges. A checkbox
 * is the choice itself, so there is no separate selection mode. The owner matches and groups its items and decides what
 * a tick means; the list owns the conditions' controls, the folds, the keyboard, ranges, and undo.
 */

import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react'
import { Button } from '../Button.tsx'
import { Checkbox } from '../Checkbox.tsx'
import {
  IconChevronsUpDownOutlineRegular, IconKeyboardOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular,
} from '../icons/index.tsx'
import { Input } from '../Input.tsx'
import type { MenuEntry } from '../Menu.tsx'
import { ActionMenu, GlyphButton } from '../page/ActionMenu.tsx'
import { SegmentedControl } from '../SegmentedControl.tsx'
import { ShortcutKeys } from '../ShortcutKeys.tsx'
import { Tooltip } from '../Tooltip.tsx'
import { isBehindModal } from '../useModalLayer.ts'
import type { SelectionLineState } from './SelectionListLines.tsx'
import {
  linesBetween, selectionLines, type SelectionListGroup, type SelectionListItem, type SelectionListLine, type SelectionListRules,
  type SelectionState,
} from './selection-lines.ts'
import css from './SelectionList.module.css'

/** Whether the list shows every item or only the selected ones. */
export type SelectionListScope = 'all' | 'selected'

/** What the user asked the list to show. */
export interface SelectionListConditions<F extends string = string> {
  readonly query: string
  readonly scope: SelectionListScope
  /** Chosen entries of the filter menu; all of them apply. */
  readonly facets: ReadonlySet<F>
}

/** Conditions that hide nothing. */
export const EVERY_ITEM: SelectionListConditions<never> = { query: '', scope: 'all', facets: new Set() }

/**
 * Report whether conditions can hide an item.
 * @param conditions - the current search, scope, and filters.
 * @returns whether any of them is set.
 */
export function isNarrowed(conditions: SelectionListConditions): boolean {
  return conditions.query.trim() !== '' || conditions.scope !== 'all' || conditions.facets.size > 0
}

/** Localized copy of a selection list. */
export interface SelectionListCopy {
  /** Placeholder and name of the search field. */
  readonly search: string
  readonly filter: string
  /** What the all/selected choice chooses. */
  readonly scope: string
  readonly scopeAll: string
  readonly scopeSelected: string
  readonly openAll: string
  readonly foldAll: string
  readonly selectAll: string
  /** Names the select-all checkbox while conditions hide items. */
  readonly selectResults: (count: number) => string
  readonly selectedCount: (count: number) => string
  readonly invert: string
  readonly clear: string
  /** One line that explains the Shift+click range. */
  readonly rangeHint: string
  readonly noMatch: string
  readonly clearConditions: string
  readonly noneSelected: string
  readonly showAll: string
  readonly keys: string
  readonly keyClick: string
  readonly keySpace: string
  readonly keyRange: string
  readonly keyRangeRow: string
  readonly keyToggle: string
  readonly keyAll: string
  readonly keyUndo: string
  readonly keyMove: string
  readonly keyFold: string
  readonly keySearch: string
}

/** The controls over a list that is too long for one glance. */
export interface SelectionListToolbar {
  /** Number of items, whatever the conditions show. */
  readonly total: number
  readonly selected: number
  /** Entries of the filter menu. */
  readonly filters: readonly MenuEntry[]
  /** The control that chooses how the list is ordered or grouped. */
  readonly order: ReactNode
}

/** Props of {@link SelectionList}. */
export interface SelectionListProps<T extends SelectionListItem, G extends SelectionListGroup<T>, F extends string> {
  /** Accessible name of the tree. */
  readonly label: string
  readonly copy: SelectionListCopy
  /** Groups the conditions show, in display order. */
  readonly groups: readonly G[]
  readonly rules: SelectionListRules<T, G>
  readonly selected: ReadonlySet<string>
  /** Receives the selection after a step. */
  readonly onSelect: (selected: ReadonlySet<string>) => void
  /** A change drops the steps that undo would take back, because they belong to another selection. */
  readonly generation?: number
  /** Keep the selection as it is; searching and folding still work. */
  readonly locked: boolean
  readonly conditions: SelectionListConditions<F>
  /** Receives changed conditions; the owner replaces the conditions object, which also drops folds made on the last result. */
  readonly onNarrow: (next: Partial<SelectionListConditions<F>>) => void
  /** Number of items the conditions show, and how many of them are selected. */
  readonly result: { readonly total: number; readonly selected: number }
  /** Whether a group nobody folded or opened starts folded. */
  readonly startsFolded: (group: G) => boolean
  /** Leave out for a list that a glance covers. */
  readonly toolbar?: SelectionListToolbar | undefined
  /** Notices above the list. */
  readonly children?: ReactNode
  readonly renderHeader: (group: G, line: SelectionLineState & { readonly folded: boolean }) => ReactNode
  /** Memoize the row component: the list renders again on every step. */
  readonly renderRow: (item: T, group: G, line: SelectionLineState) => ReactNode
}

const TYPING = 'input:not([type=checkbox]), textarea, select, [contenteditable=true], [role=menu], [role=dialog]'

/** The line a range starts from, and the selection that range is computed on, so a shorter range gives items back. */
interface Anchor {
  readonly id: string
  readonly include: boolean
  readonly base: ReadonlySet<string>
  /** The line the range reaches now. */
  readonly end: string
  readonly extended: boolean
}

/** Steps taken on one selection. */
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

/** The line an event happened on, unless it happened on a control inside the line. */
function lineIdOf(event: MouseEvent): string | undefined {
  if (!(event.target instanceof Element) || event.target.closest('button') !== null) return undefined
  return event.target.closest<HTMLElement>('[role=treeitem]')?.dataset.item
}

/**
 * Render the list.
 * @param props - the shown groups, the selection and its rules, the conditions, and the renderers of a line's content.
 * @returns the toolbar, the bulk row, and the tree, or what an empty result says.
 */
export function SelectionList<T extends SelectionListItem, G extends SelectionListGroup<T>, F extends string>({
  label, copy, groups, rules, selected, onSelect, generation = 0, locked, conditions, onNarrow, result, startsFolded, toolbar,
  children, renderHeader, renderRow,
}: SelectionListProps<T, G, F>): ReactNode {
  type Line = SelectionListLine<T, G>
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map())
  // A search or filter opens every group; folds made on its result go away with it.
  const [resultFolds, setResultFolds] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [shownFor, setShownFor] = useState(conditions)
  const [steps, setSteps] = useState<Steps>({ generation, undo: [], anchor: undefined })
  const [current, setCurrent] = useState<string>()
  const [reach, setReach] = useState<string>()
  const [taught, setTaught] = useState(false)
  const tree = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const moveFocus = useRef(false)

  if (steps.generation !== generation) setSteps({ generation, undo: [], anchor: undefined })
  if (shownFor !== conditions) {
    setShownFor(conditions)
    setResultFolds(new Map())
    setSteps(previous => ({ ...previous, anchor: undefined }))
  }

  const narrowed = isNarrowed(conditions)
  const folded = useCallback((group: G): boolean => narrowed
    ? resultFolds.get(group.id) ?? false
    : folds.get(group.id) ?? startsFolded(group), [narrowed, resultFolds, folds, startsFolded])
  const lines = useMemo((): readonly Line[] => selectionLines(groups, folded), [groups, folded])
  const everything = useMemo((): readonly Line[] => groups.map(group => ({ id: group.id, group })), [groups])
  const anchor = steps.anchor !== undefined && lines.some(line => line.id === steps.anchor?.id) ? steps.anchor : undefined
  const tabStop = lines.some(line => line.id === current) ? current : lines[0]?.id
  const reached = useMemo(() => {
    if (reach === undefined || anchor === undefined || locked) return new Set<string>()
    const ends = [lines.findIndex(line => line.id === anchor.id), lines.findIndex(line => line.id === reach)]
    return new Set(lines.slice(Math.min(...ends), Math.max(...ends) + 1).map(line => line.id))
  }, [reach, anchor, locked, lines])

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
  const fold = useCallback((changed: readonly G[], closed: boolean): void => {
    const change = (previous: ReadonlyMap<string, boolean>): ReadonlyMap<string, boolean> =>
      new Map([...previous, ...changed.map(group => [group.id, closed] as const)])
    if (narrowed) setResultFolds(change)
    else setFolds(change)
  }, [narrowed])

  /** Take a selection as one step that undo takes back; a range that only moves its end stays the same step. */
  const step = useCallback((next: ReadonlySet<string>, start?: Anchor, same = false): void => {
    setSteps(previous => ({ ...previous, anchor: start, undo: same ? previous.undo : [...previous.undo, selected] }))
    onSelect(next)
  }, [selected, onSelect])
  const toggle = useCallback((line: Line): void => {
    if (locked || (line.item === undefined && line.group.inert === true)) return
    const include = rules.state(selected, [line]) !== 'all'
    const next = rules.change(selected, [line], include)
    step(next, { id: line.id, include, base: next, end: line.id, extended: false })
  }, [locked, rules, selected, step])
  const extend = useCallback((from: Anchor, to: string): void => {
    if (locked) return
    const next = rules.change(from.base, linesBetween(lines, from.id, to), from.include)
    step(next, { ...from, end: to, extended: true }, from.extended)
    setTaught(true)
  }, [locked, rules, lines, step])
  const change = useCallback((next: ReadonlySet<string>): void => { if (!locked) step(next) }, [locked, step])
  const whole = rules.state(selected, everything)
  const toggleAll = useCallback((): void => {
    change(rules.change(selected, everything, whole !== 'all'))
  }, [change, rules, selected, everything, whole])
  const invert = useCallback((): void => { change(rules.invert(selected, everything)) }, [change, rules, selected, everything])
  const clear = useCallback((): void => { change(rules.change(selected, everything, false)) }, [change, rules, selected, everything])
  const undo = useCallback((): void => {
    const last = steps.undo.at(-1)
    if (locked || last === undefined) return
    setSteps(previous => ({ ...previous, anchor: undefined, undo: previous.undo.slice(0, -1) }))
    onSelect(last)
  }, [steps.undo, locked, onSelect])

  const click = useCallback((event: MouseEvent<HTMLDivElement>): void => {
    const id = lineIdOf(event)
    const line = lines.find(entry => entry.id === id)
    if (line === undefined) return
    const onCheckbox = event.target instanceof Element && event.target.closest('[data-check]') !== null
    if (event.shiftKey && anchor !== undefined) extend(anchor, line.id)
    else if (isFoldable(line) && !event.shiftKey && !onCheckbox) fold([line.group], !folded(line.group))
    else toggle(line)
    goTo(line.id)
  }, [lines, anchor, extend, fold, folded, toggle, goTo])
  const point = useCallback((event: MouseEvent<HTMLDivElement>): void => {
    setReach(event.shiftKey ? lineIdOf(event) : undefined)
  }, [])
  const leave = useCallback((): void => { setReach(undefined) }, [])

  const press = useCallback((event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || !(event.target instanceof Element) || event.target.getAttribute('role') !== 'treeitem') return
    const at = lines.findIndex(line => line.id === tabStop)
    const line = lines[at]
    if (line === undefined) return
    const actions = { toggleAll, invert, undo, toggle, extend, fold, goTo }
    const action = keyAction({ event, lines, at, line, anchor, folded, rules, selected, locked, actions })
    if (action === undefined) return
    event.preventDefault()
    action()
  }, [lines, tabStop, anchor, folded, rules, selected, locked, toggleAll, invert, undo, toggle, extend, fold, goTo])
  const searchKeys = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && conditions.query !== '') {
      event.stopPropagation()
      onNarrow({ query: '' })
    } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault()
      goTo((lines.find(line => line.item !== undefined) ?? lines[0])?.id)
    }
  }, [conditions.query, onNarrow, goTo, lines])
  const showAll = useCallback((): void => { onNarrow(EVERY_ITEM) }, [onNarrow])

  const found = narrowed && result.total > 0
  const nothingChosen = conditions.scope === 'selected' && conditions.query.trim() === '' && conditions.facets.size === 0
  const teach = !taught && anchor !== undefined && !anchor.extended && lines.length > 2
  const stateOf = (id: string): SelectionLineState => ({ tabbable: tabStop === id, ranged: reached.has(id) })
  return (
    <div className={css.root}>
      {children}
      {toolbar === undefined ? null : (
        <Toolbar {...toolbar} conditions={conditions} copy={copy} searchRef={search} groups={groups}
          open={groups.some(group => group.items.length > 0 && !folded(group))}
          onNarrow={onNarrow} onFold={fold} onSearchKey={searchKeys} />
      )}
      <div className={css.card}>
        <BulkRow copy={copy} whole={whole} locked={locked} none={result.total === 0}
          label={found ? copy.selectResults(result.total) : copy.selectAll}
          note={teach ? copy.rangeHint : found ? copy.selectedCount(result.selected) : ''}
          teaching={teach} onAll={toggleAll} onInvert={invert} onClear={clear} />
        {lines.length === 0 ? (
          <div className={css.empty}>
            <p>{nothingChosen ? copy.noneSelected : copy.noMatch}</p>
            <Button variant="outline" size="sm" onClick={showAll}>{nothingChosen ? copy.showAll : copy.clearConditions}</Button>
          </div>
        ) : (
          <div ref={tree} role="tree" aria-label={label} aria-disabled={locked || undefined}
            className={css.tree} onClick={click} onMouseMove={point} onMouseLeave={leave} onKeyDown={press}
          >
            {groups.map((group) => {
              const closed = folded(group)
              return (
                <div key={group.id} role="none" className={css.group}>
                  {renderHeader(group, { ...stateOf(group.id), folded: closed })}
                  {closed || group.items.length === 0 ? null : (
                    <div role="group" className={css.rows}>{group.items.map(item => renderRow(item, group, stateOf(item.key)))}</div>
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

/** Whether a line is a header with something to fold; the header of an empty group is a line to tick, like a row. */
function isFoldable<T extends SelectionListItem, G extends SelectionListGroup<T>>({ group, item }: SelectionListLine<T, G>): boolean {
  return item === undefined && (group.items.length > 0 || group.inert === true)
}

/** Actions a key can start on the focused line. */
interface KeyActions<T extends SelectionListItem, G extends SelectionListGroup<T>> {
  readonly toggleAll: () => void
  readonly invert: () => void
  readonly undo: () => void
  readonly toggle: (line: SelectionListLine<T, G>) => void
  readonly extend: (from: Anchor, to: string) => void
  readonly fold: (groups: readonly G[], closed: boolean) => void
  readonly goTo: (id: string | undefined) => void
}

/** What a key does on the focused line, or undefined for a key the list leaves alone. */
function keyAction<T extends SelectionListItem, G extends SelectionListGroup<T>>({
  event, lines, at, line, anchor, folded, rules, selected, locked, actions,
}: {
  readonly event: KeyboardEvent
  readonly lines: readonly SelectionListLine<T, G>[]
  readonly at: number
  readonly line: SelectionListLine<T, G>
  readonly anchor: Anchor | undefined
  readonly folded: (group: G) => boolean
  readonly rules: SelectionListRules<T, G>
  readonly selected: ReadonlySet<string>
  readonly locked: boolean
  readonly actions: KeyActions<T, G>
}): (() => void) | undefined {
  const { group, item } = line
  const foldable = isFoldable(line)
  if (event.metaKey || event.ctrlKey) {
    const letter = event.key.toLowerCase()
    if (letter === 'a' && !event.shiftKey) return actions.toggleAll
    if (letter === 'i' && event.shiftKey) return actions.invert
    return letter === 'z' && !event.shiftKey ? actions.undo : undefined
  }
  const walk = (direction: 1 | -1): (() => void) => () => {
    let to = at + direction
    if (!event.shiftKey || locked) {
      actions.goTo(lines[to]?.id)
      return
    }
    // An open header would add its whole group for as long as it is the end of the range.
    const isOpenHeader = (entry: SelectionListLine<T, G> | undefined): boolean =>
      entry !== undefined && isFoldable(entry) && !folded(entry.group)
    while (isOpenHeader(lines[to])) to += direction
    const target = lines[to]
    if (target === undefined) return
    const start = anchor?.end === line.id ? anchor
      : { id: line.id, include: true, base: rules.change(selected, [line], true), end: line.id, extended: false }
    actions.extend(start, target.id)
    actions.goTo(target.id)
  }
  switch (event.key) {
    case 'ArrowDown': return walk(1)
    case 'ArrowUp': return walk(-1)
    case 'Home': return () => { actions.goTo(lines[0]?.id) }
    case 'End': return () => { actions.goTo(lines.at(-1)?.id) }
    case 'ArrowLeft': return () => {
      if (item !== undefined) actions.goTo(group.id)
      else if (foldable) actions.fold([group], true)
    }
    case 'ArrowRight': return () => {
      if (!foldable) return
      if (folded(group)) actions.fold([group], false)
      else if (group.items.length > 0) actions.goTo(lines[at + 1]?.id)
    }
    case 'Enter': return () => {
      if (foldable) actions.fold([group], !folded(group))
      else actions.toggle(line)
    }
    case ' ': return () => {
      if (event.shiftKey && anchor !== undefined) actions.extend(anchor, line.id)
      else actions.toggle(line)
    }
    default: return undefined
  }
}

/** Search, filters, scope, order, and fold-all, which stay in view while the list scrolls. */
function Toolbar<T extends SelectionListItem, G extends SelectionListGroup<T>, F extends string>({
  conditions, copy, total, selected, filters, order, open, groups, searchRef, onNarrow, onFold, onSearchKey,
}: SelectionListToolbar & {
  readonly conditions: SelectionListConditions<F>
  readonly copy: SelectionListCopy
  /** Whether any group shows its items. */
  readonly open: boolean
  readonly groups: readonly G[]
  readonly searchRef: { current: HTMLInputElement | null }
  readonly onNarrow: (next: Partial<SelectionListConditions<F>>) => void
  readonly onFold: (groups: readonly G[], closed: boolean) => void
  readonly onSearchKey: (event: KeyboardEvent<HTMLInputElement>) => void
}): ReactNode {
  const id = useId()
  const { facets } = conditions
  const find = useCallback((event: ChangeEvent<HTMLInputElement>): void => { onNarrow({ query: event.target.value }) }, [onNarrow])
  const filter = useCallback((chosen: string): void => {
    // The menu holds only the owner's own entries, whose ids are its facets.
    const facet = chosen as F
    const next = new Set(facets)
    if (!next.delete(facet)) next.add(facet)
    onNarrow({ facets: next })
  }, [onNarrow, facets])
  const show = useCallback((scope: SelectionListScope): void => { onNarrow({ scope }) }, [onNarrow])
  const foldAll = useCallback((): void => { onFold(groups, open) }, [onFold, groups, open])
  return (
    <div className={css.toolbar}>
      <Input ref={searchRef} type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.search as string}
        placeholder={copy.search} aria-label={copy.search} value={conditions.query} onChange={find} onKeyDown={onSearchKey} />
      <ActionMenu label={copy.filter} icon={<IconSlidersTwoOutlineRegular size={16} aria-hidden="true" />}
        active={facets.size > 0} items={filters} selectedIds={[...facets]} onSelect={filter} />
      <span className={css.arrange}>
        <SegmentedControl<SelectionListScope> id={id} kind="radio" className={css.scope} label={copy.scope} value={conditions.scope}
          onChange={show} options={[
            { value: 'all', label: copy.scopeAll, note: String(total) },
            { value: 'selected', label: copy.scopeSelected, note: String(selected) },
          ]} />
        <span className={css.order}>{order}</span>
        <GlyphButton label={open ? copy.foldAll : copy.openAll} onClick={foldAll}>
          <IconChevronsUpDownOutlineRegular size={16} aria-hidden="true" />
        </GlyphButton>
      </span>
    </div>
  )
}

/** The bulk steps over the whole result, folded groups included, and the list of keys. */
function BulkRow({ copy, whole, label, note, teaching, locked, none, onAll, onInvert, onClear }: {
  readonly copy: SelectionListCopy
  readonly whole: SelectionState
  readonly label: string
  readonly note: string
  /** Whether the note explains the Shift+click range, which a touch screen lacks. */
  readonly teaching: boolean
  readonly locked: boolean
  readonly none: boolean
  readonly onAll: () => void
  readonly onInvert: () => void
  readonly onClear: () => void
}): ReactNode {
  const [keysOpen, setKeysOpen] = useState(false)
  const keysId = useId()
  const showKeys = useCallback((): void => { setKeysOpen(open => !open) }, [])
  const { command, shift } = modifierKeys()
  const keys: readonly { readonly label: string; readonly keys: readonly string[] }[] = [
    { label: copy.keyRange, keys: [shift, copy.keyClick] },
    { label: copy.keyRangeRow, keys: [shift, '↑', '↓'] },
    { label: copy.keyToggle, keys: [copy.keySpace] },
    { label: copy.keyAll, keys: [command, 'A'] },
    { label: copy.invert, keys: [command, shift, 'I'] },
    { label: copy.keyUndo, keys: [command, 'Z'] },
    { label: copy.keyMove, keys: ['↑', '↓'] },
    { label: copy.keyFold, keys: ['←', '→'] },
    { label: copy.keySearch, keys: ['/'] },
  ]
  return (
    <>
      <div className={css.bulk}>
        <Checkbox className={css.all} label={label} checked={whole === 'all'} indeterminate={whole === 'some'}
          disabled={locked || none} onChange={onAll} />
        <span className={css.note} data-teaching={teaching || undefined} aria-live="polite">{note}</span>
        <Tooltip label={copy.invert} shortcutKeys={[command, shift, 'I']} side="bottom" delayMs={300} portal>
          <Button variant="ghost" size="sm" disabled={locked || none} onClick={onInvert}>{copy.invert}</Button>
        </Tooltip>
        <Button variant="ghost" size="sm" disabled={locked || whole === 'none'} onClick={onClear}>{copy.clear}</Button>
        <span className={css.keysButton}>
          <Tooltip label={copy.keys} side="bottom" delayMs={300} portal>
            <Button variant="ghost" size="sm" aria-label={copy.keys} aria-expanded={keysOpen} aria-controls={keysId}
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
