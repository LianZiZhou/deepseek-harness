/**
 * The listed items of one kind: a toolbar that filters, arranges, and picks the project and the period of the call
 * counts, the items in groups or as one list, and select mode with its keys and action bar.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { CapabilityItemView, CapabilityKind, ProjectMcpServerView } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  Button, IconCheckCircleOutlineRegular, IconChevronsUpDownOutlineRegular, IconChecklistOutlineRegular, IconCloseOutlineRegular,
  IconClockOutlineRegular, IconDownloadOutlineRegular, IconFlatListOutlineRegular, IconPlayOutlineRegular, IconFolderCloseRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular, IconSlidersTwoOutlineRegular, IconTrashOutlineRegular, IconWifiOutlineRegular, Input, isBehindModal, Modal,
  SegmentedControl, Tooltip, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { draftFromEntry } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { ActionMenu, ChoiceMenu, type LibraryTranslate } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import { ProjectServers, RemoveServersDialog, type ServerDialogState } from './LibraryMcp.tsx'
import { GroupHeader, ServerRow, SkillRow, type GroupAction, type RowAction, type RowContext } from './LibraryRows.tsx'
import { SkillDialog } from './LibrarySkill.tsx'
import { SkillReport, TrashDialog } from './LibraryStatus.tsx'
import { ICON_TYPES, iconOf } from './library-icon-file.ts'
import { installable } from './library-install.ts'
import {
  callsOf, filterItems, groupByProject, groupBySource, installAddress, invertSelection, itemKey, itemSwitch, locallyDiscovered, orderGroups,
  rangeOf, selectAll, selectedItems, sortItems, toggleItems,
  type LibraryCollection, type LibraryGroup, type LibraryItemKey, type LibrarySort,
  type LibraryStatusFilter, type UsageIndex, type UsageWindow,
} from './library-model.ts'
import type { LibraryState } from './library-store.ts'
import css from './LibraryList.module.css'
import pageCss from './PluginManagerPage.module.css'

/** Listed items above which groups start folded, so the page opens with an overview. */
const FOLD_ABOVE = 20
const SKELETON_ROWS = 5

/** List props: the kind's page props and the server dialog the page owns. */
export type LibraryListProps = LibraryDetailProps & { readonly onEditServer: (state: ServerDialogState) => void }

/** Rows shown together: a group with its header, or items without one. */
interface Section {
  readonly id: string
  readonly group?: LibraryGroup
  readonly items: readonly CapabilityItemView[]
}

/** Whether a state filter keeps an item. */
function hasStatus(item: CapabilityItemView, status: LibraryStatusFilter, facts: {
  readonly library: LibraryState
  readonly usage: UsageIndex
  readonly layer: 'private' | 'shared' | undefined
  readonly server: ProjectMcpServerView | undefined
}): boolean {
  const { library, usage, layer, server } = facts
  switch (status) {
    case 'all': return true
    case 'on': return itemSwitch(item, layer).on
    case 'off': return !itemSwitch(item, layer).on
    case 'update': return library.updates[item.name]?.state === 'update-available'
    case 'unused': return callsOf(usage, itemKey(item), 'month') === 0
    case 'attention': {
      if (!item.present || (item.skill?.conflicts.length ?? 0) > 0) return true
      if (item.kind === 'skill') return ['failed', 'local-changes', 'removed'].includes(library.updates[item.name]?.state ?? '')
      if (server !== undefined) return server.trust !== 'trusted' || server.conflict !== undefined
      const state = library.servers[item.name]?.status.state ?? item.mcpStatus
      return item.globalEnabled && (state === 'failed' || state === 'waiting-credentials' || state === 'waiting-authorization')
    }
  }
}

/**
 * Render one kind's listed items.
 * @param props - the page props and the server dialog's opener.
 * @returns the toolbar, the rows, and the dialogs of their actions.
 */
