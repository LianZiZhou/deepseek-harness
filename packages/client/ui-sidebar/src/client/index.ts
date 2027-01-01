/** Registers the sidebar shell and global panel navigation. */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls ctx.configForms and the General settings group slot.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the Session root standard-props merge.
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SidebarConfig } from '../types.ts'
import type { SidebarPanelMetadata, SidebarRootInjected, SidebarSectionInjected } from './contract/slots.ts'
import { completeOrder, createPanelLayout, movePanel, type PanelLayoutValues } from './panel-layout.ts'
import { PanelEntriesGroup, type PanelEntriesGroupInjected } from './PanelEntriesGroup.tsx'
import { HeaderLeadingControls } from './HeaderLeadingControls.tsx'
import { SidebarRoot } from './SidebarRoot.tsx'
import { PanelIcon, PanelTrailing } from './PanelIcon.tsx'
import { en, ja, es, fr, de, ru, pt, zh, type SidebarKey } from './locales.ts'

export type {
  SidebarBrandMarkOwnerProps, SidebarBrandNameOwnerProps, SidebarFooterActionOwnerProps,
  SidebarPanelActionEntry, SidebarPanelActionsOwnerProps, SidebarPanelIconOwnerProps, SidebarPanelMetadata,
  SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps, SidebarSessionActionOwnerProps,
  SidebarSettingsOwnerProps, SectionScroller, SidebarSectionHookContext, SidebarSectionInjected, UseSectionScroller,
} from './contract/slots.ts'
export type { SidebarKey } from './locales.ts'

/** The section occupant receives the scroller hook from each render's hookContext. */
const SIDEBAR_SECTION_INJECT: SidebarSectionInjected = {
  hooks: { sectionScroller: (_standard, { useSectionScroller }) => useSectionScroller },
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Sidebar controls and global panel copy. */
    sidebar: SidebarKey
  }
}

/** Settings namespace of the sidebar's Host half: its cordis row id in the shipped bundle. */
const SETTINGS_NAMESPACE = 'ui-sidebar'

/** Dictionary namespace owned by this plugin. */
const NS = 'sidebar'

interface WorkspaceNavigation {
  startSession(workspaceId?: Parameters<SidebarRootInjected['startSession']>[0]): void
}

/** Services required by the sidebar plugin. */
export const inject = ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts', 'configForms']

/** Registers the sidebar shell and its service callbacks.
 * @param ctx - Client root context.
 * @param config - Host-synced arrangement of the panel entries, shown until the settings form answers.
 */
