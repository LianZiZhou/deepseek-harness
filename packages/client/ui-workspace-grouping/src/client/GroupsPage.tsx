/**
 * The plugin's page on the Plugins page: the group list with batch selection, renaming, ordering, and deletion, and
 * each group's members with batch removal, moving, and adding.
 */
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, Checkbox, IconLayersOutlineRegular, IconSearchOutlineRegular, IconTriangleRightFillRegular, Input, Menu, Modal, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { WorkspaceGroupRecord } from '../types.ts'
import { groupMemberRows, memberCandidates, memberKey, type MemberRow } from './members.ts'
import type { GroupingState } from './model.ts'
import {
  assignMembers, createGroup, deleteGroups, moveGroups, pruneMembers, renameGroup, type GroupMemberRef,
} from './operations.ts'
import css from './GroupsPage.module.css'

/** Group state, the Workspace and Session lists, and the group editor supplied by the plugin. */
export interface GroupsPageInjected {
  hooks: {
    grouping: HostObservable<GroupingState>
    workspaceList: HostObservable<WorkspaceSnapshot>
    sessionList: HostObservable<SessionListState>
  }
  /**
   * Queue one edit of the group list.
   * @param change - pure edit computed from the current groups.
   * @returns settlement once stored; rejects when the Host refused it.
   */
  edit: (change: (records: readonly WorkspaceGroupRecord[]) => WorkspaceGroupRecord[]) => Promise<void>
  /** @returns a new opaque group identity. */
  newGroupId: () => string
}

/** Props of the plugin's Plugins page entry. */
export type GroupsPageProps = PropsRuntime<'plugins.item'> & PropsLocale<'workspaceGrouping'> & InjectFace<GroupsPageInjected>

type Translate = GroupsPageProps['t']

/** Toggle one key in a set held in React state. */
function toggled(current: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  const next = new Set(current)
  if (on) next.add(key)
  else next.delete(key)
  return next
}

/**
 * Render the one-line summary, or the page that manages the groups.
 * @param props - the view, group state, lists, editor, and locale.
 * @returns the summary text or the page.
 */
export function GroupsPage({ view, useGrouping, useWorkspaceList, useSessionList, edit, newGroupId, t }: GroupsPageProps): ReactNode {
  const state = useGrouping(value => value)
  const workspaces = useWorkspaceList(value => value)
  const sessions = useSessionList(value => value)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState(false)
  const [renaming, setRenaming] = useState<WorkspaceGroupRecord | null>(null)
  const [adding, setAdding] = useState<WorkspaceGroupRecord | null>(null)
  const records = state.records
  const liveSelection = useMemo(() => records.filter(record => selected.has(record.id)).map(record => record.id), [records, selected])
  const run = useCallback((change: (records: readonly WorkspaceGroupRecord[]) => WorkspaceGroupRecord[]): void => {
    setFailed(false)
    edit(change).catch(() => { setFailed(true) })
  }, [edit])
  const addGroup = useCallback((): void => {
    const id = newGroupId()
    run(current => createGroup(current, id, t('group.defaultTitle', { n: current.length + 1 })))
    setExpanded(current => toggled(current, id, true))
  }, [newGroupId, run, t])
  const selectAll = useCallback((on: boolean): void => {
    setSelected(on ? new Set(records.map(record => record.id)) : new Set())
  }, [records])
  const moveUp = useCallback(() => { run(current => moveGroups(current, liveSelection, -1)) }, [liveSelection, run])
  const moveDown = useCallback(() => { run(current => moveGroups(current, liveSelection, 1)) }, [liveSelection, run])
  const deleteSelected = useCallback(() => {
    run(current => deleteGroups(current, liveSelection))
    setSelected(new Set())
  }, [liveSelection, run])
  const selectGroup = useCallback((id: string, on: boolean) => { setSelected(current => toggled(current, id, on)) }, [])
  const toggleGroup = useCallback((id: string) => { setExpanded(current => toggled(current, id, !current.has(id))) }, [])
  const deleteGroup = useCallback((id: string) => { run(current => deleteGroups(current, [id])) }, [run])
  const closeRename = useCallback(() => { setRenaming(null) }, [])
  const saveRename = useCallback((title: string) => {
    if (renaming === null) return
    run(current => renameGroup(current, renaming.id, title))
    setRenaming(null)
  }, [renaming, run])
  const closeAdd = useCallback(() => { setAdding(null) }, [])
  const addMembers = useCallback((members: readonly GroupMemberRef[]) => {
    if (adding === null) return
    run(current => assignMembers(current, members, adding.id))
    setExpanded(current => toggled(current, adding.id, true))
    setAdding(null)
  }, [adding, run])
  if (view === 'summary') return t('description')
  const disabled = !state.editable
  const allSelected = records.length > 0 && liveSelection.length === records.length
  return (
    <div className={css.page}>
      <div className={css.toolbar}>
        <Button variant="primary" size="sm" disabled={disabled} onClick={addGroup}>{t('group.new')}</Button>
        {records.length > 0 && (
          <>
            <Checkbox
              className={css.selectAll}
              label={t('groups.selectAll')}
              checked={allSelected}
              indeterminate={liveSelection.length > 0 && !allSelected}
              disabled={disabled}
              onChange={selectAll}
            />
            <span className={css.spacer} />
            <Button variant="outline" size="sm" disabled={disabled || liveSelection.length === 0} onClick={moveUp}>
              {t('groups.moveUp')}
            </Button>
            <Button variant="outline" size="sm" disabled={disabled || liveSelection.length === 0} onClick={moveDown}>
              {t('groups.moveDown')}
            </Button>
            <Button variant="outline" size="sm" className={css.danger} disabled={disabled || liveSelection.length === 0}
              onClick={deleteSelected}>{t('groups.deleteSelected', { n: liveSelection.length })}</Button>
          </>
        )}
      </div>
      {!state.loading && !state.editable && <div className={css.error} role="alert">{t('error.unavailable')}</div>}
      {failed && <div className={css.error} role="alert">{t('error.save')}</div>}
      {records.length === 0 && !state.loading && <div className={css.empty}>{t('groups.empty')}</div>}
      <div className={css.groups}>
        {records.map(record => (
          <GroupCard
            key={record.id}
            record={record}
            records={records}
            members={groupMemberRows(record, workspaces, sessions)}
            selected={selected.has(record.id)}
            expanded={expanded.has(record.id)}
            disabled={disabled}
            onSelect={selectGroup}
            onToggle={toggleGroup}
            onRename={setRenaming}
            onAdd={setAdding}
            onDelete={deleteGroup}
            run={run}
            t={t}
          />
        ))}
      </div>
      {renaming !== null && (
        <RenameDialog key={renaming.id} title={renaming.title} onClose={closeRename} onSave={saveRename} t={t} />
      )}
      {adding !== null && (
        <AddMembersDialog
          key={adding.id}
          target={adding}
          records={records}
          workspaces={workspaces}
          sessions={sessions}
          onClose={closeAdd}
          onAdd={addMembers}
          t={t}
        />
      )}
    </div>
  )
}