export function LibraryList(props: LibraryListProps): ReactNode {
  const {
    kind, t, onEditServer, openInstall, switchItems, setSelecting, setSelected: replaceSelected, setFilter, foldGroups,
    updateSkills, checkUpdates,
    setIcon, testServers, startSignIn, copyServers, searchCatalog,
  } = props
  const library = props.useLibrary(state => state)
  const prefs = props.usePreferences(state => state)
  const selection = props.useSelection(state => state)
  const workspaces = props.useWorkspaces(state => state.items)
  const serverIcons = props.useCatalog(state => state.serverIcons)
  const catalogRead = props.useCatalog(state => state.servers.status !== 'idle')
  const [status, setStatus] = useState<LibraryStatusFilter>('all')
  const [collection, setCollection] = useState<LibraryCollection>('all')
  const [searchFolds, setSearchFolds] = useState<ReadonlySet<string>>(new Set())
  const [detail, setDetail] = useState<string>()
  const [removing, setRemoving] = useState<readonly string[]>([])
  const [trashOpen, setTrashOpen] = useState(false)
  const [iconError, setIconError] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const filterInput = useRef<HTMLInputElement>(null)
  const iconInput = useRef<HTMLInputElement>(null)
  const iconItem = useRef<CapabilityItemView>(undefined)
  const anchor = useRef<LibraryItemKey>(undefined)

  // The shipped catalog names the icons of configured servers.
  useEffect(() => { if (kind === 'mcp' && !catalogRead) searchCatalog('mcp', '') }, [kind, catalogRead, searchCatalog])

  const project = prefs.workspaceId === null ? undefined : workspaces.find(workspace => workspace.workspaceId === prefs.workspaceId)
  const listedProject = library.workspaceId !== undefined && library.workspaceId === prefs.workspaceId ? project : undefined
  const layer = listedProject === undefined ? undefined : prefs.layer
  const items = useMemo(() => library.items.filter(item => item.kind === kind), [library.items, kind])
  const usage: UsageIndex = useMemo(() => new Map(library.usage?.items.map(entry => [itemKey(entry), entry])), [library.usage])
  const projectServers = useMemo(() => new Map(library.projectMcp?.servers.map(server => [server.name, server])), [library.projectMcp])
  const configured = useMemo(
    () => new Map(library.configured?.available === true ? library.configured.servers.map(server => [server.name, server]) : []),
    [library.configured],
  )
  const origins = useMemo(() => ({ unknown: t('source.unknown'), bundled: t('source.bundled') }), [t])
  const filter = selection.filter[kind]
  const address = kind === 'skill' ? installAddress(filter) : undefined
  const narrowed = filter.trim() !== '' || status !== 'all' || collection !== 'all'
  const matching = useMemo(() => filterItems(items, filter, origins).filter(item => (
    (collection === 'all' || locallyDiscovered(item) === (collection === 'local'))
    && hasStatus(item, status, { library, usage, layer, server: item.scope === 'project' ? projectServers.get(item.name) : undefined })
  )), [items, filter, origins, collection, status, library, usage, layer, projectServers])

  const chosenSort = prefs.sort[kind]
  const sort: LibrarySort = chosenSort === 'project' && listedProject === undefined ? 'source' : chosenSort
  const sections = useMemo((): readonly Section[] => {
    if (sort === 'project' && listedProject !== undefined) {
      return groupByProject(matching, {
        provided: t(kind === 'skill' ? 'group.provided.skill' : 'group.provided.mcp'),
        overridden: t('group.overridden', { project: listedProject.title }),
        inherited: t('group.inherited'),
      }).map(group => ({ id: group.id, group, items: group.items }))
    }
    if (sort === 'source') {
      const groups = orderGroups(groupBySource(matching, prefs.groupNames, origins))
      const single = groups.filter(group => group.items.length === 1).flatMap(group => group.items)
      return [
        ...groups.filter(group => group.items.length > 1).map(group => ({ id: group.id, group, items: group.items })),
        ...single.length === 0 ? [] : [{ id: 'single', items: single }],
      ]
    }
    const sorted = sortItems(matching, sort, { usage, window: prefs.window, layer })
    const off = kind === 'mcp' && !narrowed ? sorted.filter(item => !itemSwitch(item, layer).on) : []
    if (off.length === 0) return [{ id: 'all', items: sorted }]
    const on = sorted.filter(item => itemSwitch(item, layer).on)
    return [
      ...on.length === 0 ? [] : [{ id: 'all', items: on }],
      { id: 'off', group: { id: 'off', label: t('group.off'), renamable: false, items: off }, items: off },
    ]
  }, [sort, listedProject, matching, kind, prefs.groupNames, prefs.window, t, origins, usage, layer, narrowed])
  const folded = useCallback((id: string): boolean => {
    if (narrowed) return searchFolds.has(id)
    return prefs.folds[`${kind}|${id}`] ?? (id === 'off' || matching.length > FOLD_ABOVE)
  }, [narrowed, searchFolds, prefs.folds, kind, matching.length])
  const groupIds = useMemo(() => sections.flatMap(section => section.group === undefined ? [] : [section.id]), [sections])
  const order = useMemo(
    () => sections.flatMap(section => section.group !== undefined && folded(section.id) ? [] : section.items.map(itemKey)),
    [sections, folded],
  )
  const fold = useCallback((ids: readonly string[], closed: boolean): void => {
    if (!narrowed) {
      foldGroups(kind, ids, closed)
      return
    }
    setSearchFolds((previous) => {
      const next = new Set(previous)
      for (const id of ids) {
        if (closed) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [narrowed, foldGroups, kind])
  const foldOne = useCallback((id: string, closed: boolean): void => { fold([id], closed) }, [fold])

  const selecting = selection.selecting[kind]
  const own = useMemo(() => selection.selected.filter(key => key.startsWith(`${kind}:`)), [selection.selected, kind])
  const selectedKeys = useMemo(() => new Set(own), [own])
  const chosen = useMemo(() => selectedItems(items, own), [items, own])
  const setSelected = useCallback((next: readonly LibraryItemKey[]): void => {
    if (!selecting) setSelecting(kind, true)
    replaceSelected(kind, next)
  }, [selecting, setSelecting, replaceSelected, kind])
  const select = useCallback((item: CapabilityItemView, range: boolean): void => {
    const key = itemKey(item)
    const from = anchor.current
    if (range && from !== undefined && from !== key) {
      const keys = new Set(rangeOf(order, from, key))
      const include = selectedKeys.has(from)
      setSelected(include ? [...new Set([...own, ...keys])] : own.filter(other => !keys.has(other)))
    } else {
      setSelected(toggleItems(own, [item], !selectedKeys.has(key)))
    }
    anchor.current = key
  }, [order, own, selectedKeys, setSelected])
  const selectGroup = useCallback((group: readonly CapabilityItemView[], include: boolean): void => {
    setSelected(toggleItems(own, group, include))
  }, [own, setSelected])
  const extend = useCallback((from: string, to: string): void => {
    const keys = order.filter(key => key === from || key === to)
    const [start, end] = keys
    if (start === undefined || end === undefined) return
    setSelected([...new Set([...own, ...rangeOf(order, start, end)])])
    anchor.current = order.find(key => key === to)
  }, [order, own, setSelected])
  const leave = useCallback((): void => {
    anchor.current = undefined
    setSelecting(kind, false)
  }, [setSelecting, kind])

  const remove = useCallback((list: readonly CapabilityItemView[]): void => {
    const names = list.filter(item => item.kind === 'skill' ? item.removable : configured.get(item.name)?.removable === true).map(item => item.name)
    if (names.length > 0) setRemoving(names)
  }, [configured])
  const act = useCallback((item: CapabilityItemView, action: RowAction): void => {
    const server = configured.get(item.name)
    if (action === 'open' && item.kind === 'skill') setDetail(item.name)
    else if ((action === 'open' || action === 'edit-server') && server !== undefined) {
      onEditServer({ mode: 'edit', initial: draftFromEntry(server.name, server.entry), server })
    } else if (action === 'update') updateSkills([item.name])
    else if (action === 'inherit') props.inheritItems([item])
    else if (action === 'reset-icon') setIcon(item, null)
    else if (action === 'remove') remove([item])
    else if (action === 'test') testServers([item.name])
    else if (action === 'sign-in') startSignIn(item.name)
    else if (action === 'copy-config') copyServers([item.name])
    else if (action === 'icon') {
      iconItem.current = item
      iconInput.current?.click()
    }
  }, [configured, onEditServer, updateSkills, props.inheritItems, setIcon, remove, testServers, startSignIn, copyServers])
  const pickIcon = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const [file] = event.target.files ?? []
    const item = iconItem.current
    event.target.value = ''
    if (file === undefined || item === undefined) return
    void iconOf(file).then((image) => {
      setIconError(image === undefined)
      if (image !== undefined) setIcon(item, image)
    })
  }, [setIcon])
  const actOnGroup = useCallback((group: LibraryGroup, action: GroupAction): void => {
    const names = group.items.map(item => item.name)
    if (action === 'update') updateSkills(names)
    else if (action === 'check') checkUpdates(names)
    else remove(group.items)
  }, [updateSkills, checkUpdates, remove])

  const context: RowContext = useMemo(() => ({
    t, layer, selecting, selected: selectedKeys, usage, window: prefs.window, library, configured, projectServers, serverIcons,
    onSelect: select, onSelectGroup: selectGroup, onSwitch: switchItems, onAction: act,
    onLoadTools: props.loadTools, onSetTools: props.setTools,
  }), [t, layer, selecting, selectedKeys, usage, prefs.window, library, configured, projectServers, serverIcons, select, selectGroup,
    switchItems, act, props.loadTools, props.setTools])

  const bulk: BulkActions = useMemo(() => ({
    all: () => { setSelected(selectAll(own, matching)) },
    invert: () => { setSelected(invertSelection(own, matching)) },
    on: () => { switchItems(chosen, true) },
    off: () => { switchItems(chosen, false) },
    inherit: () => { props.inheritItems(chosen) },
    update: () => { updateSkills(chosen.map(item => item.name)) },
    test: () => { testServers(chosen.map(item => item.name)) },
    copy: () => { copyServers(chosen.map(item => item.name)) },
    remove: () => { remove(chosen) },
    leave,
  }), [setSelected, own, matching, switchItems, chosen, props.inheritItems, updateSkills, testServers, remove, leave])
  useListKeys({ root, filterInput, selecting, bulk })

  const changeFilter = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setFilter(kind, event.target.value)
  }, [setFilter, kind])
  const install = useCallback((): void => {
    if (address === undefined) return
    openInstall(address)
    setFilter(kind, '')
  }, [address, openInstall, setFilter, kind])
  const filterKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && matching.length === 0) install()
    else if (event.key === 'Escape' && filter !== '') {
      event.stopPropagation()
      setFilter(kind, '')
    }
  }, [matching.length, install, filter, setFilter, kind])
  const chooseFilter = useCallback((id: string): void => {
    const [group, value] = id.split(':')
    if (group === 'status') setStatus(STATUS_FILTERS.find(entry => entry === value) ?? 'all')
    else setCollection(COLLECTIONS.find(entry => entry === value) ?? 'all')
  }, [])
  const clearFilters = useCallback((): void => {
    setStatus('all')
    setCollection('all')
    setFilter(kind, '')
  }, [setFilter, kind])
  const chooseMore = useCallback((id: string): void => {
    if (id === 'check') checkUpdates()
    else if (id === 'auto-update') props.setAutoUpdate(!library.autoUpdate)
    else if (id === 'apply-now') props.setApplyNow(!prefs.applyNow)
    else if (id === 'test') testServers(items.filter(item => item.globalSwitch === 'mcp-manager' && item.globalEnabled).map(item => item.name))
    else if (id === 'trash') setTrashOpen(true)
    else if (id === 'refresh') props.reload()
    else if (id === 'expand' || id === 'collapse') fold(groupIds, id === 'collapse')
  }, [
    checkUpdates, props.setAutoUpdate, library.autoUpdate, props.setApplyNow, prefs.applyNow, testServers, items, props.reload,
    fold, groupIds,
  ])
  const startSelecting = useCallback((): void => {
    if (selecting) leave()
    else setSelecting(kind, true)
  }, [selecting, leave, setSelecting, kind])
  const closeDetail = useCallback((): void => { setDetail(undefined) }, [])
  const closeRemoving = useCallback((): void => { setRemoving([]) }, [])
  const closeTrash = useCallback((): void => { setTrashOpen(false) }, [])
  const confirmRemoval = useCallback((): void => {
    if (kind === 'skill') props.removeSkills(removing)
    else props.removeServers(removing)
    setRemoving([])
    setDetail(undefined)
  }, [kind, props.removeSkills, props.removeServers, removing])
  const removeByName = useCallback((name: string): void => { remove(items.filter(item => item.name === name)) }, [remove, items])
  const updatable = useMemo(
    () => items.filter(item => item.kind === 'skill' && library.updates[item.name]?.state === 'update-available').map(item => item.name),
    [items, library.updates],
  )
  const updateAll = useCallback((): void => { updateSkills(updatable) }, [updateSkills, updatable])
  // The header of a group that holds every update has the same button.
  const oneGroupUpdates = sections.some(({ group }) => (
    group !== undefined && updatable.every(name => group.items.some(item => item.name === name))
  ))
  const unused = kind === 'mcp'
    ? (library.usage?.unusedServers ?? []).filter(name => !prefs.dismissed.includes(name)
      && items.some(item => item.name === name && item.globalEnabled))
    : []
  const agentNames = props.useCatalog(state => kind === 'skill' && state.agentSkills.status === 'ready'
    ? state.agentSkills.value.skills.filter(skill => installable(skill) && skill.existing === undefined).map(skill => skill.name).join(', ') : '')
  const agentSuggestion = `agents:${agentNames}`
  const showAgents = useCallback((): void => { props.setPart(kind, 'agents') }, [props.setPart, kind])
  const keepAgents = useCallback((): void => { props.dismissSuggestion(agentSuggestion) }, [props.dismissSuggestion, agentSuggestion])
  const detailItem = detail === undefined ? undefined : items.find(item => item.name === detail)

  const moreItems: MenuEntry[] = [
    ...kind === 'skill' ? [
      { id: 'check', label: t(library.checkingUpdates ? 'update.checking' : 'update.check'), icon: <IconDownloadOutlineRegular size={16} />,
        disabled: library.checkingUpdates },
    ] : library.testable ? [{ id: 'test', label: t('test.all'), icon: <IconWifiOutlineRegular size={16} /> }] : [],
    { id: 'refresh', label: t('refresh'), icon: <IconRefreshOutlineRegular size={16} /> },
    ...kind === 'skill' ? [{ id: 'trash', label: t('trash.open'), icon: <IconTrashOutlineRegular size={16} /> }] : [],
    ...groupIds.length === 0 ? [] : [
      { type: 'separator' as const, id: 'view-separator' },
      { id: 'expand', label: t('group.expandAll'), icon: <IconChevronsUpDownOutlineRegular size={16} /> },
      { id: 'collapse', label: t('group.collapseAll'), icon: <IconFlatListOutlineRegular size={16} /> },
    ],
    { type: 'separator', id: 'option-separator' },
    ...kind === 'skill' ? [{ id: 'auto-update', label: t('update.auto'), icon: <IconClockOutlineRegular size={16} /> }] : [],
    { id: 'apply-now', label: t('applyNow'), icon: <IconPlayOutlineRegular size={16} /> },
  ]
  const placeholder = t(kind === 'skill' ? 'filter.skill' : 'filter.mcp')

  return (
    <div ref={root} className={css.root} data-selecting={selecting || undefined}>
      <div className={css.toolbar}>
        <Input ref={filterInput} type="search" icon={<IconSearchOutlineRegular size={14} />} className={css.filter as string}
          placeholder={placeholder} aria-label={placeholder} value={filter} onChange={changeFilter} onKeyDown={filterKeyDown} />
        <ActionMenu label={t('filter.label')} icon={<IconSlidersTwoOutlineRegular size={16} aria-hidden="true" />}
          active={status !== 'all' || collection !== 'all'} items={filterEntries(kind, t)} selectedIds={[`status:${status}`, `collection:${collection}`]}
          onSelect={chooseFilter} />
        <span className={css.toolbarEnd}>
          <span className={css.arrange}>
            <ProjectMenu {...props} project={project?.title} workspaces={workspaces} />
            <SortMenu {...props} sort={sort} project={listedProject !== undefined} />
            <WindowControl value={prefs.window} onChange={props.setWindow} t={t} />
          </span>
          <span className={css.commands}>
            <Button variant="ghost" size="sm" aria-pressed={selecting} onClick={startSelecting}>{t(selecting ? 'select.done' : 'select.start')}</Button>
            <ActionMenu label={t('toolbar.more')} items={moreItems} onSelect={chooseMore}
              selectedIds={[...library.autoUpdate ? ['auto-update'] : [], ...prefs.applyNow ? ['apply-now'] : []]} />
          </span>
        </span>
      </div>

      {listedProject === undefined ? null : (
        <LayerStrip layer={prefs.layer} onChange={props.setLayer} t={t}
          hint={prefs.layer === 'private' ? t('layer.privateHint')
            : t('layer.sharedHint', { path: `${library.projectRoot ?? listedProject.path}/.dsh/capabilities.json` })} />
      )}
      {library.report === undefined ? null : (
        <SkillReport report={library.report} onDismiss={props.dismissFailure} onReplace={updateSkills} t={t} />
      )}
      {iconError ? <p className={css.alert} role="alert">{t('icon.unreadable')}</p> : null}
      {address === undefined ? null : (
        <button type="button" className={css.suggestion} data-library-install-address="" onClick={install}>
          <IconDownloadOutlineRegular size={16} aria-hidden="true" />
          <span className={css.suggestionText}>{t('install.from', { address })}</span>
        </button>
      )}
      {updatable.length === 0 || oneGroupUpdates ? null : (
        <Strip text={t('update.strip', { count: String(updatable.length) })} action={t('update.all')} onAction={updateAll} />
      )}
      {agentNames === '' || narrowed || prefs.dismissed.includes(agentSuggestion) ? null : (
        <Strip text={t('agents.strip', { names: agentNames })} action={t('agents.view')} onAction={showAgents} dismiss={t('agents.keep')} onDismiss={keepAgents} />
      )}
      {unused.length === 0 ? null : <UnusedStrip {...props} names={unused} />}

      <ListBody {...props} items={items} matching={matching} sections={sections} folded={folded} sort={sort}
        context={context} narrowed={narrowed}
        onFold={foldOne} onExtend={extend} onGroupAction={actOnGroup} onClearFilters={clearFilters} />

      {kind === 'mcp' && listedProject !== undefined && collection !== 'library' ? (
        <ProjectServers project={library.projectMcp} visible={narrowed ? new Set(matching.map(item => item.name)) : undefined}
          failure={library.projectMcpFailure} busy={library.busy} t={t}
          onTrust={props.trustProjectServers} onRevoke={props.revokeProjectServers}
          onImport={props.importProjectServers} />
      ) : null}

      {selecting ? <SelectionBar kind={kind} chosen={chosen} context={context} project={listedProject?.title} bulk={bulk} /> : null}
      <input ref={iconInput} type="file" accept={ICON_TYPES} hidden aria-hidden="true" tabIndex={-1} onChange={pickIcon} />

      {detailItem === undefined ? null : (
        <SkillDialog item={detailItem} context={context} readSkill={props.readSkill} onClose={closeDetail} onRemove={removeByName} />
      )}
      {trashOpen ? (
        <TrashDialog trash={library.trash} busy={library.busy} onRestore={props.restoreSkill} onClose={closeTrash} t={t} />
      ) : null}
      {removing.length > 0 && kind === 'mcp'
        ? <RemoveServersDialog names={removing} t={t} onConfirm={confirmRemoval} onClose={closeRemoving} /> : null}
      {removing.length > 0 && kind === 'skill' ? (
        <RemoveSkillsDialog names={removing} skipped={selecting ? Math.max(0, chosen.length - removing.length) : 0} t={t}
          onConfirm={confirmRemoval} onClose={closeRemoving} />
      ) : null}
    </div>
  )
}

