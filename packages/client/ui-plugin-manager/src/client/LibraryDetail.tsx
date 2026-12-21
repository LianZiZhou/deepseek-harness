/**
 * One kind's list on the Library page: one row per Skill or MCP server, listed together, by origin, or by role in a
 * project, with a filter, select mode, and bulk switches, project overrides, and Skill removal.
 */
import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type {
  CapabilityItemView, CapabilityKind, CapabilityOverrideChoice, CapabilityRef, CapabilitySkillUpdate, ConfiguredMcpServerView,
  ProjectMcpDefinitionHash, ProjectMcpServerView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { draftFromEntry, emptyDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEditOutlineRegular,
  IconEllipsisOutlineRegular, Input, Menu, Modal, SegmentedControl, Switch, Tag, Tooltip,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  filterItems, groupByProject, groupBySource, invertSelection, itemKey, projectOverride, selectAll, selectedItems,
  locallyDiscovered, sourceIdentity, toggleItems, usable, type LibraryGroup, type LibraryItemKey, type LibraryView,
} from './library-model.ts'
import type { LibraryFace } from './library-store.ts'
import { ProjectServers, RemoveServerDialog, ServerDialog, type ServerDialogState } from './LibraryMcp.tsx'
import { ResourceStatus, SkillReport, SkillTrash } from './LibraryStatus.tsx'
import css from './LibraryDetail.module.css'
import pageCss from './PluginManagerPage.module.css'

/** List props: the kind the list shows, the library dictionary, and the library face. */
export type LibraryDetailProps = PropsLocale<'capabilityLibrary'>
  & InjectFace<LibraryFace>
  & { readonly kind: CapabilityKind }

type Translate = LibraryDetailProps['t']

const SKELETON_ROWS = 4

/**
 * Render the library list of one kind, reading the listing on first display.
 * @param props - the kind, the dictionary, and the library face.
 * @returns the list with its controls; a new kind starts with fresh local dialogs.
 */
export function LibraryDetail(props: LibraryDetailProps): ReactNode {
  const { ensure } = props
  const workspaceId = props.usePreferences(state => state.workspaceId)
  useEffect(() => { ensure() }, [ensure])
  return <LibraryPage key={`${props.kind}:${workspaceId ?? ''}`} {...props} />
}

function LibraryPage({ kind, ...props }: LibraryDetailProps): ReactNode {
  const { t, setSelected: setSelectedOf, setGlobal, setOverride, setProject, setView, setFilter, setSelecting, removeSkills } = props
  const library = props.useLibrary(state => state)
  const prefs = props.usePreferences(state => state)
  const selection = props.useSelection(state => state)
  const workspaces = props.useWorkspaces(state => state.items)
  const viewId = useId()
  const layerId = useId()
  const collectionId = useId()
  const [collection, setCollection] = useState<'all' | 'library' | 'local'>('all')
  const [source, setSource] = useState('')
  const [status, setStatus] = useState('')
  const busy = library.busy || library.checkingUpdates
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [serverDialog, setServerDialog] = useState<ServerDialogState | undefined>(undefined)
  const [removingServer, setRemovingServer] = useState<string | undefined>(undefined)
  const configured = library.configured?.available === true ? library.configured : undefined
  const configuredServers = useMemo(
    () => new Map((configured?.servers ?? []).map(server => [server.name, server] as const)),
    [configured],
  )
  const serverNames = useMemo(
    () => library.items.filter(item => item.kind === 'mcp' && item.present).map(item => item.name),
    [library.items],
  )

  const project = prefs.workspaceId === null ? undefined : workspaces.find(workspace => workspace.workspaceId === prefs.workspaceId)
  const listedProject = library.workspaceId !== undefined && library.workspaceId === prefs.workspaceId ? project : undefined
  const items = useMemo(() => library.items.filter(item => item.kind === kind), [library.items, kind])
  const filter = selection.filter[kind]
  const projectServers = useMemo(() => new Map(library.projectMcp?.servers.map(server => [server.name, server])), [library.projectMcp])
  const sources = useMemo(() => [
    { id: '', label: t('view.all') },
    ...groupBySource(items, prefs.groupNames, t('source.unknown')).map(group => ({
      id: group.id, label: group.detail === undefined ? group.label : `${group.label} · ${group.detail}`,
    })),
  ], [items, prefs.groupNames, t])
  const statuses = [
    { id: '', label: t('view.all') },
    { id: 'active', label: t('status.active') },
    { id: 'inactive', label: t('status.inactive') },
    { id: 'missing', label: t('badge.missing') },
    ...kind === 'skill' ? [
      { id: 'update', label: t('update.available') },
      { id: 'conflict', label: t('status.conflict') },
    ] : [{ id: 'untrusted', label: t('project.untrusted') }],
  ]
  const matching = useMemo(() => {
    const bySource = source !== '' && sources.some(entry => entry.id === source)
    return filterItems(items, filter, t('source.unknown')).filter((item) => {
      if (collection !== 'all' && locallyDiscovered(item) !== (collection === 'local')) return false
      if (bySource && `source:${sourceIdentity(item.source).key}` !== source) return false
      const server = item.scope === 'project' ? projectServers.get(item.name) : undefined
      if (status === 'active') return usable(item, server)
      if (status === 'inactive') return !usable(item, server)
      if (status === 'untrusted') return server !== undefined && server.trust !== 'trusted'
      if (status === 'missing') return !item.present
      if (status === 'conflict') return (item.skill?.conflicts.length ?? 0) > 0
      if (status === 'update') return library.updates[item.name]?.state === 'update-available'
      return true
    })
  }, [items, filter, t, collection, source, sources, status, projectServers, library.updates])
  const selecting = selection.selecting[kind]
  const visibleServers = useMemo(() => {
    if (kind !== 'mcp' || (filter.trim() === '' && source === '' && status === '')) return undefined
    return new Set(matching.map(item => item.name))
  }, [kind, matching, filter, source, status])
  const selected = useMemo(() => selectedItems(items, selection.selected), [items, selection.selected])
  const selectedKeys = useMemo(() => new Set(selection.selected), [selection.selected])
  const removable = useMemo(() => selected.filter(item => item.removable), [selected])
  const updatable = useMemo(() => selected.filter(item => library.updates[item.name]?.state === 'update-available'), [selected, library.updates])
  const view: LibraryView = prefs.view === 'project' && listedProject === undefined ? 'all' : prefs.view

  const groups: readonly LibraryGroup[] = useMemo(() => {
    if (view === 'source') return groupBySource(matching, prefs.groupNames, t('source.unknown'))
    if (view === 'project' && listedProject !== undefined) {
      return groupByProject(matching, {
        provided: t(kind === 'skill' ? 'group.provided.skill' : 'group.provided.mcp'),
        overridden: t('group.overridden', { project: listedProject.title }),
        inherited: t('group.inherited'),
      })
    }
    return [{ id: 'all', label: '', renamable: false, items: matching }]
  }, [view, matching, prefs.groupNames, listedProject, kind, t])
  const collapsed = useMemo(() => {
    const prefix = `${kind}|`
    return new Set(prefs.collapsed.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)))
  }, [kind, prefs.collapsed])
  const groupIds = useMemo(() => groups.map(group => group.id), [groups])
  const { setGroupsCollapsed } = props
  const foldGroups = useCallback((fold: boolean) => {
    setGroupsCollapsed(kind, groupIds, fold)
  }, [setGroupsCollapsed, kind, groupIds])

  const firstWorkspace = workspaces[0]?.workspaceId
  const chooseView = useCallback((next: LibraryView): void => {
    setView(next)
    if (next === 'project' && prefs.workspaceId === null && firstWorkspace !== undefined) setProject(firstWorkspace)
  }, [setView, setProject, prefs.workspaceId, firstWorkspace])
  const chooseProject = useCallback((id: string): void => {
    setProject(workspaces.find(workspace => workspace.workspaceId === id)?.workspaceId ?? null)
  }, [setProject, workspaces])
  const changeFilter = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setFilter(kind, event.target.value)
  }, [setFilter, kind])
  const toggleSelecting = useCallback((): void => { setSelecting(kind, !selecting) }, [setSelecting, kind, selecting])
  const setSelected = useCallback((next: readonly LibraryItemKey[]): void => { setSelectedOf(kind, next) }, [setSelectedOf, kind])
  const chooseCollection = useCallback((next: 'all' | 'library' | 'local'): void => {
    setSelected([])
    setCollection(next)
  }, [setSelected])
  const selectItems = useCallback((list: readonly CapabilityItemView[], include: boolean): void => {
    setSelected(toggleItems(selection.selected, list, include))
  }, [setSelected, selection.selected])
  const setItemGlobal = useCallback((item: CapabilityItemView, enabled: boolean): void => {
    setGlobal([refOf(item)], enabled)
  }, [setGlobal])
  const setItemOverride = useCallback((item: CapabilityItemView, value: CapabilityOverrideChoice): void => {
    setOverride([refOf(item)], value)
  }, [setOverride])
  const removeItem = useCallback((item: CapabilityItemView): void => {
    setSelected(toggleItems(selection.selected.filter(key => !key.startsWith(`${kind}:`)), [item], true))
    setConfirmRemove(true)
  }, [setSelected, selection.selected, kind])
  const { checkUpdates, updateSkills } = props
  const check = useCallback((): void => {
    checkUpdates(selecting ? selected.map(item => item.name) : undefined)
  }, [checkUpdates, selecting, selected])
  const chooseSource = useCallback((id: string): void => { setSelected([]); setSource(id) }, [setSelected])
  const chooseStatus = useCallback((id: string): void => { setSelected([]); setStatus(id) }, [setSelected])
  const bulk = useMemo(() => ({
    all: () => { setSelected(selectAll(selection.selected, matching)) },
    invert: () => { setSelected(invertSelection(selection.selected, matching)) },
    clear: () => { setSelected([]) },
    on: () => { setGlobal(selected.map(refOf), true) },
    off: () => { setGlobal(selected.map(refOf), false) },
    override: (id: string) => { setOverride(selected.map(refOf), overrideChoice(id)) },
    update: () => { updateSkills(updatable.map(item => item.name)) },
    remove: () => { setConfirmRemove(true) },
  }), [setSelected, setGlobal, setOverride, selection.selected, matching, selected, updateSkills, updatable])
  const { saveServer, removeServer, trustProjectServers, revokeProjectServers } = props
  const openAdd = useCallback((): void => { setServerDialog({ mode: 'add', initial: emptyDraft() }) }, [])
  const editServer = useCallback((server: ConfiguredMcpServerView): void => {
    setServerDialog({ mode: 'edit', initial: draftFromEntry(server.name, server.entry), server })
  }, [])
  const closeServerDialog = useCallback((): void => { setServerDialog(undefined) }, [])
  const closeRemoveServer = useCallback((): void => { setRemovingServer(undefined) }, [])
  const confirmRemoveServer = useCallback((): void => {
    if (removingServer !== undefined) removeServer(removingServer)
    setRemovingServer(undefined)
  }, [removeServer, removingServer])
  const trustServer = useCallback((server: { readonly name: string; readonly hash: ProjectMcpDefinitionHash }): void => {
    trustProjectServers([{ name: server.name, hash: server.hash }])
  }, [trustProjectServers])
  const revokeServer = useCallback((server: { readonly name: string }): void => {
    revokeProjectServers([server.name])
  }, [revokeProjectServers])
  const closeRemove = useCallback((): void => { setConfirmRemove(false) }, [])
  const confirmRemoval = useCallback((): void => {
    setConfirmRemove(false)
    removeSkills(removable.map(item => item.name))
  }, [removeSkills, removable])

  let body: ReactNode
  if (library.status === 'idle' || library.status === 'loading') {
    body = <ListSkeleton label={t('loading')} />
  } else if (library.status === 'error') {
    body = (
      <p className={css.notice} role="alert">
        {t('loadFailed')}
        <Button variant="outline" size="sm" onClick={props.reload}>{t('retry')}</Button>
      </p>
    )
  } else if (items.length === 0) {
    body = <p className={css.empty}>{t(kind === 'skill' ? 'empty.skill' : 'empty.mcp')}</p>
  } else if (matching.length === 0) {
    body = <p className={css.empty}>{t('filter.empty')}</p>
  } else {
    body = groups.map(group => (
      <GroupBlock
        key={group.id}
        kind={kind}
        group={group}
        grouped={view !== 'all'}
        collapsed={collapsed.has(group.id)}
        selecting={selecting}
        selectedKeys={selectedKeys}
        project={listedProject}
        projectServers={projectServers}
        busy={busy}
        t={t}
        onToggle={props.toggleGroup}
        onRename={props.renameGroup}
        onSelectItems={selectItems}
        onSetGlobal={setItemGlobal}
        onSetOverride={setItemOverride}
        onRemove={removeItem}
        configured={configuredServers}
        onEditServer={editServer}
        onRemoveServer={setRemovingServer}
        updates={library.updates}
        onUpdate={updateSkills}
      />
    ))
  }

  const projectChoices: MenuEntry[] = useMemo(() => [
    { id: '', label: t('project.none') },
    ...workspaces.map(workspace => ({ id: workspace.workspaceId, label: workspace.title })),
  ], [workspaces, t])
  const filterLabel = t(kind === 'skill' ? 'filter.skill' : 'filter.mcp', { count: String(items.length) })

  return (
    <section className={css.page} data-capability-library={kind} aria-busy={library.busy || undefined}>
      <header className={css.head}>
        <h2 className={css.title}>
          {t(kind === 'skill' ? 'entry.skill' : 'entry.mcp')}
          {library.status === 'ready' ? <span className={css.count}>{items.length}</span> : null}
        </h2>
        <p className={css.description}>{t(kind === 'skill' ? 'description.skill' : 'description.mcp')}</p>
        {kind === 'skill' && library.status === 'ready'
          ? (
            <div className={css.headActions}>
              <Button variant="outline" size="sm" disabled={busy || (selecting && selected.length === 0)} onClick={check}>
                {t(library.checkingUpdates ? 'update.checking' : 'update.check')}
              </Button>
            </div>
          )
          : null}
        {kind === 'mcp' && library.status === 'ready'
          ? (
            <div className={css.headActions}>
              {configured === undefined
                ? <span className={css.layerHint}>{t('mcp.unavailable')}</span>
                : <Button variant="outline" size="sm" disabled={library.busy} onClick={openAdd}>{t('mcp.add')}</Button>}
            </div>
          )
          : null}
      </header>

      <div className={css.controls}>
        <SegmentedControl<LibraryView>
          id={viewId}
          className={css.views}
          label={t('view.label')}
          value={view}
          onChange={chooseView}
          options={[
            { value: 'all', label: t('view.all') },
            { value: 'source', label: t('view.source') },
            { value: 'project', label: t('view.project'), disabled: workspaces.length === 0 },
          ]}
        />
        <ChoiceMenu label={t('project.label')} value={project?.title ?? t('project.none')} items={projectChoices} onSelect={chooseProject} />
        <Button variant="ghost" size="sm" disabled={busy} onClick={props.reload}>{t('refresh')}</Button>
      </div>

      {listedProject === undefined
        ? null
        : (
          <div className={css.layer}>
            <span className={css.layerLabel}>{t('layer.label')}</span>
            <SegmentedControl<'private' | 'shared'>
              id={layerId}
              className={css.layerControl}
              label={t('layer.label')}
              value={prefs.layer}
              onChange={props.setLayer}
              options={[{ value: 'private', label: t('layer.private') }, { value: 'shared', label: t('layer.shared') }]}
            />
            <span className={css.layerHint}>
              {prefs.layer === 'private'
                ? t('layer.privateHint')
                : t('layer.sharedHint', { path: `${library.projectRoot ?? listedProject.path}/.dsh/capabilities.json` })}
            </span>
          </div>
        )}
      <Checkbox className={css.applyNow} label={t('applyNow')} checked={prefs.applyNow} onChange={props.setApplyNow} />

      {library.failure === null ? null : (
        <p className={css.notice} role="alert" data-library-failure>
          {t('operationFailed', { reason: library.failure })}
          <Button variant="ghost" size="sm" onClick={props.dismissFailure}>{t('dismiss')}</Button>
        </p>
      )}
      {kind === 'skill' && library.report !== undefined
        ? <SkillReport report={library.report} onDismiss={props.dismissFailure} t={t} />
        : null}

      <div className={css.controls}>
        <SegmentedControl
          id={collectionId}
          className={css.collections}
          label={t('filter.collection')}
          value={collection}
          onChange={chooseCollection}
          options={[
            { value: 'all', label: t('view.all') },
            { value: 'library', label: t('filter.library') },
            { value: 'local', label: t('filter.local') },
          ]}
        />
        <ChoiceMenu label={t('filter.source')} value={sources.find(item => item.id === source)?.label ?? t('view.all')}
          items={sources} onSelect={chooseSource} />
        <ChoiceMenu label={t('filter.status')} value={statuses.find(item => item.id === status)?.label ?? t('view.all')}
          items={statuses} onSelect={chooseStatus} />
      </div>
      {collection === 'local' ? (
        <span className={css.description}>{t(kind === 'skill' ? 'local.hint' : 'local.mcpHint')}</span>
      ) : null}

      <div className={css.filterRow}>
        <Input type="search" className={css.filter as string} placeholder={filterLabel} aria-label={filterLabel} value={filter} onChange={changeFilter} />
        {kind === 'skill' && view === 'source' && library.status === 'ready' && (
          <GroupFoldActions ids={groupIds} collapsed={collapsed} onFold={foldGroups} t={t} />
        )}
        <Button variant="outline" size="sm" aria-pressed={selecting} onClick={toggleSelecting}>
          {t(selecting ? 'select.done' : 'select.start')}
        </Button>
      </div>

      {selecting
        ? (
          <SelectionBar
            kind={kind}
            count={selected.length}
            removable={removable.length}
            updatable={updatable.length}
            project={listedProject}
            busy={busy}
            t={t}
            actions={bulk}
          />
        )
        : null}

      <div className={css.list}>{body}</div>
      {kind === 'skill' && library.trash !== undefined
        ? <SkillTrash trash={library.trash} busy={busy} onRestore={props.restoreSkill} t={t} />
        : null}

      {kind === 'mcp' && listedProject !== undefined && collection !== 'library'
        ? (
          <ProjectServers project={library.projectMcp} visible={visibleServers} failure={library.projectMcpFailure}
            busy={library.busy} t={t}
            onTrust={trustServer} onRevoke={revokeServer} onImport={props.importProjectServers} />
        )
        : null}
      {serverDialog === undefined
        ? null
        : (
          <ServerDialog state={serverDialog} busy={library.busy} t={t} onSave={saveServer} onClose={closeServerDialog}
            taken={serverNames.filter(name => serverDialog.mode === 'add' || name !== serverDialog.initial.name)} />
        )}
      {removingServer === undefined
        ? null
        : <RemoveServerDialog name={removingServer} t={t} onConfirm={confirmRemoveServer} onClose={closeRemoveServer} />}

      <Modal
        open={confirmRemove && removable.length > 0}
        onClose={closeRemove}
        title={t('remove.title', { count: String(removable.length) })}
        closeLabel={t('remove.close')}
        tone="warning"
        description={t('remove.description')}
        footer={(
          <>
            <Button variant="outline" onClick={closeRemove}>{t('remove.cancel')}</Button>
            <Button variant="primary" className={pageCss.dangerButton} onClick={confirmRemoval}>{t('bulk.remove')}</Button>
          </>
        )}
      >
        <ul className={css.removeList}>
          {removable.map(item => <li key={item.name}><code>{item.skill?.directory ?? item.name}</code></li>)}
        </ul>
        {selected.length > removable.length
          ? <p className={css.removeSkipped}>{t('remove.skipped', { count: String(selected.length - removable.length) })}</p>
          : null}
      </Modal>
    </section>
  )
}

