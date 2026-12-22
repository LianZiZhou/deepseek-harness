/** General settings group that orders the global panel entries and turns each one on or off. */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import {
  Button, IconAppsAddOutlineRegular, IconDragHandleOutlineRegular, Switch, Tooltip, useRowDragPreview,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarPanelMetadata } from './contract/slots.ts'
import type { DropSide, PanelLayoutState } from './panel-layout.ts'
import css from './PanelEntriesGroup.module.css'

/** Arrangement sources and stored edits. Every edit resolves false when the Host refused it. */
export interface PanelEntriesGroupInjected {
  hooks: {
    /** Registered panels in sidebar order. */
    panels: ObservableSnapshot<readonly SidebarPanelMetadata[]>
    /** Stored order and visibility. */
    panelLayout: ObservableSnapshot<PanelLayoutState>
    /** Whether the More menu has rows. */
    entryActions: ObservableSnapshot<boolean>
  }
  /** Hide or show one panel entry. */
  setHidden: (id: string, hidden: boolean) => Promise<boolean>
  /** Show or hide the More entry. */
  setShowMore: (shown: boolean) => Promise<boolean>
  /** Move one panel entry beside another. */
  move: (id: string, target: string, side: DropSide) => Promise<boolean>
  /** Return to the default arrangement. */
  reset: () => Promise<boolean>
}

type PanelEntriesGroupProps =
  PropsRuntime<'settings.general.group'> & PropsRenderFactories & PropsLocale<'sidebar'> & InjectFace<PanelEntriesGroupInjected>

interface DropTarget {
  readonly id: string
  readonly side: DropSide
}

function dropSide(event: DragEvent<HTMLElement>): DropSide {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/**
 * Render the entry list with drag and keyboard ordering, visibility switches, and the reset action.
 * @param props - arrangement sources, stored edits, panel icon rendering, and localized copy.
 * @returns the group body, or nothing while no panel is registered.
 */
export function PanelEntriesGroup({
  usePanels, usePanelLayout, useEntryActions, setHidden, setShowMore, move, reset, renderFactorySlot, t,
}: PanelEntriesGroupProps) {
  const panels = usePanels(rows => rows)
  const layout = usePanelLayout(state => state)
  const hasMore = useEntryActions(registered => registered)
  const [failed, setFailed] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<DropTarget | null>(null)
  const list = useRef<HTMLUListElement>(null)
  // Reordering can move the focused handle's DOM node, which drops its focus.
  const refocus = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (refocus.current === null) return
    list.current?.querySelectorAll<HTMLButtonElement>('button[data-reorder]')[refocus.current]?.focus()
    refocus.current = null
  }, [panels])

  const run = useCallback((edit: Promise<boolean>): void => {
    setFailed(false)
    edit.then((saved) => { setFailed(!saved) }, () => { setFailed(true) })
  }, [])
  const endDrag = useCallback((): void => { setDragging(null); setTarget(null) }, [])
  const over = useCallback((next: DropTarget | null): void => {
    setTarget(current => current?.id === next?.id && current?.side === next?.side ? current : next)
  }, [])
  const drop = useCallback((next: DropTarget): void => {
    endDrag()
    if (dragging !== null && dragging !== next.id) run(move(dragging, next.id, next.side))
  }, [dragging, endDrag, move, run])
  const step = useCallback((id: string, offset: -1 | 1): void => {
    const position = panels.findIndex(panel => panel.id === id) + offset
    const neighbor = panels[position]
    if (neighbor === undefined) return
    refocus.current = position
    run(move(id, neighbor.id, offset < 0 ? 'before' : 'after'))
  }, [move, panels, run])
  const toggle = useCallback((id: string, shown: boolean): void => { run(setHidden(id, !shown)) }, [run, setHidden])
  const toggleMore = useCallback((shown: boolean): void => { run(setShowMore(shown)) }, [run, setShowMore])
  // The default arrangement keeps focus on the pressed button, which `disabled` would drop.
  const restore = useCallback((): void => { if (layout.customized) run(reset()) }, [layout.customized, reset, run])

  if (panels.length === 0) return null
  return (
    <div>
      <div className={css.head}>
        <div className={css.hint}>
          {t('entries.hint')}
          {failed && <div role="alert" className={css.error}>{t('entries.failed')}</div>}
        </div>
        <Button
          className={css.reset}
          disabled={!layout.editable}
          aria-disabled={!layout.customized || undefined}
          onClick={restore}
        >
          {t('entries.reset')}
        </Button>
      </div>
      <ul ref={list} className={css.list} aria-label={t('entries.title')}>
        {panels.map(({ id, label }, index) => (
          <EntryRow
            key={id}
            id={id}
            label={label}
            position={index + 1}
            total={panels.length}
            shown={!layout.hiddenPanels.includes(id)}
            editable={layout.editable}
            dragging={dragging}
            dropSide={target?.id === id && dragging !== id ? target.side : undefined}
            icon={renderFactorySlot('sidebar.panel.icon', { id, size: 16, active: false })}
            onStart={setDragging}
            onEnd={endDrag}
            onOver={over}
            onDrop={drop}
            onStep={step}
            onToggle={toggle}
            t={t}
          />
        ))}
        {hasMore && (
          <li className={css.row}>
            <span className={css.gripSpace} aria-hidden="true" />
            <span className={css.icon} aria-hidden="true"><IconAppsAddOutlineRegular size={16} /></span>
            <span className={css.name}>{t('panels.more')}</span>
            <Switch checked={layout.showMore} disabled={!layout.editable} label={t('entries.show', { name: t('panels.more') })}
              onChange={toggleMore} />
          </li>
        )}
      </ul>
    </div>
  )
}