const STATUS_FILTERS: readonly LibraryStatusFilter[] = ['all', 'on', 'off', 'attention', 'update', 'unused']
const COLLECTIONS: readonly LibraryCollection[] = ['all', 'library', 'local']

/** The filter menu: one state and one place where items were found. */
function filterEntries(kind: CapabilityKind, t: LibraryTranslate): MenuEntry[] {
  return [
    { type: 'label', id: 'status', text: t('filter.status') },
    ...STATUS_FILTERS.filter(status => status !== 'update' || kind === 'skill').map(status => ({ id: `status:${status}`, label: t(`status.${status}`) })),
    { type: 'separator', id: 'collection-separator' },
    { type: 'label', id: 'collection', text: t('filter.collection') },
    ...COLLECTIONS.map(collection => ({ id: `collection:${collection}`, label: t(`collection.${collection}`) })),
  ]
}

function ProjectMenu({ project, workspaces, setProject, t }: Pick<LibraryDetailProps, 'setProject' | 't'> & {
  readonly project: string | undefined
  readonly workspaces: readonly WorkspaceView[]
}): ReactNode {
  const choose = useCallback((id: string): void => {
    setProject(workspaces.find(workspace => workspace.workspaceId === id)?.workspaceId ?? null)
  }, [setProject, workspaces])
  if (workspaces.length === 0) return null
  const items: MenuEntry[] = [
    { id: '', label: t('project.none') }, { type: 'separator', id: 'projects' },
    ...workspaces.map(workspace => ({ id: workspace.workspaceId, label: workspace.title })),
  ]
  const selected = workspaces.find(workspace => workspace.title === project)?.workspaceId ?? ''
  return (
    <ChoiceMenu bare label={t('project.label')} value={project ?? t('project.none')} items={items} selected={selected} onSelect={choose}
      icon={<IconFolderCloseRegular size={14} />} />
  )
}