function refOf(item: CapabilityItemView): CapabilityRef {
  return { kind: item.kind, name: item.name }
}

/** The bulk actions of select mode over the current selection and filter. */
interface BulkActions {
  readonly all: () => void
  readonly invert: () => void
  readonly clear: () => void
  readonly on: () => void
  readonly off: () => void
  readonly override: (id: string) => void
  readonly update: () => void
  readonly remove: () => void
}

function SelectionBar({ kind, count, removable, updatable, project, busy, t, actions }: {
  readonly kind: CapabilityKind
  readonly count: number
  readonly removable: number
  readonly updatable: number
  readonly project: WorkspaceView | undefined
  readonly busy: boolean
  readonly t: Translate
  readonly actions: BulkActions
}): ReactNode {
  const countLabel = t('select.count', { count: String(count) })
  const overrideItems: MenuEntry[] = useMemo(() => project === undefined ? [] : [
    { id: 'on', label: t('bulk.projectOn', { project: project.title }) },
    { id: 'off', label: t('bulk.projectOff', { project: project.title }) },
    { id: 'inherit', label: t('bulk.projectInherit', { project: project.title }) },
  ], [project, t])
  return (
    <div className={css.selectionBar} role="toolbar" aria-label={countLabel}>
      <span className={css.selectionCount} aria-live="polite">{countLabel}</span>
      <Button variant="ghost" size="sm" onClick={actions.all}>{t('select.all')}</Button>
      <Button variant="ghost" size="sm" onClick={actions.invert}>{t('select.invert')}</Button>
      <Button variant="ghost" size="sm" disabled={count === 0} onClick={actions.clear}>{t('select.clear')}</Button>
      <span className={css.selectionActions}>
        <Button variant="outline" size="sm" disabled={count === 0 || busy} onClick={actions.on}>{t('bulk.on')}</Button>
        <Button variant="outline" size="sm" disabled={count === 0 || busy} onClick={actions.off}>{t('bulk.off')}</Button>
        {project === undefined
          ? null
          : <ActionMenu label={t('bulk.project')} disabled={count === 0 || busy} items={overrideItems} onSelect={actions.override} />}
        {kind === 'skill' && updatable > 0 ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={actions.update}>
            {t('update.selected', { count: String(updatable) })}
          </Button>
        ) : null}
        {kind === 'skill'
          ? (
            <Button variant="outline" size="sm" className={css.removeButton} disabled={removable === 0 || busy} onClick={actions.remove}>
              {t('bulk.remove')}
            </Button>
          )
          : null}
      </span>
    </div>
  )
}