export function apply(ctx: ClientContext, config: SyncedConfig<SidebarConfig>): void {
  const workspaceNavigation = (ctx as ClientContext & { uiWorkspace: WorkspaceNavigation }).uiWorkspace
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar: dictionaries')
  const layout = createPanelLayout(config, ctx.configForms.get<PanelLayoutValues>(SETTINGS_NAMESPACE))
  ctx.effect(() => layout.start(), 'ui-sidebar: panel arrangement')
  const panels = createSnapshotStore<readonly SidebarPanelMetadata[]>([], { flush: 'sync' })
  let defaultOrder: readonly string[] = []
  const syncPanels = (): void => {
    const registered = ctx.slots.entriesOfSlot('sidebar.panellist').map(({ options }) => {
      // The list registration requires an id; StoredEntry erases the slot kind.
      const id = options.id as MainPanelId
      return { id, order: options.order ?? 0, label: resolveSlotLabel(options.label) ?? id }
    }).sort((a, b) => a.order - b.order)
    defaultOrder = registered.map(({ id }) => id)
    const positions = new Map(completeOrder(defaultOrder, layout.state.getSnapshot().panelOrder).map((id, index) => [id, index]))
    const position = ({ id }: SidebarPanelMetadata): number => positions.get(id) as number
    const next = registered.toSorted((a, b) => position(a) - position(b))
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index] as SidebarPanelMetadata
      return panel.id === candidate.id && panel.order === candidate.order && panel.label === candidate.label
    })) return
    panels.set(next)
  }
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'ui-sidebar: panel entries')
  ctx.effect(() => ctx.locale.subscribe(syncPanels), 'ui-sidebar: panel labels')
  ctx.effect(() => layout.state.subscribe(syncPanels), 'ui-sidebar: panel order')
  const setPanelHidden = (id: string, hidden: boolean): Promise<boolean> => {
    const { hiddenPanels } = layout.state.getSnapshot()
    if (hidden === hiddenPanels.includes(id)) return Promise.resolve(true)
    return layout.edit({ hiddenPanels: hidden ? [...hiddenPanels, id] : hiddenPanels.filter(entry => entry !== id) })
  }
  const entryActions = {
    getSnapshot: () => ctx.slots.entriesOfSlot('sidebar.panellist.actions').length > 0,
    subscribe: (listener: () => void) => ctx.slots.subscribe('sidebar.panellist.actions', listener),
  }

  const injectProps = (): SidebarRootInjected => ({
    // The shell's New Session button rides the Workspace UI's shared action
    // (current Session Workspace, then recent Workspace).
    startSession: (workspaceId) => { workspaceNavigation.startSession(workspaceId) },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    selectPanel: (id) => { ctx.layout.selectPanel(id) },
    setPinned: (id, pinned) => {
      // A refused edit restores the row, which is the visible result; the log keeps the reason.
      setPanelHidden(id, !pinned).catch((reason: unknown) => { console.warn('sidebar panel visibility was not saved:', reason) })
    },
    trackEntryClick: (attributes) => { ctx.get('productAnalytics')?.track('sidebar_menu_click', attributes) },
    hooks: { panels, shortcuts: ctx.shortcuts.catalog, panelLayout: layout.state, entryActions },
  })
  ctx.slots.inject('sidebar', function* () {
    yield ctx.slots.registerFactory({
      name: 'sidebar.panel.icon', scope: 'root', inline: true,
      children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
    }, PanelIcon)
    yield ctx.slots.registerFactory({
      name: 'sidebar.panel.trailing', scope: 'root', inline: true,
      children: { 'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true } },
    }, PanelTrailing)
    yield ctx.slots.register({
      name: 'sidebar',
      locale: NS,
      children: {
        'sidebar.brand.mark': { kind: 'single', scope: 'root' },
        'sidebar.brand.name': { kind: 'single', scope: 'root' },
        'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
        'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
        'sidebar.workspaces': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT },
        'sidebar.settings': { kind: 'single', scope: 'root' },
        'sidebar.footer.action': { kind: 'list', scope: 'root' },
        'sidebar.session.action': { kind: 'hoc', scope: 'root' },
      },
      inject: injectProps,
    }, SidebarRoot)
  })
  // macOS desktop hides the collapsed sidebar entirely, so the open/New
  // Session controls move into the frame's window-chrome seat beside the
  // traffic lights; the occupant reuses the shell's injected actions, and
  // the AppFrame mounts the seat only while the column is fully hidden.
  ctx.slots.inject('shell.leading', () => ctx.slots.register({
    name: 'shell.leading',
    locale: NS,
    inject: injectProps,
  }, HeaderLeadingControls))
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NAMESPACE], () =>
    ctx.slots.inject('settings.general.group', () => ctx.slots.register({
      name: 'settings.general.group', id: 'sidebar', order: 25, locale: NS,
      label: () => ctx.locale.bind(NS)('entries.title'),
      inject: (): PanelEntriesGroupInjected => ({
        hooks: { panels, panelLayout: layout.state, entryActions },
        setHidden: setPanelHidden,
        setShowMore: showMore => layout.edit({ showMore }),
        move: (id, target, side) => layout.edit({
          panelOrder: movePanel(completeOrder(defaultOrder, layout.state.getSnapshot().panelOrder), id, target, side),
        }),
        reset: layout.reset,
      }),
    }, PanelEntriesGroup))), 'ui-sidebar: settings group')
  syncPanels()
}