function SortMenu({ kind, sort, project, setSort, t }: Pick<LibraryDetailProps, 'kind' | 'setSort' | 't'> & {
  readonly sort: LibrarySort
  readonly project: boolean
}): ReactNode {
  const sorts: readonly LibrarySort[] = [
    'source', ...project ? ['project' as const] : [], 'name', 'name-desc', 'calls', 'recent', ...kind === 'skill' ? ['installed' as const] : [], 'enabled',
  ]
  const choose = useCallback((id: string): void => {
    const next = SORTS.find(entry => entry === id)
    if (next !== undefined) setSort(kind, next)
  }, [setSort, kind])
  return <ChoiceMenu bare label={t('sort.label')} value={t(`sort.${sort}`)} items={sorts.map(id => ({ id, label: t(`sort.${id}`) }))} selected={sort} onSelect={choose} />
}

const SORTS: readonly LibrarySort[] = ['source', 'project', 'name', 'name-desc', 'calls', 'recent', 'installed', 'enabled']

function WindowControl({ value, onChange, t }: {
  readonly value: UsageWindow
  readonly onChange: (value: UsageWindow) => void
  readonly t: LibraryTranslate
}): ReactNode {
  const id = useId()
  return (
    <SegmentedControl<UsageWindow> id={id} className={css.window} label={t('window.label')} value={value} onChange={onChange}
      options={[
        { value: 'day', label: t('window.day'), title: t('window.dayHint') },
        { value: 'week', label: t('window.week'), title: t('window.weekHint') },
        { value: 'month', label: t('window.month'), title: t('window.monthHint') },
      ]} />
  )
}

