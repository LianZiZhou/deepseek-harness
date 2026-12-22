/**
 * Context editor, browser half: the Context view, Chat editing (a frame
 * around each Chat row, a floating edit bar, and the Session header entry
 * that turns it on), and the plugin's page on the Plugins page. Every view of
 * one Session shares one editor store, so a change staged in the Context view
 * shows in the Chat view and the reverse.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: the Context merges of the services the plugin injects.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: the SlotMap rows the plugin registers into.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import {
  CONTEXT_EDITOR_SETTINGS_NAMESPACE, DEFAULT_CONTEXT_EDITOR_SETTINGS, type ContextEditorSettings,
} from '../settings.ts'
import { ChatFrame, type ChatFrameInjected } from './ChatFrame.tsx'
import { ChatOverlay, type ChatOverlayInjected } from './ChatOverlay.tsx'
import { ContextView, type ContextViewInjected } from './ContextView.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type ContextEditorKey } from './locales.ts'
import { SettingsCard, type SettingsCardInjected } from './SettingsCard.tsx'
import { createContextEditorStore } from './store.ts'
import type { ContextEditingRemote } from './use-context-editing.ts'

export type { ContextEditorKey } from './locales.ts'
export type { ContextEditorState, ContextEditorStore } from './store.ts'
export type { ChatFrameInjected, ChatFrameProps } from './ChatFrame.tsx'
export type { ChatOverlayInjected, ChatOverlayProps } from './ChatOverlay.tsx'
export type { ContextViewInjected, ContextViewProps } from './ContextView.tsx'
export type { SettingsCardInjected, SettingsCardProps } from './SettingsCard.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Context editor copy. */
    contextEditor: ContextEditorKey
  }
}

/** Required services: slots, Session bindings, locale, the Session Remote, and configuration forms. */
export const inject = ['slots', 'sessions', 'locale', 'remote', 'remote.session', 'configForms']

/**
 * Register the Context view, Chat editing, and the Plugins page entry for the plugin's lifetime.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-context-editor: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = createContextEditorStore()
  const form = ctx.configForms.get<ContextEditorSettings>(CONTEXT_EDITOR_SETTINGS_NAMESPACE)
  // Accepted preferences with defaults; the snapshot keeps its reference until the accepted section changes.
  let settingsValue: ContextEditorSettings | undefined
  let settingsSnapshot: ContextEditorSettings = DEFAULT_CONTEXT_EDITOR_SETTINGS
  const settings: ObservableSnapshot<ContextEditorSettings> = {
    getSnapshot: () => {
      const value = form.getSnapshot().value
      if (value !== settingsValue) {
        settingsValue = value
        settingsSnapshot = { ...DEFAULT_CONTEXT_EDITOR_SETTINGS, ...value }
      }
      return settingsSnapshot
    },
    subscribe: listener => form.subscribe(listener),
  }
  // Each Session header request bumps its Session's count; a mounted Chat edit bar enters edit mode on a change.
  const editRequests = createSnapshotStore<Record<string, number>>({})
  const revisions = new WeakMap<SessionBinding, ObservableSnapshot<number>>()
  const revisionOf = (sessionId: SessionId): ObservableSnapshot<number> => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-context-editor: session "${sessionId}" is unavailable`)
    let revision = revisions.get(binding)
    if (revision === undefined) {
      const source = binding.eventSource
      revision = { getSnapshot: () => source.getSnapshot().revision, subscribe: listener => source.subscribe(listener) }
      revisions.set(binding, revision)
    }
    return revision
  }
  const remote = (sessionId: SessionId): ContextEditingRemote => ({
    load: () => ctx.remote.session.context({ sessionId }),
    rewrite: request => ctx.remote.session.rewrite({ sessionId, ...request }),
  })

  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    // The id the view had in the Trajectory plugin, so a remembered view choice still opens it.
    id: 'trajectory-context-editor',
    order: 20,
    locale: NS,
    store,
    label: () => t('view'),
    inject: (sessionId: SessionId): ContextViewInjected => ({
      ...remote(sessionId),
      hooks: { revision: revisionOf(sessionId), settings },
      forkAt: (seq) => {
        // A context message can sit between a tool request and its results; the Host moves the
        // cut so the child inherits no unanswered tool call.
        ctx.sessions.fork({ sessionId, atSeq: seq, snap: 'balanced', increaseTitle: true })
          .then((childId) => { ctx.get('uiWorkspace')?.openSession(childId) })
          .catch((error: unknown) => {
            // A failed fork leaves the source view unchanged; the Session list shows no child.
            ctx.logger.warn('fork failed: %s', error)
          })
      },
    }),
  }, ContextView))

  ctx.slots.inject('conversation.chat.overlay', () => ctx.slots.register({
    name: 'conversation.chat.overlay',
    id: '@deepseek-ai/dsh-client-ui-context-editor/edit-bar',
    locale: NS,
    store,
    inject: (sessionId: SessionId): ChatOverlayInjected => ({
      ...remote(sessionId),
      hooks: {
        revision: revisionOf(sessionId),
        settings,
        editRequest: {
          getSnapshot: () => editRequests.getSnapshot()[sessionId] ?? 0,
          subscribe: listener => editRequests.subscribe(listener),
        },
      },
    }),
  }, ChatOverlay))

  ctx.slots.inject('conversation.chat.node.frame', () => ctx.slots.register({
    name: 'conversation.chat.node.frame',
    id: '@deepseek-ai/dsh-client-ui-context-editor/frame',
    locale: NS,
    store,
    inject: (): ChatFrameInjected => ({ hooks: { settings } }),
  }, ChatFrame))

  ctx.inject(['contextMenus', 'remoteAccess'], (scope) => {
    scope.slots.inject('contextMenu.icon', () => scope.slots.register({ name: 'contextMenu.icon', key: 'context-editor.chat-edit' }, IconEditOutlineRegular))
    scope.effect(() => scope.contextMenus.register({
      id: 'context-editor.chat-edit', target: 'sessionHeader', order: 250,
      observe: ({ sessionId }) => [scope.locale, settings, scope.remoteAccess.source('session', sessionId, 'session/rewrite')],
      resolve: ({ sessionId, view }) => settings.getSnapshot().chatEditing
        && scope.remoteAccess.source('session', sessionId, 'session/rewrite').getSnapshot()
        ? [{
          id: 'chat-edit', label: t('chatEdit'), icon: { key: 'context-editor.chat-edit' },
          // Chat editing lives in the Chat view, so other Views offer the entry disabled.
          disabled: view !== 'chat',
          run: () => {
            editRequests.update((draft) => { draft[sessionId] = (draft[sessionId] ?? 0) + 1 })
          },
        }]
        : [],
    }), 'ui-context-editor: Session header edit entry')
  })

  ctx.effect(() => ctx.configForms.whileServed([CONTEXT_EDITOR_SETTINGS_NAMESPACE], () => ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: 'context-editor', order: 40, label: () => t('title'), locale: NS,
    inject: (): SettingsCardInjected => ({
      hooks: { editorSettings: form },
      setField: (field, value) => form.set(field, value),
    }),
  }, SettingsCard))), 'ui-context-editor: page')
}