function overrideChoice(id: string): CapabilityOverrideChoice {
  return id === 'on' || id === 'off' ? id : 'inherit'
}

function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.skeleton} role="status" aria-label={label}>
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <div key={index} className={css.skeletonRow} aria-hidden="true">
          <span className={`${css.skeletonName} ${pageCss.skeletonFill}`} />
          <span className={`${css.skeletonLine} ${pageCss.skeletonFill}`} />
        </div>
      ))}
    </div>
  )
}

/** Open state of a menu anchored on one control. */
function useMenuState(onSelect: (id: string) => void): {
  readonly open: boolean
  readonly toggle: () => void
  readonly close: () => void
  readonly select: (id: string) => void
} {
  const [open, setOpen] = useState(false)
  const toggle = useCallback(() => { setOpen(state => !state) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    setOpen(false)
    onSelect(id)
  }, [onSelect])
  return { open, toggle, close, select }
}

/**
 * 只切换当前筛选下的分组，折叠不改变选择范围。
 * @param props - 可见组、已折叠的组及本视图的写入动作。
 * @returns 禁用无效操作的展开与折叠按钮。
 */
export function GroupFoldActions({ ids, collapsed, onFold, t }: {
  ids: readonly string[]
  collapsed: ReadonlySet<string>
  onFold: (fold: boolean) => void
  t: Translate
}) {
  const collapse = useCallback(() => { onFold(true) }, [onFold])
  const expand = useCallback(() => { onFold(false) }, [onFold])
  return (
    <>
      <Button size="sm" disabled={ids.every(id => collapsed.has(id))} onClick={collapse}>{t('group.collapseAll')}</Button>
      <Button size="sm" disabled={!ids.some(id => collapsed.has(id))} onClick={expand}>{t('group.expandAll')}</Button>
    </>
  )
}