function LayerStrip({ layer, onChange, hint, t }: {
  readonly layer: 'private' | 'shared'
  readonly onChange: (layer: 'private' | 'shared') => void
  readonly hint: string
  readonly t: LibraryTranslate
}): ReactNode {
  const id = useId()
  return (
    <div className={css.strip}>
      <SegmentedControl<'private' | 'shared'> id={id} className={css.window} label={t('layer.label')} value={layer} onChange={onChange}
        options={[{ value: 'private', label: t('layer.private') }, { value: 'shared', label: t('layer.shared') }]} />
      <span className={css.stripText}>{hint}</span>
    </div>
  )
}

/** One line that proposes an action. */
function Strip({ text, action, onAction, dismiss, onDismiss }: {
  readonly text: string
  readonly action: string
  readonly onAction: () => void
  readonly dismiss?: string
  readonly onDismiss?: () => void
}): ReactNode {
  return (
    <div className={css.strip} role="status">
      <span className={css.stripText}>{text}</span>
      <Button variant="outline" size="sm" onClick={onAction}>{action}</Button>
      {dismiss === undefined ? null : <Button variant="ghost" size="sm" onClick={onDismiss}>{dismiss}</Button>}
    </div>
  )
}

function UnusedStrip({ names, switchItems, dismissSuggestion, t, useLibrary }: Pick<LibraryDetailProps, 'switchItems' | 'dismissSuggestion' | 't' | 'useLibrary'> & {
  readonly names: readonly string[]
}): ReactNode {
  const items = useLibrary(state => state.items)
  const turnOff = useCallback((): void => {
    switchItems(items.filter(item => item.kind === 'mcp' && names.includes(item.name)), false)
  }, [switchItems, items, names])
  const dismiss = useCallback((): void => { for (const name of names) dismissSuggestion(name) }, [dismissSuggestion, names])
  return <Strip text={t('unused.text', { names: names.join(', ') })} action={t('unused.off')} onAction={turnOff} dismiss={t('unused.keep')} onDismiss={dismiss} />
}