/** Kind or missing marker of one member row. */
function memberLabel(row: MemberRow, t: Translate): string {
  if (row.missing) return t('members.missing')
  return row.ref.kind === 'workspace' ? t('members.workspace') : t('members.session')
}

/** Label of one member or candidate row. */
function rowTitle(row: MemberRow, t: Translate): string {
  return row.title === '' ? t('session.untitled') : row.title
}

/**
 * One checkable member or candidate row.
 * @param props - the row, whether it is checked or disabled, its marker and detail, the toggle, and the locale seat.
 * @returns the row.
 */
function MemberCheckRow({ row, checked, disabled = false, marker, onToggle, t }: {
  row: MemberRow
  checked: boolean
  disabled?: boolean
  marker?: string | undefined
  onToggle: (key: string, on: boolean) => void
  t: Translate
}): ReactNode {
  const key = memberKey(row.ref)
  const change = useCallback((on: boolean) => { onToggle(key, on) }, [key, onToggle])
  const title = rowTitle(row, t)
  return (
    <div className={clsx(css.member, row.missing && css.missing)}>
      <Checkbox className={css.memberTitle} label={title} checked={checked} disabled={disabled}
        title={t('members.select', { name: title })} onChange={change} />
      {marker !== undefined && <span className={css.memberKind}>{marker}</span>}
      {row.detail !== undefined && <span className={css.memberDetail}>{row.detail}</span>}
    </div>
  )
}

/**
 * One group: its selection, title, member count, and actions, then its members while expanded.
 * @param props - the group, every group (for moving members), its member rows, its state, and its actions.
 * @returns the card.
 */