interface EntryRowProps {
  readonly id: string
  readonly label: string
  /** One-based place among the listed panels. */
  readonly position: number
  readonly total: number
  readonly shown: boolean
  readonly editable: boolean
  /** Id of the entry being dragged. */
  readonly dragging: string | null
  /** Edge of this row on which the dragged entry would land. */
  readonly dropSide: DropSide | undefined
  readonly icon: ReactNode
  readonly onStart: (id: string) => void
  readonly onEnd: () => void
  readonly onOver: (target: DropTarget | null) => void
  readonly onDrop: (target: DropTarget) => void
  readonly onStep: (id: string, offset: -1 | 1) => void
  readonly onToggle: (id: string, shown: boolean) => void
  readonly t: PanelEntriesGroupProps['t']
}

/** One panel entry: reorder handle, identity, and visibility switch. The whole row is the drag source. */
function EntryRow({
  id, label, position, total, shown, editable, dragging, dropSide: landing, icon, onStart, onEnd, onOver, onDrop, onStep, onToggle, t,
}: EntryRowProps) {
  const preview = useRowDragPreview(css.dragPreview as string)
  const reorderable = editable && total > 1
  const start = useCallback((event: DragEvent<HTMLElement>): void => {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-dsh-sidebar-entry', id)
    onStart(id)
    preview.start(event)
  }, [id, onStart, preview])
  const end = useCallback((): void => { if (preview.clear()) onEnd() }, [onEnd, preview])
  const over = useCallback((event: DragEvent<HTMLElement>): void => {
    if (dragging === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    onOver({ id, side: dropSide(event) })
  }, [dragging, id, onOver])
  const leave = useCallback((event: DragEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onOver(null)
  }, [onOver])
  const drop = useCallback((event: DragEvent<HTMLElement>): void => {
    if (dragging === null) return
    event.preventDefault()
    onDrop({ id, side: dropSide(event) })
  }, [dragging, id, onDrop])
  const onKey = useCallback((event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    onStep(id, event.key === 'ArrowUp' ? -1 : 1)
  }, [id, onStep])
  const toggle = useCallback((next: boolean): void => { onToggle(id, next) }, [id, onToggle])
  return (
    <li
      className={css.row}
      data-dragging={dragging === id || undefined}
      data-drop-target={landing}
      draggable={reorderable || undefined}
      onDragStart={start}
      onDragEnd={end}
      onDragOver={over}
      onDragLeave={leave}
      onDrop={drop}
    >
      <Tooltip label={t('entries.reorderHint')} side="top" delayMs={500} disabled={!reorderable} portal>
        <button type="button" className={css.grip} data-reorder="" disabled={!reorderable}
          aria-label={t('entries.reorder', { name: label, position: String(position), total: String(total) })} onKeyDown={onKey}>
          <IconDragHandleOutlineRegular size={14} />
        </button>
      </Tooltip>
      <span className={css.icon} aria-hidden="true">{icon}</span>
      <span className={css.name} title={label}>{label}</span>
      <Switch checked={shown} disabled={!editable} label={t('entries.show', { name: label })} onChange={toggle} />
    </li>
  )
}