function ListBody({
  kind, t, items, matching, sections, folded, sort, context, narrowed, onFold, onExtend, onGroupAction, onClearFilters, reload,
  renameGroup, openInstall, setPart, useLibrary,
}: LibraryDetailProps & {
  readonly items: readonly CapabilityItemView[]
  readonly matching: readonly CapabilityItemView[]
  readonly sections: readonly Section[]
  readonly folded: (id: string) => boolean
  readonly sort: LibrarySort
  readonly context: RowContext
  readonly narrowed: boolean
  readonly onFold: (id: string, folded: boolean) => void
  readonly onExtend: (from: string, to: string) => void
  readonly onGroupAction: (group: LibraryGroup, action: GroupAction) => void
  readonly onClearFilters: () => void
}): ReactNode {
  const status = useLibrary(state => state.status)
  const added = useLibrary(state => state.added)
  const discover = useCallback((): void => { setPart(kind, 'discover') }, [setPart, kind])
  const walk = useCallback((event: KeyboardEvent<HTMLElement>): void => { walkRows(event, onExtend) }, [onExtend])
  if (status === 'idle' || status === 'loading') return <ListSkeleton label={t('loading')} />
  if (status === 'error') {
    return (
      <p className={css.empty} role="alert">
        {t('loadFailed')}
        <Button variant="outline" size="sm" onClick={reload}>{t('retry')}</Button>
      </p>
    )
  }
  if (items.length === 0) {
    return (
      <div className={css.empty}>
        {t(kind === 'skill' ? 'empty.skill' : 'empty.mcp')}
        <Button variant="outline" size="sm" onClick={discover}>{t('add.discover')}</Button>
      </div>
    )
  }
  if (matching.length === 0) {
    return (
      <div className={css.empty}>
        {t('filter.empty')}
        {narrowed ? <Button variant="outline" size="sm" onClick={onClearFilters}>{t('filter.clear')}</Button> : null}
      </div>
    )
  }
  const flat = sort !== 'source'
  return (
    <div className={css.sections} onKeyDown={walk}>
      {sections.map(section => (
        <section key={section.id} className={css.card} data-library-group={section.group?.id}>
          {section.group === undefined ? null : (
            <GroupHeader group={section.group} folded={folded(section.id)} context={context}
              onFold={onFold} onRename={renameGroup} onAction={onGroupAction}
              onShowAdded={openInstall} added={added.find(entry => (
                section.group?.source?.kind === 'git' && entry.repository !== undefined && entry.repository === section.group.source.repository
              ))} />
          )}
          {section.group !== undefined && folded(section.id) ? null : (
            <ul className={css.rows} data-nested={section.group !== undefined || undefined}>
              {section.items.map(item => item.kind === 'skill'
                ? <SkillRow key={itemKey(item)} item={item} origin={flat || section.group === undefined} context={context} />
                : <ServerRow key={itemKey(item)} item={item} context={context} />)}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}

function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.card} role="status" aria-label={label}>
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <div key={index} className={css.skeletonRow} aria-hidden="true">
          <span className={`${css.skeletonTile} ${pageCss.skeletonFill}`} />
          <span className={`${css.skeletonName} ${pageCss.skeletonFill}`} />
          <span className={`${css.skeletonLine} ${pageCss.skeletonFill}`} />
        </div>
      ))}
    </div>
  )
}

