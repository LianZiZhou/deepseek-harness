/**
 * Renders the header row of one Workspace group and its search result. Group headers share the Workspace header
 * geometry; the menu target `workspaceGroup` carries the group's identity to the grouping plugin's actions.
 * @see [Workspace groups](../../../README.md#workspace-groups)
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import clsx from 'clsx'
import { IconLayersOutlineRegular, IconTriangleRightFillRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { WorkspaceGroupId, WorkspaceGroupView } from '../grouping.ts'
import css from './Rows.module.css'

/** Facts of one rendered group header. */
export interface GroupHeaderNode {
  readonly id: WorkspaceGroupId
  /** Row key of the header (`workspace-group:<id>`). */
  readonly key: string
  readonly title: string
  readonly expanded: boolean
  /** The group holds the selected Session, directly or through a member Workspace. */
  readonly containsCurrent: boolean
  /** Number of member Workspaces and Sessions the header counts. */
  readonly memberCount: number
}

/**
 * Header row of one Workspace group: icon, title, member count, and the shared context menu.
 * @param props.group - rendered header facts.
 * @param props.setGroupExpanded - expand or collapse a row by its key.
 * @param props.dropTarget - a dragged member is over the group and joins it on release.
 * @param props.onReveal - scroll the row into view and flash it after a search pick, then acknowledge it.
 * @param props.t - the browser root's locale seat.
 * @returns the header row.
 */
export function GroupHeaderRow({
  group, setGroupExpanded, dropTarget, onReveal, renderFactorySlot, useContextMenu, useContextMenuOpener, t,
}: {
  group: GroupHeaderNode
  setGroupExpanded: (key: string, expanded: boolean) => void
  dropTarget: boolean
  onReveal?: (() => void) | undefined
  t: WorkspaceBrowserProps['t']
} & Pick<WorkspaceBrowserProps, 'renderFactorySlot' | 'useContextMenu' | 'useContextMenuOpener'>) {
  const rowRef = useRef<HTMLDivElement>(null)
  const [flashing, setFlashing] = useState(false)
  useEffect(() => {
    if (onReveal === undefined) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    rowRef.current?.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' })
    setFlashing(true)
    onReveal()
  }, [onReveal])
  const { getTriggerProps } = useContextMenu()
  const menuOpener = useId()
  const menuOpen = useContextMenuOpener(opener => opener === menuOpener)
  const target = { kind: 'workspaceGroup', value: { groupId: group.id, title: group.title } } as const
  const toggle = useCallback(() => { setGroupExpanded(group.key, !group.expanded) }, [group.expanded, group.key, setGroupExpanded])
  return (
    <div
      ref={rowRef}
      className={clsx(css.projectRow, css.groupRow, menuOpen && css.menuOpen, flashing && css.revealFlash,
        dropTarget && css.groupDropTarget)}
      data-row-key={group.key}
      data-workspace-group={group.id}
      data-reveal-flash={flashing ? '' : undefined}
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) setFlashing(false) }}
      role="treeitem"
      aria-expanded={group.expanded}
      onClick={toggle}
      {...getTriggerProps(target, undefined, menuOpener)}
    >
      <span className={clsx(css.slot, css.folder, group.containsCurrent && !group.expanded && css.folderActive)}>
        <IconLayersOutlineRegular />
      </span>
      <span className={clsx(css.slot, css.chevron)}>
        <IconTriangleRightFillRegular className={clsx(css.arrow, group.expanded && css.arrowOpen)} />
      </span>
      <span className={css.projectText}>
        <span className={css.title}>{group.title}</span>
      </span>
      <span className={css.groupCount} aria-label={t('workspaceGroup.members.aria', { n: group.memberCount })}>
        {group.memberCount}
      </span>
      <span className={css.rowActions}>
        {renderFactorySlot('contextMenu.button', {
          target,
          label: t('actions.workspaceGroup.aria', { name: group.title }),
          size: 'row',
          opener: menuOpener,
        })}
      </span>
    </div>
  )
}

/**
 * One matched group in the search list.
 * @param props.group - matched group.
 * @param props.memberCount - number of the group's members the list shows.
 * @param props.onOpen - locate the group's header row.
 * @param props.t - the browser root's locale seat.
 * @returns the result row.
 */
export function GroupSearchResultItem({ group, memberCount, onOpen, t }: {
  group: WorkspaceGroupView
  memberCount: number
  onOpen: (groupId: WorkspaceGroupId) => void
  t: WorkspaceBrowserProps['t']
}) {
  return (
    <div
      className={css.searchResultRow}
      role="treeitem"
      aria-selected={false}
      data-group-result={group.id}
      onClick={() => { onOpen(group.id) }}
    >
      <span className={css.searchResultHeading}>
        <span className={clsx(css.slot, css.folder)}><IconLayersOutlineRegular /></span>
        <span className={css.searchResultTitle}>{group.title}</span>
      </span>
      <span className={css.searchResultMeta}>
        <span className={css.searchResultWorkspace}>{t('workspaceGroup.members', { n: memberCount })}</span>
      </span>
    </div>
  )
}
