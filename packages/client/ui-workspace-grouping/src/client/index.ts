/**
 * Workspace grouping, browser half: serves the stored groups to the Workspace browser, adds the group actions to
 * the Workspace, Session, and group menus, and adds the plugin's page on the Plugins page.
 * @see [Workspace grouping](../../README.md)
 */
import type { Context } from '@deepseek-ai/cordis'
import {
  IconCloseOutlineRegular, IconEditOutlineRegular, IconLayersOutlineRegular, IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { MenuAction } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceGroupingProvider, WorkspaceGroupMember } from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: the Context merges of the services the plugin injects.
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the SlotMap rows the plugin registers into.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { GroupDialogOverlay, type GroupDialogOverlayInjected, type GroupDialogRequest } from './GroupDialogOverlay.tsx'
import { GroupsPage, type GroupsPageInjected } from './GroupsPage.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type WorkspaceGroupingKey } from './locales.ts'
import { GroupingModel, type GroupingSettings } from './model.ts'
import {
  assignMembers, createGroup, deleteGroups, orderSessions, renameGroup, type GroupMemberRef,
} from './operations.ts'

export type { WorkspaceGroupingKey } from './locales.ts'
export type { GroupingState } from './model.ts'
export type { GroupDialogOverlayInjected, GroupDialogOverlayProps, GroupDialogRequest } from './GroupDialogOverlay.tsx'
export type { GroupsPageInjected, GroupsPageProps } from './GroupsPage.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Workspace grouping copy. */
    workspaceGrouping: WorkspaceGroupingKey
  }
}

/** Settings namespace served by this plugin's Host half: its cordis row id in the shipped bundle. */
const SETTINGS_NAMESPACE = 'ui-workspace-grouping'

/** Required services: slots, locale, configuration forms, the Workspace browser, context menus, both lists, and the Host connection. */
export const inject = ['slots', 'locale', 'configForms', 'uiWorkspace', 'contextMenus', 'workspaces', 'sessions', 'remote']

function refOf(member: WorkspaceGroupMember): GroupMemberRef {
  return member.kind === 'workspace'
    ? { kind: 'workspace', id: member.workspaceId }
    : { kind: 'session', id: member.sessionId }
}