/** Move focus between rows with the arrow, Home, and End keys; with Shift, the rows passed over join the selection. */
function walkRows(event: KeyboardEvent<HTMLElement>, onExtend: (from: string, to: string) => void): void {
  const from = event.target instanceof HTMLElement ? event.target.dataset['libraryRow'] : undefined
  if (!(event.target instanceof HTMLElement) || from === undefined) return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-library-row]')]
  const at = rows.indexOf(event.target)
  const targets: Readonly<Record<string, number>> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }
  const row = rows[targets[event.key] ?? -1]
  if (row === undefined) return
  event.preventDefault()
  row.focus()
  if (event.shiftKey) onExtend(from, row.dataset['libraryRow'] ?? from)
}

/** The actions of select mode over the current selection and filter. */
interface BulkActions {
  readonly all: () => void
  readonly invert: () => void
  readonly on: () => void
  readonly off: () => void
  readonly inherit: () => void
  readonly update: () => void
  readonly test: () => void
  readonly copy: () => void
  readonly remove: () => void
  readonly leave: () => void
}

const TYPING = 'input:not([type=checkbox]), textarea, select, [contenteditable=true]'

/**
 * Answer the list's keys anywhere on the page while no field, menu, or dialog has them: `/` filters, and in select
 * mode the platform's select-all key, the same with Shift and I to invert, Delete, and Escape.
 */