function GroupCard({
  record, records, members, selected, expanded, disabled, onSelect, onToggle, onRename, onAdd, onDelete, run, t,
}: {
  record: WorkspaceGroupRecord
  records: readonly WorkspaceGroupRecord[]
  members: readonly MemberRow[]
  selected: boolean
  expanded: boolean
  disabled: boolean
  onSelect: (id: string, on: boolean) => void
  onToggle: (id: string) => void
  onRename: (record: WorkspaceGroupRecord) => void
  onAdd: (record: WorkspaceGroupRecord) => void
  onDelete: (id: string) => void
  run: (change: (records: readonly WorkspaceGroupRecord[]) => WorkspaceGroupRecord[]) => void
  t: Translate
}): ReactNode {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [moveOpen, setMoveOpen] = useState(false)
  const chosen = useMemo(() => members.filter(row => checked.has(memberKey(row.ref))), [checked, members])
  const missing = useMemo(() => members.filter(row => row.missing), [members])
  const allChecked = members.length > 0 && chosen.length === members.length
  const refs = useMemo(() => chosen.map(row => row.ref), [chosen])
  const otherGroups = records.filter(other => other.id !== record.id)
  const select = useCallback((on: boolean) => { onSelect(record.id, on) }, [onSelect, record.id])
  const rename = useCallback(() => { onRename(record) }, [onRename, record])
  const add = useCallback(() => { onAdd(record) }, [onAdd, record])
  const remove = useCallback(() => { onDelete(record.id) }, [onDelete, record.id])
  const setCollaboration = useCallback((collaboration: boolean) => {
    run(current => current.map(group => group.id === record.id ? { ...group, collaboration } : group))
  }, [record.id, run])
  const checkAll = useCallback((on: boolean) => {
    setChecked(on ? new Set(members.map(row => memberKey(row.ref))) : new Set())
  }, [members])
  const checkMember = useCallback((key: string, on: boolean) => { setChecked(current => toggled(current, key, on)) }, [])
  const ungroupChosen = useCallback(() => {
    run(current => assignMembers(current, refs, null))
    setChecked(new Set())
  }, [refs, run])
  const closeMove = useCallback(() => { setMoveOpen(false) }, [])
  const toggleMove = useCallback(() => { setMoveOpen(open => !open) }, [])
  const moveChosen = useCallback((id: string) => {
    setMoveOpen(false)
    run(current => assignMembers(current, refs, id))
    setChecked(new Set())
  }, [refs, run])
  const pruneMissing = useCallback(() => {
    const gone = new Set(missing.map(row => memberKey(row.ref)))
    run(current => pruneMembers(current, member => !gone.has(memberKey(member))))
    setChecked(new Set())
  }, [missing, run])
  return (
    <div className={clsx(css.group, selected && css.groupSelected)} data-group-id={record.id}>
      <div className={css.groupHeader}>
        <button
          type="button"
          className={css.expand}
          aria-expanded={expanded}
          aria-label={expanded ? t('group.collapse', { name: record.title }) : t('group.expand', { name: record.title })}
          onClick={() => { onToggle(record.id) }}
        >
          <IconTriangleRightFillRegular className={clsx(css.arrow, expanded && css.arrowOpen)} />
        </button>
        <span className={css.groupIcon}><IconLayersOutlineRegular /></span>
        <Checkbox className={css.groupTitle} label={record.title} checked={selected} disabled={disabled} onChange={select}
          title={t('group.select', { name: record.title })} />
        <span className={css.count}>{t('group.members', { n: members.length })}</span>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={add}>{t('group.addMembers')}</Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={rename}>{t('group.rename')}</Button>
        <Button variant="ghost" size="sm" className={css.danger} disabled={disabled} onClick={remove}>{t('group.delete')}</Button>
      </div>
      {expanded && (
        <div className={css.members}>
          <label className={css.member}>
            <Switch label={t('group.collaboration')} checked={record.collaboration} disabled={disabled} onChange={setCollaboration} />
            <span>{t('group.collaboration')}</span>
          </label>
          {members.length === 0
            ? <div className={css.empty}>{t('members.empty')}</div>
            : (
              <>
                <div className={css.memberToolbar}>
                  <Checkbox
                    label={t('members.selectAll')}
                    checked={allChecked}
                    indeterminate={chosen.length > 0 && !allChecked}
                    disabled={disabled}
                    onChange={checkAll}
                  />
                  <span className={css.spacer} />
                  <Button variant="outline" size="sm" disabled={disabled || chosen.length === 0} onClick={ungroupChosen}>
                    {t('members.remove', { n: chosen.length })}
                  </Button>
                  {otherGroups.length > 0 && (
                    <Menu
                      open={moveOpen}
                      onClose={closeMove}
                      items={otherGroups.map(other => ({ id: other.id, label: other.title, icon: <IconLayersOutlineRegular /> }))}
                      onSelect={moveChosen}
                      align="end"
                      portal
                      anchor={(
                        <Button variant="outline" size="sm" disabled={disabled || chosen.length === 0} onClick={toggleMove}>
                          {t('members.moveTo')}
                        </Button>
                      )}
                    />
                  )}
                  {missing.length > 0 && (
                    <Button variant="outline" size="sm" disabled={disabled} onClick={pruneMissing}>
                      {t('members.pruneMissing', { n: missing.length })}
                    </Button>
                  )}
                </div>
                {members.map(row => (
                  <MemberCheckRow
                    key={memberKey(row.ref)}
                    row={row}
                    checked={checked.has(memberKey(row.ref))}
                    disabled={disabled}
                    marker={memberLabel(row, t)}
                    onToggle={checkMember}
                    t={t}
                  />
                ))}
              </>
            )}
        </div>
      )}
    </div>
  )
}