/**
 * 资源库及资源选择器使用的筛选菜单。
 * @param props - 筛选名称、当前值、候选项与选择回调。
 * @returns 当前筛选按钮及其菜单。
 */
export function ChoiceMenu({ label, value, items, onSelect }: {
  readonly label: string
  readonly value: string
  readonly items: readonly MenuEntry[]
  readonly onSelect: (id: string) => void
}): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = (
    <Button
      variant="outline"
      size="sm"
      className={css.choice}
      aria-haspopup="menu"
      aria-expanded={menu.open}
      aria-label={`${label}: ${value}`}
      onClick={menu.toggle}
    >
      <span className={css.choiceLabel}>{label}</span>
      <span className={css.choiceValue}>{value}</span>
      <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
    </Button>
  )
  return <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end" />
}

/** A labeled button, or an icon button with a tooltip, that opens a menu of actions. */
function ActionMenu({ label, items, disabled, onSelect, iconOnly = false }: {
  readonly label: string
  readonly items: readonly MenuEntry[]
  readonly disabled?: boolean
  readonly onSelect: (id: string) => void
  readonly iconOnly?: boolean
}): ReactNode {
  const menu = useMenuState(onSelect)
  const anchor = iconOnly
    ? (
      <Tooltip label={label} side="bottom" delayMs={300} portal>
        <button
          type="button"
          className={css.more}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={menu.open}
          disabled={disabled}
          onClick={menu.toggle}
        >
          <IconEllipsisOutlineRegular size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    )
    : (
      <Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} onClick={menu.toggle}>
        {label}
        <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
      </Button>
    )
  return <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end" />
}