function useListKeys({ root, filterInput, selecting, bulk }: {
  readonly root: { readonly current: HTMLDivElement | null }
  readonly filterInput: { readonly current: HTMLInputElement | null }
  readonly selecting: boolean
  readonly bulk: BulkActions
}): void {
  useEffect(() => {
    const listen = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || isBehindModal(root.current)) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest(`${TYPING}, [role=menu], [role=dialog]`) != null) return
      const command = event.metaKey || event.ctrlKey
      const inside = target !== null && root.current?.contains(target) === true
      let action: (() => void) | undefined
      if (event.key === '/' && !command) action = () => { filterInput.current?.focus() }
      else if (command && event.key.toLowerCase() === 'a' && !event.shiftKey && (selecting || inside)) action = bulk.all
      else if (selecting && command && event.shiftKey && event.key.toLowerCase() === 'i') action = bulk.invert
      else if (selecting && !command && event.key === 'Escape') action = bulk.leave
      else if (selecting && !command && (event.key === 'Delete' || event.key === 'Backspace')) action = bulk.remove
      if (action === undefined) return
      event.preventDefault()
      action()
    }
    document.addEventListener('keydown', listen)
    return () => { document.removeEventListener('keydown', listen) }
  }, [root, filterInput, selecting, bulk])
}

/** Key caps of the platform's command key, with Shift when asked, and a letter. */
function commandKeys(letter: string, shift = false): readonly string[] {
  const apple = /Mac|iPhone|iPad/.test(navigator.platform)
  return [apple ? '⌘' : 'Ctrl', ...shift ? [apple ? '⇧' : 'Shift'] : [], letter]
}

/** The bar that floats over the end of the list in select mode. */
function SelectionBar({ kind, chosen, context, project, bulk }: {
  readonly kind: CapabilityKind
  readonly chosen: readonly CapabilityItemView[]
  readonly context: RowContext
  readonly project: string | undefined
  readonly bulk: BulkActions
}): ReactNode {
  const { t, library, layer, configured } = context
  const none = chosen.length === 0
  const count = none ? t('select.hint') : t('select.count', { count: String(chosen.length) })
  const updates = chosen.filter(item => library.updates[item.name]?.state === 'update-available').length
  const removable = chosen.some(item => kind === 'skill' ? item.removable : configured.get(item.name)?.removable === true)
  const overridden = layer !== undefined && chosen.some(item => item.overrides[layer] !== undefined)
  return (
    <div className={css.selectionBar} role="toolbar" aria-label={t('select.label')} data-library-selection-bar="">
      <span className={css.selectionCount} aria-live="polite">{count}</span>
      <Tooltip label={t('select.all')} shortcutKeys={commandKeys('A')} side="top" delayMs={300} portal>
        <Button variant="ghost" size="sm" icon={<IconCheckCircleOutlineRegular size={14} />} onClick={bulk.all}>{t('select.all')}</Button>
      </Tooltip>
      <Tooltip label={t('select.invert')} shortcutKeys={commandKeys('I', true)} side="top" delayMs={300} portal>
        <Button variant="ghost" size="sm" icon={<IconChecklistOutlineRegular size={14} />} onClick={bulk.invert}>{t('select.invert')}</Button>
      </Tooltip>
      <span className={css.selectionActions}>
        <Button variant="outline" size="sm" disabled={none} onClick={bulk.on}>{t('bulk.on')}</Button>
        <Button variant="outline" size="sm" disabled={none} onClick={bulk.off}>{t('bulk.off')}</Button>
        {project === undefined || !overridden ? null : <Button variant="outline" size="sm" onClick={bulk.inherit}>{t('row.inherit')}</Button>}
        {updates === 0 ? null : <Button variant="outline" size="sm" disabled={library.busy} onClick={bulk.update}>{t('update.selected', { count: String(updates) })}</Button>}
        {kind === 'mcp' && library.testable ? <Button variant="outline" size="sm" disabled={none} onClick={bulk.test}>{t('test.short')}</Button> : null}
        {kind === 'mcp' ? <Button variant="outline" size="sm" disabled={!chosen.some(item => configured.has(item.name))} onClick={bulk.copy}>{t('mcp.copy')}</Button> : null}
        <Button variant="outline" size="sm" className={css.removeButton} disabled={!removable || library.busy} onClick={bulk.remove}>{t('bulk.remove')}</Button>
      </span>
      <Tooltip label={t('select.done')} shortcutKeys={['Esc']} side="top" delayMs={300} portal>
        <button type="button" className={css.leave} aria-label={t('select.done')} onClick={bulk.leave}><IconCloseOutlineRegular size={14} /></button>
      </Tooltip>
    </div>
  )
}

function RemoveSkillsDialog({ names, skipped, t, onConfirm, onClose }: {
  readonly names: readonly string[]
  readonly skipped: number
  readonly t: LibraryTranslate
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  const [name] = names
  return (
    <Modal open onClose={onClose} closeLabel={t('mcp.close')} tone="warning" description={t('remove.description')}
      title={names.length === 1 && name !== undefined ? t('remove.titleOne', { name }) : t('remove.title', { count: String(names.length) })}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('mcp.cancel')}</Button>
          <Button variant="primary" className={pageCss.dangerButton} onClick={onConfirm}>{t('bulk.remove')}</Button>
        </>
      )}
    >
      {names.length === 1 ? null : <ul className={css.removeList}>{names.map(entry => <li key={entry}>{entry}</li>)}</ul>}
      {skipped > 0 ? <p className={css.removeSkipped}>{t('remove.skipped', { count: String(skipped) })}</p> : null}
    </Modal>
  )
}
