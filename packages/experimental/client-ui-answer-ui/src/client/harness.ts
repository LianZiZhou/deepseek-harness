/** The user's sessions and plugins for `ui` programs, available only while the saved setting allows it. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { HIDDEN_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import type {} from '@deepseek-ai/dsh-plugin-manager/types'
import type { AnswerUiSettingsValues } from './settings-form.ts'
import type { HarnessLists, HarnessPlugin, HarnessSession } from './runtime/protocol.ts'

/** What an interface can use of DeepSeek Harness, always after a click. */
export interface HarnessFace {
  /** The user's lists, or undefined while access is off. */
  readonly lists: SnapshotStore<HarnessLists | undefined>
  /** Open a listed session. @param id - session id from the program. */
  readonly openSession: (id: string) => void
  /** Open a listed plugin's page. @param name - package name. */
  readonly openPlugin: (name: string) => void
  /** Open the Plugins page's install dialog with a package filled in; the user checks and installs it there. @param name - package name. */
  readonly reviewInstall: (name: string) => void
  /** Open this plugin's settings. */
  readonly openSettings: () => void
}

/** Newest sessions a program can read. */
const MAX_SESSIONS = 200
/** Session rows change with every streamed step; programs receive them at most this often. */
const PUBLISH_MS = 1_000

const directoryName = (path: string | undefined): string => path?.split(/[\\/]/).findLast(part => part !== '') ?? ''

/** Read the sessions the sidebar lists, newest first. */
function sessionsOf(ctx: Context): HarnessSession[] {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  const archived = new Set(ctx.workspaces.list.getSnapshot().archivedSessionIds)
  return ids.flatMap((id) => {
    const row = byId[id]
    if (row === undefined || row.blank || row.origin === 'subagent' || archived.has(id)) return []
    return [{ id, title: row.displayTitle, workspace: directoryName(row.cwd), running: row.running, updatedAt: row.updatedAt }]
  }).toSorted((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_SESSIONS)
}

/** Read the plugins the Plugins page lists, in the interface language. */
async function pluginsOf(ctx: Context): Promise<HarnessPlugin[]> {
  const result = await ctx.remote.pluginManager.listBundles({})
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
  return result.value.filter(bundle => !HIDDEN_BUNDLES.has(bundle.name) && (bundle.installed || bundle.official)
    && (bundle.installed || bundle.enabled || bundle.listedByDefault !== false)).map(bundle => ({
    name: bundle.name,
    title: bundle.meta?.title === undefined ? bundle.name : ctx.locale.resolveText(bundle.meta.title) || bundle.name,
    description: bundle.meta?.description === undefined ? '' : ctx.locale.resolveText(bundle.meta.description),
    version: bundle.version ?? '', installed: bundle.availability !== 'missing', enabled: bundle.enabled, official: bundle.official,
  }))
}

/**
 * Publish the lists while the saved setting allows it and this Peer may list plugins.
 * @param ctx - Client plugin lifetime; it ends every subscription.
 * @param form - saved configuration of the Host plugin. A Peer that cannot read it has no access.
 * @param bundle - package whose page holds this plugin's settings.
 * @returns the lists and the actions an interface can request.
 */
export function openHarness(ctx: Context, form: SettingsFormScope<AnswerUiSettingsValues>, bundle: string): HarnessFace {
  const lists = createSnapshotStore<HarnessLists | undefined>(undefined)
  ctx.inject(['workspaces', 'remote:pluginManager'], (scope) => { followHarness(scope, form, lists) })
  return {
    lists,
    openSession: (id) => {
      if (lists.getSnapshot()?.sessions.some(row => row.id === id) !== true) return
      const target = ctx.sessions.list.getSnapshot().ids.find(item => item === id)
      if (target !== undefined) ctx.get('uiWorkspace')?.openSession(target)
    },
    openPlugin: (name) => { ctx.get('pluginNavigation')?.openBundle(name) },
    reviewInstall: (name) => { if (lists.getSnapshot() !== undefined) ctx.get('pluginNavigation')?.openInstall(name) },
    openSettings: () => { ctx.get('pluginNavigation')?.openBundle(bundle) },
  }
}

function followHarness(
  ctx: Context, form: SettingsFormScope<AnswerUiSettingsValues>, lists: SnapshotStore<HarnessLists | undefined>,
): void {
  let plugins: readonly HarnessPlugin[] = []
  let loading: symbol | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let published = ''
  const allowed = (): boolean => form.getSnapshot().value?.harnessAccess === true
  const publish = (): void => {
    const next = allowed() ? { sessions: sessionsOf(ctx), plugins } : undefined
    const text = next === undefined ? '' : JSON.stringify(next)
    if (text === published) return
    published = text
    lists.set(next)
  }
  const loadPlugins = async (): Promise<void> => {
    if (!allowed()) return
    const request = loading = Symbol('plugins')
    try {
      const value = await pluginsOf(ctx)
      if (loading !== request) return
      plugins = value
      publish()
    } catch (error) {
      if (loading === request) ctx.logger.warn(`answer-ui: the plugin list could not be read: ${String(error)}`)
    }
  }
  const soon = (): void => {
    if (!allowed()) return
    timer ??= setTimeout(() => { timer = undefined; publish() }, PUBLISH_MS)
  }
  let open = false
  const follow = (): void => {
    if (allowed() === open) return
    open = !open
    publish()
    void loadPlugins()
  }
  ctx.effect(() => {
    const disposers = [
      form.subscribe(follow), ctx.sessions.list.subscribe(soon), ctx.workspaces.list.subscribe(soon),
      ctx.remote.$on('plugin-manager/changed', () => { void loadPlugins() }),
      ctx.on('connection/reset', () => { void loadPlugins() }), ctx.on('locale/change', () => { void loadPlugins() }),
    ]
    follow()
    return () => {
      loading = undefined
      clearTimeout(timer)
      for (const dispose of disposers) dispose()
      lists.set(undefined)
    }
  }, 'answer-ui: harness lists')
}
