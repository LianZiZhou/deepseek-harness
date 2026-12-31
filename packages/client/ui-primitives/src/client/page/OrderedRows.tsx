/** Rows whose order the user changes by dragging a grip, or with the arrow keys while the grip has focus. */
import { useCallback, useMemo, useState } from 'react'
import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { IconDragHandleOutlineRegular } from '../icons/index.tsx'
import { Tooltip } from '../Tooltip.tsx'
import { useRowDragPreview } from '../useRowDragPreview.ts'
import css from './OrderedRows.module.css'

/** Where a dragged row would land: before or after the row under the pointer. */
type DropSide = 'before' | 'after'

/** The drag in progress over one list. */
export interface RowOrder {
  /** Whether rows can move now. */
  readonly enabled: boolean
  readonly dragging: string | null
  readonly target: { readonly id: string; readonly side: DropSide } | null
  readonly start: (id: string) => void
  readonly over: (id: string, side: DropSide) => void
  readonly leave: (id: string) => void
  readonly drop: (id: string, side: DropSide) => void
  readonly end: () => void
  /** Move a row by one position. */
  readonly step: (id: string, by: -1 | 1) => void
}

/**
 * Track a drag over one list of rows.
 * @param ids - row ids in display order.
 * @param enabled - whether rows can move now; a list of one row never moves.
 * @param onMove - receives the moved row and its index in the new order; it is not called for a drop that changes nothing.
 * @returns the drag state that every {@link OrderedRow} of the list shares.
 */
export function useRowOrder(ids: readonly string[], enabled: boolean, onMove: (id: string, to: number) => void): RowOrder {
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<RowOrder['target']>(null)
  return useMemo((): RowOrder => {
    const end = (): void => {
      setDragging(null)
      setTarget(null)
    }
    const move = (id: string, to: number): void => {
      if (to >= 0 && to < ids.length && ids[to] !== id) onMove(id, to)
    }
    return {
      enabled: enabled && ids.length > 1,
      dragging,
      target,
      start: setDragging,
      over: (id, side) => { if (target?.id !== id || target.side !== side) setTarget({ id, side }) },
      leave: (id) => { if (target?.id === id) setTarget(null) },
      drop: (id, side) => {
        end()
        if (dragging === null || dragging === id) return
        const from = ids.indexOf(dragging)
        const over = ids.indexOf(id)
        // The index after the dragged row is taken out, so a drop on a neighbor's near edge changes nothing.
        move(dragging, (side === 'before' ? over : over + 1) - (from < over ? 1 : 0))
      },
      end,
      step: (id, by) => { move(id, ids.indexOf(id) + by) },
    }
  }, [dragging, enabled, ids, onMove, target])
}

/** Props of {@link OrderedRow}. */
export interface OrderedRowProps {
  readonly id: string
  /** The list's drag state; without one the row has no grip. */
  readonly order: RowOrder | undefined
  /** Accessible name of the grip. */
  readonly gripLabel: string
  /** Tooltip of the grip: how to move the row and what the order decides. */
  readonly gripHint: string
  /** Accessible name of the row. */
  readonly label?: string | undefined
  /** Whether the rows follow each other along the line, as chips do; the left and right arrow keys then move a row too. */
  readonly inline?: boolean
  /** Draw the row as switched off. */
  readonly off?: boolean
  readonly className?: string | undefined
  readonly children: ReactNode
}

const STEPS: Readonly<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowDown: 1 }
const INLINE_STEPS: typeof STEPS = { ...STEPS, ArrowLeft: -1, ArrowRight: 1 }

function dropSide(event: DragEvent<HTMLElement>, inline: boolean): DropSide {
  const rect = event.currentTarget.getBoundingClientRect()
  if (inline) return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/**
 * Render one row of an ordered list: its grip, then its content.
 * @param props - the row's id, the list's drag state, labels, and content.
 * @returns the list item.
 */
export function OrderedRow(
  { id, order, gripLabel, gripHint, label, inline = false, off = false, className, children }: OrderedRowProps,
): ReactNode {
  const preview = useRowDragPreview(css.preview as string)
  const start = useCallback((event: DragEvent<HTMLElement>): void => {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-dsh-row', id)
    order?.start(id)
    preview.start(event, event.currentTarget.closest('li') ?? undefined)
  }, [id, order, preview])
  const end = useCallback((): void => { if (preview.clear()) order?.end() }, [order, preview])
  const over = useCallback((event: DragEvent<HTMLElement>): void => {
    if (order === undefined || order.dragging === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    order.over(id, dropSide(event, inline))
  }, [id, inline, order])
  const leave = useCallback((event: DragEvent<HTMLElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) order?.leave(id)
  }, [id, order])
  const drop = useCallback((event: DragEvent<HTMLElement>): void => {
    if (order === undefined || order.dragging === null) return
    event.preventDefault()
    order.drop(id, dropSide(event, inline))
  }, [id, inline, order])
  const onKey = useCallback((event: KeyboardEvent<HTMLElement>): void => {
    const by = (inline ? INLINE_STEPS : STEPS)[event.key]
    if (order?.enabled !== true || by === undefined) return
    event.preventDefault()
    order.step(id, by)
  }, [id, inline, order])
  const dragging = order?.dragging === id
  return (
    <li className={clsx(css.row, className)} aria-label={label} data-off={off || undefined} data-inline={inline || undefined}
      data-dragging={dragging || undefined}
      data-drop-target={dragging || order?.target?.id !== id ? undefined : order.target.side}
      onDragOver={over} onDragLeave={leave} onDrop={drop}
    >
      {order === undefined
        ? null
        : (
          <Tooltip label={gripHint} side="top" delayMs={500} maxWidth={280} portal disabled={order.dragging !== null}>
            {/* Firefox starts no drag from a native button. */}
            <span role="button" tabIndex={0} className={css.grip} aria-label={gripLabel} aria-disabled={!order.enabled || undefined}
              draggable={order.enabled} onDragStart={start} onDragEnd={end} onKeyDown={onKey}
            >
              <IconDragHandleOutlineRegular size={14} aria-hidden="true" />
            </span>
          </Tooltip>
        )}
      {children}
    </li>
  )
}