interface GroupBlockProps {
  readonly kind: CapabilityKind
  readonly group: LibraryGroup
  readonly grouped: boolean
  readonly collapsed: boolean
  readonly selecting: boolean
  readonly selectedKeys: ReadonlySet<LibraryItemKey>
  readonly project: WorkspaceView | undefined
  readonly busy: boolean
  readonly t: Translate
  readonly onToggle: (kind: CapabilityKind, groupId: string) => void
  readonly onRename: (groupId: string, name: string) => void
  readonly onSelectItems: (items: readonly CapabilityItemView[], include: boolean) => void
  readonly onSetGlobal: (item: CapabilityItemView, enabled: boolean) => void
  readonly onSetOverride: (item: CapabilityItemView, value: CapabilityOverrideChoice) => void
  readonly onRemove: (item: CapabilityItemView) => void
  readonly configured: ReadonlyMap<string, ConfiguredMcpServerView>
  readonly projectServers: ReadonlyMap<string, ProjectMcpServerView>
  readonly onEditServer: (server: ConfiguredMcpServerView) => void
  readonly onRemoveServer: (name: string) => void
  readonly updates: Readonly<Record<string, CapabilitySkillUpdate>>
  readonly onUpdate: LibraryFace['updateSkills']
}

function GroupBlock(props: GroupBlockProps): ReactNode {
  const { kind, group, grouped, collapsed, selecting, selectedKeys, t, onToggle, onRename, onSelectItems } = props
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(group.label)
  const chosen = group.items.filter(item => selectedKeys.has(itemKey(item))).length
  const finish = useCallback((save: boolean): void => {
    if (save) onRename(group.id, draft)
    setRenaming(false)
  }, [onRename, group.id, draft])
  const changeDraft = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setDraft(event.target.value) }, [])
  const keyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') finish(true)
    else if (event.key === 'Escape') finish(false)
  }, [finish])
  const blur = useCallback((): void => { finish(true) }, [finish])
  const selectGroup = useCallback((include: boolean): void => { onSelectItems(group.items, include) }, [onSelectItems, group.items])
  const rows = (
    <ul className={css.rows}>
      {group.items.map(item => (
        <ItemRow
          key={itemKey(item)}
          item={item}
          selecting={selecting}
          selected={selectedKeys.has(itemKey(item))}
          project={props.project}
          busy={props.busy}
          t={t}
          onSelect={onSelectItems}
          onSetGlobal={props.onSetGlobal}
          onSetOverride={props.onSetOverride}
          onRemove={props.onRemove}
          server={item.kind === 'mcp' && item.globalSwitch === 'mcp-manager' ? props.configured.get(item.name) : undefined}
          projectServer={item.kind === 'mcp' && item.scope === 'project' ? props.projectServers.get(item.name) : undefined}
          onEditServer={props.onEditServer}
          onRemoveServer={props.onRemoveServer}
          update={item.kind === 'skill' ? props.updates[item.name] : undefined}
          onUpdate={props.onUpdate}
        />
      ))}
    </ul>
  )
  if (!grouped) return rows
  const renameLabel = t('group.rename', { name: group.label })
  return (
    <section className={css.group} data-library-group={group.id}>
      <div className={css.groupHead}>
        {selecting
          ? (
            <Checkbox
              className={css.check}
              label={t('select.item', { name: group.label })}
              checked={chosen > 0 && chosen === group.items.length}
              indeterminate={chosen > 0 && chosen < group.items.length}
              onChange={selectGroup}
            />
          )
          : null}
        {renaming
          ? (
            <Input
              className={css.renameInput as string}
              aria-label={t('group.name')}
              value={draft}
              autoFocus
              onChange={changeDraft}
              onKeyDown={keyDown}
              onBlur={blur}
            />
          )
          : (
            <button
              type="button"
              className={css.groupToggle}
              aria-expanded={!collapsed}
              aria-label={t('group.toggle', { name: group.label })}
              onClick={() => { onToggle(kind, group.id) }}
            >
              {collapsed
                ? <IconChevronRightOutlineRegular size={12} aria-hidden="true" />
                : <IconChevronDownOutlineRegular size={12} aria-hidden="true" />}
              <span className={css.groupName}>{group.label}</span>
              <span className={css.count}>{group.items.length}</span>
            </button>
          )}
        {group.detail === undefined || renaming ? null : <span className={css.groupDetail} title={group.detail}>{group.detail}</span>}
        {group.renamable && !renaming
          ? (
            <Tooltip label={renameLabel} side="bottom" delayMs={300} portal>
              <button type="button" className={css.more} aria-label={renameLabel} onClick={() => { setDraft(group.label); setRenaming(true) }}>
                <IconEditOutlineRegular size={14} aria-hidden="true" />
              </button>
            </Tooltip>
          )
          : null}
      </div>
      {collapsed ? null : rows}
    </section>
  )
}

