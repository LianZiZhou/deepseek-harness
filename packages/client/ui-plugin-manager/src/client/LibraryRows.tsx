/** Rows of the library list: a group's header with its switch, one Skill, and one MCP server with its tools. */
import { useCallback, useMemo, useState, type ChangeEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type {
  CapabilityItemView, CapabilitySkillUpdate, ConfiguredMcpServerView, McpManagedServerView, McpToolView, ProjectMcpServerView,
  SkillRepositoryAdditions,
} from '@deepseek-ai/dsh-api-remotes/client'
import {
  ActionMenu, Button, Checkbox, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCopyOutlineRegular,
  IconEditOutlineRegular, IconEyeOutlineRegular,
  IconRefreshOutlineRegular, IconRightUpOutlineRegular, IconTrashOutlineRegular, IconUnarchiveOutlineRegular, IconUploadOutlineRegular,
  IconLayersOutlineRegular, IconWifiOutlineRegular, Input, StateDot, Switch, Tag, Tooltip, type MenuEntry, type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  LibraryIcon, serverCondition, UsageBars, type LibraryTranslate, type ServerCondition,
} from './LibraryControls.tsx'
import {
  callsOf, decidingLayer, itemKey, itemOrigin, itemSwitch, shipped, sourceAvatar, sourceIdentity, sourcePage, usable,
  type ItemSwitch, type LibraryGroup, type LibraryItemKey, type ProjectScope, type UsageIndex, type UsageWindow,
} from './library-model.ts'
import type { LibraryState, ServerTest } from './library-store.ts'
import css from './LibraryList.module.css'

/** What a row's menu can ask for. */
export type RowAction =
  | 'open' | 'update' | 'inherit' | 'icon' | 'reset-icon' | 'remove' | 'edit-server' | 'copy-config' | 'test' | 'sign-in'

/** What every row reads and calls; stable while nothing on the page changes. */
export interface RowContext {
  readonly t: LibraryTranslate
  readonly scope: ProjectScope | undefined
  readonly selecting: boolean
  readonly selected: ReadonlySet<LibraryItemKey>
  readonly usage: UsageIndex
  readonly window: UsageWindow
  readonly library: LibraryState
  readonly configured: ReadonlyMap<string, ConfiguredMcpServerView>
  readonly projectServers: ReadonlyMap<string, ProjectMcpServerView>
  readonly serverIcons: Readonly<Record<string, string>>
  /** Toggle an item, or every item from the last toggled one to it. */
  readonly onSelect: (item: CapabilityItemView, range: boolean) => void
  readonly onSelectGroup: (items: readonly CapabilityItemView[], include: boolean) => void
  readonly onSwitch: (items: readonly CapabilityItemView[], enabled: boolean) => void
  readonly onAction: (item: CapabilityItemView, action: RowAction) => void
  readonly onLoadTools: (server: string) => void
  readonly onSetTools: (server: string, tools: readonly string[], enabled: boolean) => void
}

function openPage(page: string): void {
  window.open(page, '_blank', 'noopener,noreferrer')
}

/** Keep a Shift-click from selecting the text between two rows. */
function keepText(event: MouseEvent): void {
  if (event.shiftKey) event.preventDefault()
}

/** The accessible text of a row's call count, which names the window. */
function callsTitle(window: UsageWindow, count: number, t: LibraryTranslate): string {
  return t(`calls.${window}`, { count: String(count) })
}

const LOCK_LABELS = {
  missing: 'badge.missing', conflict: 'status.conflict', disconnected: 'connection.off', group: 'switch.group',
} as const

/**
 * Why an item's switch refuses changes.
 * @param state - the switch state.
 * @param context - the row context.
 * @returns the reason, or `undefined` while the switch works.
 */
export function lockReason(state: ItemSwitch, { t, scope }: Pick<RowContext, 't' | 'scope'>): string | undefined {
  return state.locked === undefined ? undefined : t(LOCK_LABELS[state.locked], { group: scope?.group?.title ?? '' })
}

/**
 * The action that removes a project's own setting. A project in a workspace group may then follow that group, so the
 * action names what it removes instead of what the item follows.
 * @param scope - the listed project.
 * @returns the key of the action's label.
 */
export function inheritLabel(scope: ProjectScope | undefined): 'row.inherit' | 'row.clear' {
  return scope?.group === undefined ? 'row.inherit' : 'row.clear'
}

function ItemSwitchControl({ item, context }: { readonly item: CapabilityItemView; readonly context: RowContext }): ReactNode {
  const { t, scope, onSwitch } = context
  const state = itemSwitch(item, scope)
  const change = useCallback((enabled: boolean): void => { onSwitch([item], enabled) }, [onSwitch, item])
  return (
    <Switch checked={state.on} disabled={state.locked !== undefined} label={t('switch', { name: item.name })} onChange={change}
      title={lockReason(state, context)} />
  )
}

/** The part of a row that opens or selects its item, with the list's click modifiers. */
function RowMain({ item, context, children }: {
  readonly item: CapabilityItemView
  readonly context: RowContext
  readonly children: ReactNode
}): ReactNode {
  const { selecting, onSelect, onAction } = context
  const click = useCallback((event: MouseEvent): void => {
    if (event.shiftKey) onSelect(item, true)
    else if (selecting || event.metaKey || event.ctrlKey) onSelect(item, false)
    else onAction(item, 'open')
  }, [selecting, onSelect, onAction, item])
  return (
    <button type="button" className={css.rowMain} data-library-row={itemKey(item)} onMouseDown={keepText} onClick={click}>
      {children}
    </button>
  )
}

function RowCheckbox({ item, context }: { readonly item: CapabilityItemView; readonly context: RowContext }): ReactNode {
  const { selecting, selected, onSelect, t } = context
  const [range, setRange] = useState(false)
  const click = useCallback((event: MouseEvent): void => { setRange(event.shiftKey) }, [])
  const change = useCallback((): void => { onSelect(item, range) }, [onSelect, item, range])
  if (!selecting) return null
  return (
    <span className={css.checkSlot} onMouseDown={keepText} onClickCapture={click}>
      <Checkbox className={css.check} label={t('select.item', { name: item.name })} checked={selected.has(itemKey(item))} onChange={change} />
    </span>
  )
}

/** Tags of the states a user may have to act on; an ordinary item has none. */
function StateTags({ item, context }: { readonly item: CapabilityItemView; readonly context: RowContext }): ReactNode {
  const { t, scope } = context
  const byGroup = scope !== undefined && decidingLayer(item, scope.group) === 'group'
  const own = scope === undefined ? undefined : item.overrides[scope.layer]
  const hidden = scope?.layer === 'shared' && item.overrides.private !== undefined
  return (
    <>
      {byGroup ? <GroupMark title={scope.group?.title ?? ''} t={t} /> : null}
      {item.present ? null : <Tag tone="warning">{t('badge.missing')}</Tag>}
      {(item.skill?.conflicts.length ?? 0) > 0 ? (
        <Tooltip label={`${t('status.conflict')}: ${item.skill?.conflicts.join(', ') ?? ''}`} side="bottom" delayMs={300} portal>
          <span className={css.tagAnchor}><Tag tone="warning">{t('badge.conflict')}</Tag></span>
        </Tooltip>
      ) : null}
      {item.scope === 'project' ? <Tag tone="info">{t('badge.project')}</Tag> : null}
      {hidden && !byGroup ? <Tag tone="warning">{t('badge.privateWins')}</Tag> : null}
      {own === undefined || hidden || byGroup ? null : <Tag tone="neutral">{t('badge.override')}</Tag>}
    </>
  )
}

/** The mark of an item the project's workspace group decides; its tooltip names the group. */
function GroupMark({ title, t }: { readonly title: string; readonly t: LibraryTranslate }): ReactNode {
  const label = t('badge.group', { group: title })
  return (
    <Tooltip label={label} side="bottom" delayMs={300} portal>
      <span className={css.groupMark} role="img" aria-label={label}><IconLayersOutlineRegular size={14} /></span>
    </Tooltip>
  )
}

/** The result of a Skill's update check, where it needs the user. */
function UpdateTag({ item, update, context }: {
  readonly item: CapabilityItemView
  readonly update: CapabilitySkillUpdate | undefined
  readonly context: RowContext
}): ReactNode {
  const { t, onAction } = context
  const apply = useCallback((): void => { onAction(item, 'update') }, [onAction, item])
  switch (update?.state) {
    case 'update-available':
      return <Button variant="outline" size="sm" className={css.inlineAction} onClick={apply}>{t('update.apply')}</Button>
    case 'local-changes':
      return (
        <Tooltip label={t('update.localChangesHint')} side="bottom" delayMs={300} portal>
          <span className={css.tagAnchor}><Tag tone="quiet">{t('update.localChanges')}</Tag></span>
        </Tooltip>
      )
    case 'failed':
      return (
        <Tooltip label={update.message} side="bottom" delayMs={300} portal>
          <span className={css.tagAnchor}><Tag tone="warning">{t('update.failed')}</Tag></span>
        </Tooltip>
      )
    case 'removed': return <Tag tone="warning">{t('update.removed')}</Tag>
    default: return null
  }
}

/** Menu entries every kind of row shares. */
function sharedActions(item: CapabilityItemView, { scope, t }: RowContext): MenuEntry[] {
  return [
    ...scope !== undefined && item.overrides[scope.layer] !== undefined
      ? [{ id: 'inherit', label: t(inheritLabel(scope)), icon: <IconUnarchiveOutlineRegular size={16} /> }] : [],
    { id: 'icon', label: t('row.icon'), icon: <IconUploadOutlineRegular size={16} /> },
    ...item.icon === undefined ? [] : [{ id: 'reset-icon', label: t('row.resetIcon'), icon: <IconRefreshOutlineRegular size={16} /> }],
  ]
}

const ROW_ACTIONS: ReadonlySet<string> = new Set<RowAction>([
  'open', 'update', 'inherit', 'icon', 'reset-icon', 'remove', 'edit-server', 'copy-config', 'test', 'sign-in',
])

function isRowAction(id: string): id is RowAction {
  return ROW_ACTIONS.has(id)
}

function useRowMenu(item: CapabilityItemView, onAction: RowContext['onAction']): (id: string) => void {
  return useCallback((id: string): void => {
    const page = sourcePage(item.source)
    if (id === 'page' && page !== undefined) openPage(page)
    else if (isRowAction(id)) onAction(item, id)
  }, [item, onAction])
}

/**
 * One Skill: its name and description on one line, the calls of the chosen window, and its switch.
 * @param props - the Skill, whether the row names its origin because no group header does, and the row context.
 * @returns the row.
 */
export function SkillRow({ item, origin, context }: {
  readonly item: CapabilityItemView
  readonly origin: boolean
  readonly context: RowContext
}): ReactNode {
  const { t, usage, window, library, selected, scope } = context
  const key = itemKey(item)
  const calls = callsOf(usage, key, window)
  const update = library.updates[item.name]
  const own = !shipped(item)
  const identity = itemOrigin(item, { unknown: t('source.unknown'), bundled: t('source.bundled') })
  const avatar = library.remoteIcons && own ? sourceAvatar(item.source) : undefined
  const page = own ? sourcePage(item.source) : undefined
  const actions: MenuEntry[] = [
    { id: 'open', label: t('row.open'), icon: <IconEyeOutlineRegular size={16} /> },
    ...page === undefined ? [] : [{ id: 'page', label: t('row.page'), icon: <IconRightUpOutlineRegular size={16} /> }],
    ...sharedActions(item, context),
    ...item.removable ? [
      { type: 'separator' as const, id: 'remove-separator' },
      { id: 'remove', label: t('bulk.remove'), icon: <IconTrashOutlineRegular size={16} />, danger: true },
    ] : [],
  ]
  const act = useRowMenu(item, context.onAction)
  return (
    <li className={css.row} data-capability-item={item.name} data-state={itemSwitch(item, scope).on ? 'on' : 'off'}
      data-selected={selected.has(key) || undefined}>
      <RowCheckbox item={item} context={context} />
      {origin || item.icon !== undefined ? <LibraryIcon src={item.icon ?? avatar} source={own ? item.source.kind : 'bundled'} /> : null}
      <RowMain item={item} context={context}>
        <span className={css.name}>{item.name}</span>
        <span className={css.itemDescription}>{item.description ?? ''}</span>
      </RowMain>
      <span className={css.tags}>
        {origin ? <span className={css.origin} title={identity.detail}>{identity.label}</span> : null}
        <StateTags item={item} context={context} />
        <UpdateTag item={item} update={update} context={context} />
      </span>
      <span className={css.calls} data-none={calls === 0 || undefined} title={callsTitle(window, calls, t)}>{t('calls', { count: String(calls) })}</span>
      <ItemSwitchControl item={item} context={context} />
      <span className={css.rowMenu}><ActionMenu label={t('more', { name: item.name })} items={actions} onSelect={act} /></span>
    </li>
  )
}

const CONDITION_DOTS: Readonly<Record<ServerCondition, StateDotState>> = {
  on: 'done', pending: 'ongoing', failed: 'error', credentials: 'warning', signIn: 'warning', off: 'idle',
}
const CONDITION_LABELS = {
  on: 'connection.connected', pending: 'connection.connecting', failed: 'connection.failed', credentials: 'connection.credentials',
  signIn: 'connection.authorization', off: 'connection.disconnected',
} as const
const TRUST_LABELS = { untrusted: 'project.untrusted', changed: 'project.changed' } as const

/** The dot and text of a server: its test while one is shown, its trust, or its connection with the number of tools. */
function serverStatus({ item, live, test, project, t }: {
  readonly item: CapabilityItemView
  readonly live: McpManagedServerView | undefined
  readonly test: ServerTest | undefined
  readonly project: ProjectMcpServerView | undefined
  readonly t: LibraryTranslate
}): { readonly dot: StateDotState; readonly text: string; readonly detail?: string } {
  if (test?.state === 'running') return { dot: 'ongoing', text: t('test.running') }
  if (test?.state === 'failed') return { dot: 'error', text: t('test.failed'), detail: test.message }
  if (project !== undefined && project.trust !== 'trusted') return { dot: 'warning', text: t(TRUST_LABELS[project.trust]) }
  if (project?.conflict !== undefined) return { dot: 'warning', text: t('project.conflict') }
  const status = live?.status
  const condition = serverCondition(status?.state ?? item.mcpStatus)
  if (status?.state === 'connected') return { dot: 'done', text: t('tools.count', { count: String(status.toolCount) }) }
  if (test?.state === 'passed') return { dot: 'done', text: t('test.passed', { count: String(test.tools) }) }
  const detail = status !== undefined && 'lastError' in status ? status.lastError : undefined
  return { dot: CONDITION_DOTS[condition], text: t(CONDITION_LABELS[condition]), ...detail === undefined ? {} : { detail } }
}

/**
 * One MCP server: its icon, endpoint, connection, calls, and switch, with its tools below while they are open.
 * @param props - the server and the row context.
 * @returns the row.
 */
export function ServerRow({ item, context }: { readonly item: CapabilityItemView; readonly context: RowContext }): ReactNode {
  const { t, usage, window, library, selected, scope, configured, projectServers, serverIcons, onAction, onLoadTools } = context
  const [open, setOpen] = useState(false)
  const key = itemKey(item)
  const calls = callsOf(usage, key, window)
  const project = item.scope === 'project' ? projectServers.get(item.name) : undefined
  const server = item.globalSwitch === 'mcp-manager' ? configured.get(item.name) : undefined
  const live = library.servers[item.name]
  const test = library.tests[item.name]
  const status = serverStatus({ item, live, test, project, t })
  // The live status is newer than the listing, for example right after a server was added.
  const mcpStatus = live?.status.state ?? item.mcpStatus
  const running = usable({ ...item, ...mcpStatus === undefined ? {} : { mcpStatus } }, project)
  const waiting = serverCondition(mcpStatus) === 'signIn' && item.globalEnabled
  const toggleTools = useCallback((): void => {
    if (!open) onLoadTools(item.name)
    setOpen(!open)
  }, [open, onLoadTools, item.name])
  const signIn = useCallback((): void => { onAction(item, 'sign-in') }, [onAction, item])
  const actions: MenuEntry[] = [
    ...server === undefined ? [] : [{ id: 'edit-server', label: t('mcp.edit'), icon: <IconEditOutlineRegular size={16} /> }],
    ...server === undefined || !library.testable ? [] : [{ id: 'test', label: t('test.run'), icon: <IconWifiOutlineRegular size={16} /> }],
    ...server === undefined ? [] : [{ id: 'copy-config', label: t('mcp.copy'), icon: <IconCopyOutlineRegular size={16} /> }],
    ...sourcePage(item.source) === undefined ? [] : [{ id: 'page', label: t('row.page'), icon: <IconRightUpOutlineRegular size={16} /> }],
    ...sharedActions(item, context),
    ...server?.removable === true ? [
      { type: 'separator' as const, id: 'remove-separator' },
      { id: 'remove', label: t('mcp.remove'), icon: <IconTrashOutlineRegular size={16} />, danger: true },
    ] : [],
  ]
  const act = useRowMenu(item, onAction)
  const statusText = (
    <>
      <StateDot state={status.dot} size={8} />
      <span>{status.text}</span>
    </>
  )
  const icon = item.icon ?? (library.remoteIcons ? serverIcons[item.name] : undefined)
  return (
    <li className={css.server} data-capability-item={item.name} data-state={itemSwitch(item, scope).on ? 'on' : 'off'}
      data-selected={selected.has(key) || undefined}>
      <div className={css.serverRow}>
        <RowCheckbox item={item} context={context} />
        <LibraryIcon src={icon} source={item.source.kind} size={32} />
        <RowMain item={item} context={context}>
          <span className={css.name}>{item.name}</span>
          <span className={css.endpoint}>{item.endpoint ?? sourceIdentity(item.source).detail ?? sourceIdentity(item.source).label ?? ''}</span>
        </RowMain>
        <span className={css.tags}><StateTags item={item} context={context} /></span>
        {!item.present || (!item.globalEnabled && item.globalSwitch === 'mcp-manager' && test === undefined) ? null : running ? (
          <button type="button" className={css.serverStatus} aria-expanded={open} aria-label={t('tools.toggle', { name: item.name })}
            title={status.detail} onClick={toggleTools}>
            {statusText}
            {open ? <IconChevronDownOutlineRegular size={12} aria-hidden="true" /> : <IconChevronRightOutlineRegular size={12} aria-hidden="true" />}
          </button>
        ) : <span className={css.serverStatus} title={status.detail} data-connection={status.dot}>{statusText}</span>}
        {waiting ? <Button variant="outline" size="sm" className={css.inlineAction} onClick={signIn}>{t('signIn.start')}</Button> : null}
        <span className={css.usage}>
          <UsageBars usage={usage.get(key)} window={window} label={callsTitle(window, calls, t)} />
          <span className={css.calls} data-none={calls === 0 || undefined} title={callsTitle(window, calls, t)}>{t('calls', { count: String(calls) })}</span>
        </span>
        <ItemSwitchControl item={item} context={context} />
        <span className={css.rowMenu}><ActionMenu label={t('more', { name: item.name })} items={actions} onSelect={act} /></span>
      </div>
      {status.detail === undefined || status.dot !== 'error' ? null : <p className={css.serverError}>{status.detail}</p>}
      {open && running ? <ServerTools server={item.name} tools={library.tools[item.name]} context={context} /> : null}
    </li>
  )
}

/** The tools of one server, each with a checkbox that hides it from new Sessions. */
function ServerTools({ server, tools, context }: {
  readonly server: string
  readonly tools: readonly McpToolView[] | undefined
  readonly context: RowContext
}): ReactNode {
  const { t, onSetTools } = context
  const on = tools?.filter(tool => tool.enabled).length ?? 0
  const all = useCallback((enabled: boolean): void => {
    onSetTools(server, (tools ?? []).filter(tool => tool.enabled !== enabled).map(tool => tool.name), enabled)
  }, [onSetTools, server, tools])
  if (tools === undefined) return <p className={css.toolsNote}>{t('loading')}</p>
  if (tools.length === 0) return <p className={css.toolsNote}>{t('tools.none')}</p>
  return (
    <div className={css.tools} data-library-tools={server}>
      <Checkbox className={css.toolsAll} label={t('tools.enabled', { count: String(on), total: String(tools.length) })} checked={on === tools.length}
        indeterminate={on > 0 && on < tools.length} onChange={all} />
      <ul className={css.toolList}>
        {tools.map(tool => <ToolItem key={tool.name} tool={tool} server={server} onSetTools={onSetTools} />)}
      </ul>
    </div>
  )
}

function ToolItem({ tool, server, onSetTools }: {
  readonly tool: McpToolView
  readonly server: string
  readonly onSetTools: RowContext['onSetTools']
}): ReactNode {
  const change = useCallback((enabled: boolean): void => { onSetTools(server, [tool.name], enabled) }, [onSetTools, server, tool.name])
  return <li><Checkbox className={css.tool} label={tool.name} title={tool.description} checked={tool.enabled} onChange={change} /></li>
}

/** What a group's menu can ask for. */
export type GroupAction = 'update' | 'check' | 'remove'

/**
 * A group's header: what its items share, how many are on, and one switch for all of them.
 * @param props - the group, whether it is folded, the row context, and the group's own actions.
 * @returns the header.
 */
export function GroupHeader({ group, folded, context, added, onFold, onRename, onAction, onShowAdded }: {
  readonly group: LibraryGroup
  readonly folded: boolean
  readonly context: RowContext
  /** Skills the group's repository added since they were installed. */
  readonly added: SkillRepositoryAdditions | undefined
  readonly onFold: (groupId: string, folded: boolean) => void
  readonly onRename: (groupId: string, name: string) => void
  readonly onAction: (group: LibraryGroup, action: GroupAction) => void
  readonly onShowAdded: (address: string) => void
}): ReactNode {
  const { t, scope, selecting, selected, library, usage, window, onSwitch, onSelectGroup } = context
  const [renaming, setRenaming] = useState(false)
  const { items, source } = group
  const free = useMemo(() => items.filter(item => itemSwitch(item, scope).locked === undefined), [items, scope])
  const on = items.filter(item => itemSwitch(item, scope).on).length
  const chosen = items.filter(item => selected.has(itemKey(item))).length
  const calls = items.reduce((sum, item) => sum + callsOf(usage, itemKey(item), window), 0)
  const updates = items.filter(item => library.updates[item.name]?.state === 'update-available').length
  const page = source === undefined ? undefined : sourcePage(source)
  const toggle = useCallback((): void => { onFold(group.id, !folded) }, [onFold, group.id, folded])
  // Items a group above the project decides go along, so the report names them.
  const change = useCallback((): void => {
    const kept = items.filter(item => itemSwitch(item, scope).locked === 'group')
    onSwitch([...free, ...kept], !free.some(item => itemSwitch(item, scope).on))
  }, [onSwitch, free, items, scope])
  const select = useCallback((include: boolean): void => { onSelectGroup(items, include) }, [onSelectGroup, items])
  const showAdded = useCallback((): void => { if (added !== undefined) onShowAdded(added.address) }, [onShowAdded, added])
  const update = useCallback((): void => { onAction(group, 'update') }, [onAction, group])
  const act = useCallback((id: string): void => {
    if (id === 'rename') setRenaming(true)
    else if (id === 'page' && page !== undefined) openPage(page)
    else if (id === 'check' || id === 'remove') onAction(group, id)
  }, [page, onAction, group])
  const finish = useCallback((name: string | undefined): void => {
    if (name !== undefined) onRename(group.id, name)
    setRenaming(false)
  }, [onRename, group.id])
  const skills = items[0]?.kind === 'skill'
  const actions: MenuEntry[] = [
    ...page === undefined ? [] : [{ id: 'page', label: t('row.page'), icon: <IconRightUpOutlineRegular size={16} /> }],
    ...group.renamable ? [{ id: 'rename', label: t('group.renameAction'), icon: <IconEditOutlineRegular size={16} /> }] : [],
    ...skills && source?.kind === 'git' ? [{ id: 'check', label: t('update.check'), icon: <IconRefreshOutlineRegular size={16} /> }] : [],
    ...skills && items.some(item => item.removable) ? [
      { type: 'separator' as const, id: 'remove-separator' },
      { id: 'remove', label: t('group.remove'), icon: <IconTrashOutlineRegular size={16} />, danger: true },
    ] : [],
  ]
  return (
    <div className={css.groupHead}>
      {selecting ? (
        <Checkbox className={css.check} label={t('select.item', { name: group.label })} checked={chosen > 0 && chosen === items.length}
          indeterminate={chosen > 0 && chosen < items.length} onChange={select} />
      ) : null}
      {group.bundled === true ? <LibraryIcon src={undefined} source="bundled" /> : source === undefined ? null
        : <LibraryIcon src={library.remoteIcons ? sourceAvatar(source) : undefined} source={source.kind} />}
      {renaming ? <RenameField label={t('group.name')} name={group.label} onFinish={finish} /> : (
        <button type="button" className={css.groupToggle} aria-expanded={!folded} aria-label={t('group.toggle', { name: group.label })}
          title={group.detail} onClick={toggle}>
          <span className={css.groupName}>{group.label}</span>
          <span className={css.groupCount}>
            {on === 0 || on === items.length ? String(items.length) : t('group.partial', { on: String(on), total: String(items.length) })}
          </span>
          {folded ? <IconChevronRightOutlineRegular size={14} aria-hidden="true" /> : <IconChevronDownOutlineRegular size={14} aria-hidden="true" />}
        </button>
      )}
      <span className={css.tags}>
        {added === undefined ? null : (
          <Button variant="ghost" size="sm" className={css.inlineAction} onClick={showAdded}>{t('group.added', { count: String(added.names.length) })}</Button>
        )}
        {updates === 0 ? null : (
          <Button variant="outline" size="sm" className={css.inlineAction} onClick={update}>{t('group.update', { count: String(updates) })}</Button>
        )}
      </span>
      <span className={css.calls} data-none={calls === 0 || undefined} title={callsTitle(window, calls, t)}>{t('calls', { count: String(calls) })}</span>
      <Switch checked={on > 0} disabled={free.length === 0} label={t('group.switch', { name: group.label })} onChange={change} />
      <span className={css.rowMenu}>
        {actions.length === 0 ? null : <ActionMenu label={t('more', { name: group.label })} items={actions} onSelect={act} />}
      </span>
    </div>
  )
}

/** A name field that saves on Enter or when it loses focus, and keeps the old name on Escape. */
function RenameField({ label, name, onFinish }: {
  readonly label: string
  readonly name: string
  readonly onFinish: (name: string | undefined) => void
}): ReactNode {
  const [draft, setDraft] = useState(name)
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setDraft(event.target.value) }, [])
  const keyDown = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) onFinish(draft)
    else if (event.key === 'Escape') onFinish(undefined)
  }, [onFinish, draft])
  const blur = useCallback((): void => { onFinish(draft) }, [onFinish, draft])
  return (
    <Input className={css.renameInput as string} aria-label={label} value={draft} autoFocus
      onChange={change} onKeyDown={keyDown} onBlur={blur} />
  )
}
