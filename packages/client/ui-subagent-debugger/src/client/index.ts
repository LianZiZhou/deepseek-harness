/**
 * Subagent message debugger, browser half: answers the forwarded
 * `subagent-debugger/intercept` waterfall by holding each message in a
 * separate popup window until the user sends, edits, or interrupts it, and adds the
 * plugin's page on the Plugins page.
 */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
// Type-only: the Context merges of the services the plugin injects.
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: the SlotMap rows the plugin registers into.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import type {} from '@deepseek-ai/dsh-subagent-message-debugger/types'
import { ComposerLauncher, type ComposerLauncherInjected } from './ComposerLauncher.tsx'
import { DebuggerWindow, type DebuggerWindowInjected } from './DebuggerWindow.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type SubagentDebuggerKey } from './locales.ts'
import { SettingsCard, type SettingsCardInjected } from './SettingsCard.tsx'
import { SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE } from './settings.ts'
import { openDebuggerPopup } from './popup.ts'
import { createPopupController } from './popup-controller.ts'
import { createDebuggerStore } from './store.ts'

export type { SubagentDebuggerKey } from './locales.ts'
export type { DebuggerEntry, DebuggerEntryStatus, DebuggerState, DebuggerStore } from './store.ts'
export type { ComposerLauncherInjected, ComposerLauncherProps } from './ComposerLauncher.tsx'
export type { DebuggerWindowInjected, DebuggerWindowProps } from './DebuggerWindow.tsx'
export type { PopupState } from './popup-controller.ts'
export type { SettingsCardInjected, SettingsCardProps } from './SettingsCard.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Subagent message debugger copy. */
    subagentDebugger: SubagentDebuggerKey
  }
}

/** Required services: slots, Session scopes, locale, Remote events, configuration forms, and the Workspace and group lists. */
export const inject = ['slots', 'sessions', 'locale', 'remote', 'configForms', 'workspaces', 'uiWorkspace']

/**
 * Answer held messages and register the window and the Plugins page entry for the plugin's lifetime.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-subagent-debugger: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = createDebuggerStore()
  const form = ctx.configForms.get<SubagentDebuggerSettings>(SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE)

  ctx.remote.$on('subagent-debugger/intercept', function (request) {
    const { agent: _agent, ...fields } = request
    return store.hold(fields, ctx.sessions.scopeOf(this))
  })

  const popup = createPopupController(store, (title, onClosed) => openDebuggerPopup(window, title, onClosed), () => t('title'))
  ctx.effect(popup.attach, 'ui-subagent-debugger: popup')

  const docked = createSnapshotStore(false)
  const setDocked = (value: boolean): void => { docked.set(value) }
  const face: DebuggerWindowInjected = {
    hooks: { debugger: store.state, debuggerPopup: popup.state, launcherDocked: docked },
    answer: store.answer,
    setOpen: store.setOpen,
    select: store.select,
    clearAnswered: store.clearAnswered,
  }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'subagent-debugger.window', locale: NS, inject: () => face,
  }, DebuggerWindow))

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'subagent-debugger.launcher', order: -10, locale: NS,
    inject: (): ComposerLauncherInjected => ({
      hooks: { debugger: store.state, debuggerPopup: popup.state },
      setOpen: store.setOpen,
      setDocked,
    }),
  }, ComposerLauncher))

  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  ctx.effect(() => ctx.configForms.whileServed([SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'subagent-debugger', order: 45, label: () => t('title'), locale: NS,
    inject: (): SettingsCardInjected => ({
      hooks: {
        debuggerSettings: form, workspaceList: ctx.workspaces.list, sessionList: ctx.sessions.list,
        workspaceGrouping: ctx.uiWorkspace.grouping, hostInfo, locale: ctx.locale,
      },
      save: patch => form.mutate(Object.entries(patch).map(([field, value]) => ({
        op: 'set', path: [field], value: typeof value === 'object' ? [...value] : value,
      }))),
      openWindow: () => { store.setOpen(true) },
    }),
  }, SettingsCard))), 'ui-subagent-debugger: page')
}