/** The tag of a Skill's latest update check: an available update, local changes that block it, or a failed check. */
function UpdateTag({ update, t }: { readonly update: CapabilitySkillUpdate | undefined; readonly t: Translate }): ReactNode {
  if (update?.state === 'update-available') return <Tag tone="info">{t('update.available')}</Tag>
  if (update?.state === 'local-changes') {
    return (
      <Tooltip label={t('update.localChangesHint')} side="bottom" delayMs={300} portal>
        <span className={css.updateTag}><Tag tone="quiet">{t('update.localChanges')}</Tag></span>
      </Tooltip>
    )
  }
  if (update?.state === 'failed') {
    return (
      <Tooltip label={update.message} side="bottom" delayMs={300} portal>
        <span className={css.updateTag}><Tag tone="warning">{t('update.failed')}</Tag></span>
      </Tooltip>
    )
  }
  if (update?.state === 'up-to-date') return <Tag tone="quiet">{t('update.current')}</Tag>
  if (update?.state === 'not-updatable') return <Tag tone="quiet">{t('update.unsupported')}</Tag>
  return null
}

const OVERRIDE_BADGES = {
  on: { private: 'badge.on', shared: 'badge.onShared' },
  off: { private: 'badge.off', shared: 'badge.offShared' },
} as const