/**
 * Rename one group; a blank title cannot be saved.
 * @param props - the current title, the close and save callbacks, and the locale seat.
 * @returns the dialog.
 */
export function RenameDialog({ title, onClose, onSave, t }: {
  title: string
  onClose: () => void
  onSave: (title: string) => void
  t: Translate
}): ReactNode {
  const [draft, setDraft] = useState(title)
  const composing = useRef(false)
  const trimmed = draft.trim()
  const save = useCallback((): void => { if (trimmed !== '') onSave(trimmed) }, [onSave, trimmed])
  const selectText = useCallback((e: FocusEvent<HTMLInputElement>) => { e.target.select() }, [])
  const change = useCallback((e: ChangeEvent<HTMLInputElement>) => { setDraft(e.target.value) }, [])
  const startComposition = useCallback(() => { composing.current = true }, [])
  const endComposition = useCallback(() => { composing.current = false }, [])
  const keyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || composing.current) return
    e.preventDefault()
    save()
  }, [save])
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t('rename.title')}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={trimmed === ''} onClick={save}>{t('save')}</Button>
        </>
      )}
    >
      <Input
        value={draft}
        aria-label={t('group.titleField')}
        data-modal-autofocus
        onFocus={selectText}
        onChange={change}
        onCompositionStart={startComposition}
        onCompositionEnd={endComposition}
        onKeyDown={keyDown}
      />
    </Modal>
  )
}

/**
 * Choose Workspaces and Sessions outside every Workspace to add to one group; members of other groups move.
 * @param props - the target group, every group, the lists, the close and add callbacks, and the locale seat.
 * @returns the dialog.
 */
function AddMembersDialog({ target, records, workspaces, sessions, onClose, onAdd, t }: {
  target: WorkspaceGroupRecord
  records: readonly WorkspaceGroupRecord[]
  workspaces: WorkspaceSnapshot
  sessions: SessionListState
  onClose: () => void
  onAdd: (members: readonly GroupMemberRef[]) => void
  t: Translate
}): ReactNode {
  const [query, setQuery] = useState('')
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const candidates = useMemo(
    () => memberCandidates(target.id, records, workspaces, sessions),
    [records, sessions, target.id, workspaces],
  )
  const titles = new Map(records.map(record => [record.id, record.title]))
  const search = useMemo(() => ({
    workspaces: new TextSearchIndex(candidates.workspaces, row => ({ fuzzy: [row.title], substring: [row.detail ?? ''] })),
    sessions: new TextSearchIndex(candidates.sessions, row => ({ fuzzy: [rowTitle(row, t)], substring: [row.ref.id] })),
  }), [candidates, t])
  const trimmed = query.trim()
  const shown = {
    workspaces: trimmed === '' ? candidates.workspaces : search.workspaces.search(trimmed),
    sessions: trimmed === '' ? candidates.sessions : search.sessions.search(trimmed),
  }
  const chosen = useMemo(
    () => [...candidates.workspaces, ...candidates.sessions].filter(row => checked.has(memberKey(row.ref))),
    [candidates, checked],
  )
  const toggle = useCallback((key: string, on: boolean) => { setChecked(current => toggled(current, key, on)) }, [])
  const changeQuery = useCallback((e: ChangeEvent<HTMLInputElement>) => { setQuery(e.target.value) }, [])
  const confirm = useCallback(() => { onAdd(chosen.map(row => row.ref)) }, [chosen, onAdd])
  const section = (label: string, rows: readonly MemberRow[]): ReactNode => rows.length > 0 && (
    <div className={css.addSection}>
      <div className={css.addLabel}>{label}</div>
      {rows.map(row => (
        <MemberCheckRow
          key={memberKey(row.ref)}
          row={row}
          checked={checked.has(memberKey(row.ref))}
          marker={row.groupId === undefined ? undefined : t('add.inGroup', { name: titles.get(row.groupId) ?? '' })}
          onToggle={toggle}
          t={t}
        />
      ))}
    </div>
  )
  return (
    <Modal
      open
      onClose={onClose}
      closeLabel={t('close')}
      title={t('add.title', { name: target.title })}
      contentClassName={css.addContent as string}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={chosen.length === 0} onClick={confirm}>{t('add.confirm', { n: chosen.length })}</Button>
        </>
      )}
    >
      <Input
        icon={<IconSearchOutlineRegular size={14} />}
        value={query}
        placeholder={t('add.search')}
        aria-label={t('add.search')}
        data-modal-autofocus
        onChange={changeQuery}
      />
      {section(t('add.workspaces'), shown.workspaces)}
      {section(t('add.sessions'), shown.sessions)}
      {shown.workspaces.length === 0 && shown.sessions.length === 0 && <div className={css.empty}>{t('add.none')}</div>}
    </Modal>
  )
}
