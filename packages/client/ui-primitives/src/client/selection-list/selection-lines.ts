/** The lines of a selection list, the ranges between them, and the rules that turn ticked lines into a selection. */

/** How much of some lines is selected. */
export type SelectionState = 'none' | 'some' | 'all'

/** One row's item; its key is unique in the list and differs from every group id. */
export interface SelectionListItem {
  readonly key: string
}

/** Items under one header. */
export interface SelectionListGroup<T extends SelectionListItem> {
  readonly id: string
  /** Shown items. A group without items is one line, which its header ticks. */
  readonly items: readonly T[]
  /** The header stands for nothing that can be selected, so it has no checkbox. */
  readonly inert?: boolean
}

/** One line of the list: a header, or an item of an open group. */
export interface SelectionListLine<T extends SelectionListItem, G extends SelectionListGroup<T>> {
  /** The group's id or the item's key. */
  readonly id: string
  readonly group: G
  /** Absent on a header, which stands for its whole group. */
  readonly item?: T
}

/** How ticked lines read and change a selection; the owner of the list decides what its headers select. */
export interface SelectionListRules<T extends SelectionListItem, G extends SelectionListGroup<T>> {
  /**
   * Tell how much of some lines is selected.
   * @param selected - the selection.
   * @param lines - lines; a header stands for its group.
   * @returns the state a three-state checkbox shows.
   */
  readonly state: (selected: ReadonlySet<string>, lines: readonly SelectionListLine<T, G>[]) => SelectionState
  /**
   * Select or clear lines.
   * @param selected - the selection before the step.
   * @param lines - lines to change; a header may come with items of its own group.
   * @param include - whether to select them.
   * @returns the selection after the step.
   */
  readonly change: (selected: ReadonlySet<string>, lines: readonly SelectionListLine<T, G>[], include: boolean) => ReadonlySet<string>
  /**
   * Swap the selection of lines.
   * @param selected - the selection before the step.
   * @param lines - lines to change.
   * @returns the selection after the step.
   */
  readonly invert: (selected: ReadonlySet<string>, lines: readonly SelectionListLine<T, G>[]) => ReadonlySet<string>
}

/**
 * Flatten groups into the lines on screen.
 * @param groups - the groups in display order.
 * @param folded - whether a group's items are hidden.
 * @returns each header followed by the items of an open group.
 */
export function selectionLines<T extends SelectionListItem, G extends SelectionListGroup<T>>(
  groups: readonly G[], folded: (group: G) => boolean,
): readonly SelectionListLine<T, G>[] {
  return groups.flatMap((group): SelectionListLine<T, G>[] => [
    { id: group.id, group },
    ...folded(group) ? [] : group.items.map(item => ({ id: item.key, group, item })),
  ])
}

/**
 * Collect the lines a range between two lines covers, both included. The header of an open group counts only as an
 * end of the range, so a range never takes a group it merely passes into; a folded group counts as a whole.
 * @param lines - the lines on screen.
 * @param from - id of one end.
 * @param to - id of the other end.
 * @returns the covered lines in display order; empty when an end is not on screen.
 */
export function linesBetween<T extends SelectionListItem, G extends SelectionListGroup<T>>(
  lines: readonly SelectionListLine<T, G>[], from: string, to: string,
): readonly SelectionListLine<T, G>[] {
  const ends = [lines.findIndex(line => line.id === from), lines.findIndex(line => line.id === to)]
  const start = Math.min(...ends)
  if (start < 0) return []
  const open = new Set(lines.flatMap(line => line.item === undefined ? [] : [line.group.id]))
  return lines.slice(start, Math.max(...ends) + 1)
    .filter(({ id, group, item }) => item !== undefined || id === from || id === to || !open.has(group.id))
}