function ItemRow({
  item, selecting, selected, project, busy, t, onSelect, onSetGlobal, onSetOverride, onRemove, server, onEditServer, onRemoveServer,
  update, onUpdate, projectServer,
}: {
  readonly item: CapabilityItemView
  readonly selecting: boolean
  readonly selected: boolean
  readonly project: WorkspaceView | undefined
  readonly busy: boolean
  readonly t: Translate
  readonly onSelect: (items: readonly CapabilityItemView[], include: boolean) => void
  readonly onSetGlobal: (item: CapabilityItemView, enabled: boolean) => void
  readonly onSetOverride: (item: CapabilityItemView, value: CapabilityOverrideChoice) => void
  readonly onRemove: (item: CapabilityItemView) => void
  /** The configured MCP manager entry the row's server edits; undefined for other items. */
  readonly server: ConfiguredMcpServerView | undefined
  readonly projectServer: ProjectMcpServerView | undefined
  readonly onEditServer: (server: ConfiguredMcpServerView) => void
  readonly onRemoveServer: (name: string) => void
  /** The Skill's latest update check; undefined until one ran or for MCP servers. */
  readonly update: CapabilitySkillUpdate | undefined
  readonly onUpdate: LibraryFace['updateSkills']
}): ReactNode {
  const override = project === undefined ? undefined : projectOverride(item)
  const blocked = item.kind === 'skill' && (!item.present || (item.skill?.conflicts.length ?? 0) > 0)
  const actions: MenuEntry[] = useMemo(() => [
    ...project === undefined || blocked ? [] : [
      { id: 'on', label: t('bulk.projectOn', { project: project.title }) },
      { id: 'off', label: t('bulk.projectOff', { project: project.title }) },
      { id: 'inherit', label: t('bulk.projectInherit', { project: project.title }), disabled: override === undefined },
    ],
    ...server === undefined ? [] : [
      ...project === undefined ? [] : [{ type: 'separator' as const, id: 'server-separator' }],
      { id: 'edit-server', label: t('mcp.edit') },
      ...server.removable ? [{ id: 'remove-server', label: t('mcp.remove'), danger: true }] : [],
    ],
    ...update?.state === 'update-available' ? [
      ...project === undefined ? [] : [{ type: 'separator' as const, id: 'update-separator' }],
      { id: 'update', label: t('update.apply') },
    ] : [],
    ...item.removable ? [{ type: 'separator' as const, id: 'remove-separator' }, { id: 'remove', label: t('bulk.remove'), danger: true }] : [],
  ], [project, blocked, override, item.removable, server, update, t])
  const select = useCallback((include: boolean): void => { onSelect([item], include) }, [onSelect, item])
  const setGlobal = useCallback((enabled: boolean): void => { onSetGlobal(item, enabled) }, [onSetGlobal, item])
  const act = useCallback((id: string): void => {
    if (id === 'remove') onRemove(item)
    else if (id === 'update') onUpdate([item.name])
    else if (id === 'edit-server') { if (server !== undefined) onEditServer(server) }
    else if (id === 'remove-server') onRemoveServer(item.name)
    else onSetOverride(item, overrideChoice(id))
  }, [onRemove, onUpdate, onSetOverride, onEditServer, onRemoveServer, server, item])
  const overrideBadge = override === undefined || project === undefined
    ? undefined
    : t(OVERRIDE_BADGES[override.value][override.layer], { project: project.title })
  return (
    <li className={css.row} data-capability-item={item.name} data-state={usable(item, projectServer) ? 'on' : 'off'} data-selected={selected || undefined}>
      {selecting ? <Checkbox className={css.check} label={t('select.item', { name: item.name })} checked={selected} onChange={select} /> : null}
      <div className={css.main}>
        <span className={css.name}>{item.name}</span>
        {item.description === undefined || item.description === ''
          ? null
          : <span className={css.itemDescription} title={item.description}>{item.description}</span>}
        <ResourceStatus item={item} project={project?.title} server={projectServer} t={t} />
      </div>
      <div className={css.meta}>
        {item.bundled ? <Tag tone="neutral">{t('badge.bundled')}</Tag> : null}
        {item.scope === 'project' ? <Tag tone="info">{t('badge.project')}</Tag> : null}
        {item.present ? null : <Tag tone="warning">{t('badge.missing')}</Tag>}
        {overrideBadge === undefined ? null : <Tag tone={usable(item, projectServer) ? 'success' : 'quiet'}>{overrideBadge}</Tag>}
        <UpdateTag update={update} t={t} />
        <span className={css.calls}>{t('calls', { count: String(item.calls) })}</span>
      </div>
      <div className={css.rowEnd}>
        <Switch checked={item.globalEnabled} disabled={busy || blocked} label={t('switch', { name: item.name })} onChange={setGlobal} />
        {actions.length === 0
          ? <span className={css.moreSpace} aria-hidden="true" />
          : <ActionMenu iconOnly label={t('more', { name: item.name })} disabled={busy} items={actions} onSelect={act} />}
      </div>
    </li>
  )
}