/**
 * Serve the groups and register the menus, the rename dialog, and the Plugins page entry for the plugin's lifetime.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  const workspaces = ctx.get('workspaces') as IWorkspaces
  const sessions = ctx.get('sessions') as ISessions
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-workspace-grouping: dictionaries')
  const t = ctx.locale.bind(NS)
  const form = ctx.configForms.get<GroupingSettings>(SETTINGS_NAMESPACE)
  const model = new GroupingModel(form)
  ctx.effect(() => model.start(), 'ui-workspace-grouping: settings form')
  const newGroupId = (): string => randomUUID()
  const failureLabel = (): string => t('menu.failed')

  const provider: WorkspaceGroupingProvider = {
    groups: model.groups,
    assign: (members, groupId) => model.edit(records => assignMembers(records, members.map(refOf), groupId)),
    orderSessions: (groupId, sessionIds) => model.edit(records => orderSessions(records, groupId, sessionIds)),
  }
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NAMESPACE], () => ctx.uiWorkspace.provideGrouping(provider)),
    'ui-workspace-grouping: sidebar groups')

  // "Move to group" lists every group plus a new one; the member's own group is shown but cannot be chosen.
  const memberActions = (member: GroupMemberRef): MenuAction[] => {
    const state = model.state.getSnapshot()
    if (!state.editable) return []
    const owner = state.records.find(record => member.kind === 'workspace'
      ? record.workspaceIds.includes(member.id)
      : record.sessionIds.includes(member.id))
    const children: MenuAction[] = [
      ...state.records.map((record): MenuAction => ({
        id: `group:${record.id}`,
        label: record.title,
        icon: { key: 'workspaceGrouping.group' },
        disabled: record.id === owner?.id,
        failureLabel: failureLabel(),
        run: () => model.edit(records => assignMembers(records, [member], record.id)),
      })),
      {
        id: 'new',
        label: t('menu.newGroup'),
        separatorBefore: state.records.length > 0,
        failureLabel: failureLabel(),
        run: () => model.edit(records => createGroup(
          records, newGroupId(), t('group.defaultTitle', { n: records.length + 1 }), [member],
        )),
      },
    ]
    return [
      { id: 'moveToGroup', label: t('menu.moveToGroup'), icon: { key: 'workspaceGrouping.group' }, separatorBefore: true, children },
      ...owner === undefined ? [] : [{
        id: 'removeFromGroup',
        label: t('menu.removeFromGroup'),
        icon: { key: 'workspaceGrouping.remove' },
        failureLabel: failureLabel(),
        run: () => model.edit(records => assignMembers(records, [member], null)),
      }],
    ]
  }

  const dialogRequest = createSnapshotStore<GroupDialogRequest | null>(null)
  ctx.slots.inject('contextMenu.icon', function* () {
    yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspaceGrouping.group' }, IconLayersOutlineRegular)
    yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspaceGrouping.remove' }, IconCloseOutlineRegular)
    yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspaceGrouping.rename' }, IconEditOutlineRegular)
    yield ctx.slots.register({ name: 'contextMenu.icon', key: 'workspaceGrouping.delete' }, IconTrashOutlineRegular)
  })
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspaceGrouping.workspace', target: 'workspace', order: 280,
    observe: () => [model.state],
    resolve: ({ workspaceId }) => memberActions({ kind: 'workspace', id: workspaceId }),
  }), 'ui-workspace-grouping: Workspace menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspaceGrouping.session', target: 'session', order: 350,
    observe: () => [model.state, workspaces.list],
    resolve: ({ sessionId }) => {
      // Only Sessions outside every Workspace join groups; a Workspace's Sessions move with their Workspace.
      const snapshot = workspaces.list.getSnapshot()
      const summary = sessions.list.getSnapshot().byId[sessionId]
      if (summary === undefined || summary.blank || summary.origin === 'subagent' || summary.origin === 'side'
        || snapshot.items.some(workspace => workspace.sessionIds.includes(sessionId))) return []
      return memberActions({ kind: 'session', id: sessionId })
    },
  }), 'ui-workspace-grouping: Session menu')
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspaceGrouping.group', target: 'workspaceGroup', order: 100,
    observe: () => [model.state],
    resolve: ({ groupId, title }) => {
      if (!model.state.getSnapshot().editable) return []
      return [
        {
          id: 'rename', label: t('menu.rename'), icon: { key: 'workspaceGrouping.rename' },
          run: () => { dialogRequest.set({ action: 'rename', groupId, title }) },
        },
        {
          id: 'delete', label: t('menu.delete'), icon: { key: 'workspaceGrouping.delete' }, danger: true, separatorBefore: true,
          run: () => { dialogRequest.set({ action: 'delete', groupId, title }) },
        },
      ]
    },
  }), 'ui-workspace-grouping: group menu')

  const dialogInjected = (): GroupDialogOverlayInjected => ({
    hooks: { dialogRequest },
    settleDialog: () => { dialogRequest.set(null) },
    renameGroup: (groupId, title) => {
      model.edit(records => renameGroup(records, groupId, title)).catch((reason: unknown) => {
        console.warn('workspace group rename rejected:', reason)
      })
    },
    deleteGroup: groupId => model.edit(records => deleteGroups(records, [groupId])),
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'workspace-grouping.dialog', locale: NS, inject: dialogInjected,
  }, GroupDialogOverlay))

  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NAMESPACE], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'workspace-grouping', order: 40, label: () => t('title'), locale: NS,
    inject: (): GroupsPageInjected => ({
      hooks: { grouping: model.state, workspaceList: workspaces.list, sessionList: sessions.list, hostInfo },
      edit: change => model.edit(change),
      newGroupId,
    }),
  }, GroupsPage))), 'ui-workspace-grouping: page')
}
