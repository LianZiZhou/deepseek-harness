/** Optional Remote contribution and Plugins-page registrations of context-mode. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-context-mode/remote'
import type { ContextModeStatus as Status, SyncDirectory, SyncOffer, SyncOverview } from '@deepseek-ai/dsh-context-mode/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ContextModeSettings } from './ContextModeSettings.tsx'
import type { ContextModeStatusInjected, StatusView } from './ContextModeStatus.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { ContextModeSettingsForm, type ContextModeSettingsValues } from './settings-form.ts'
import { SyncOfferNotice } from './SyncOfferNotice.tsx'
import type { ContextModeSyncInjected, SyncFocus, SyncOfferInjected, SyncView } from './sync.ts'

/** Services required to mount the Remote and the page entries. */
export const inject = ['remote', 'slots', 'locale', 'configForms']

/** Package whose page carries the form and the status section. */
export const BUNDLE = '@deepseek-ai/dsh-context-mode-bundle'
/** Row id of the Host plugin in the bundle's patch, which names its settings entry. */
const ROW = 'context-mode'

/** 保存设置后远程服务可能重挂；这些选择在重挂之间保留，且不写进浏览器存储。 */
interface Kept {
  /** 项目列表中展开的项目。 */
  readonly selection: SnapshotStore<string | undefined>
  /** 对话中的提示要求同步区块显示的目录。 */
  readonly focus: SnapshotStore<SyncFocus | undefined>
}

/** 读取共享目录，并把同步区块的操作接到远程服务上。 */
function syncFace(ctx: Context, signal: AbortSignal, focus: Kept['focus']): ContextModeSyncInjected {
  const view = createSnapshotStore<SyncView>({ phase: 'loading' })
  let reading = 0
  const readOverview = async (): Promise<SyncOverview | undefined> => {
    try {
      const result = await ctx.remote.contextMode.syncOverview(signal)
      return result.ok ? result.value : undefined
    } catch (_unreachable) {
      // 传输失败和 Host 拒绝在页面上是同一种结果。
      return undefined
    }
  }
  const refreshSync = async (): Promise<void> => {
    const turn = ++reading
    const next = await readOverview()
    if (turn !== reading || signal.aborted) return
    if (next === undefined) {
      const shown = view.getSnapshot()
      view.set(shown.phase === 'ready' ? { ...shown, stale: true } : { phase: 'failed' })
      return
    }
    view.set({ phase: 'ready', overview: next, home: ctx.remote.$host.home, stale: false })
  }
  // Host 在操作结束时返回目录的新状态：先发布它，再重新读取数据库的大小和记录数。
  const settled = (row: SyncDirectory): void => {
    const shown = view.getSnapshot()
    if (shown.phase === 'ready') {
      const { directories } = shown.overview
      const listed = directories.some(item => item.directory === row.directory)
      const next = listed ? directories.map(item => item.directory === row.directory ? row : item) : [...directories, row]
      view.set({ ...shown, overview: { ...shown.overview, directories: next } })
    }
    void refreshSync()
  }
  return {
    hooks: { contextModeSync: view, contextModeSyncFocus: focus },
    refreshSync,
    syncNow: async (directory) => {
      const result = await ctx.remote.contextMode.syncNow({ directory }, signal)
      if (!result.ok) throw result.error
      settled(result.value)
    },
    readConflicts: async (directory) => {
      const result = await ctx.remote.contextMode.syncConflicts({ directory }, signal)
      if (!result.ok) throw result.error
      return result.value
    },
    resolveConflicts: async (directory, resolutions) => {
      const result = await ctx.remote.contextMode.resolveConflicts({ directory, resolutions }, signal)
      if (!result.ok) throw result.error
      settled(result.value)
      return result.value.conflicts
    },
    deleteShared: async (key) => {
      const result = await ctx.remote.contextMode.deleteSharedDatabase({ key }, signal)
      if (result.ok) {
        const shown = view.getSnapshot()
        if (shown.phase === 'ready') {
          view.set({ ...shown, overview: { ...shown.overview, databases: shown.overview.databases.filter(row => row.key !== key) } })
        }
        void refreshSync()
        return undefined
      }
      const { error } = result
      if (error.code !== 'contextMode/shared-in-use') throw error
      // Host 拒绝删除说明列表已经过时。
      void refreshSync()
      return error.details.reason
    },
    syncFocused: () => {
      const shown = focus.getSnapshot()
      if (shown?.pending === true) focus.set({ ...shown, pending: false })
    },
  }
}

/** 在对话输入区上方登记开启同步的提示。远程服务卸载时提示随之撤下。 */
function registerOffer(ctx: Context, signal: AbortSignal, focus: Kept['focus']): void {
  const offers = createSnapshotStore<Readonly<Record<string, SyncOffer>>>({})
  const asking = new Set<string>()
  const answered = new Set<string>()
  const publish = (directory: string, offer: SyncOffer): void => { offers.set({ ...offers.getSnapshot(), [directory]: offer }) }
  const readOffer = async (directory: string): Promise<SyncOffer | undefined> => {
    try {
      const result = await ctx.remote.contextMode.syncOffer({ directory }, signal)
      return result.ok ? result.value : undefined
    } catch (_unreachable) {
      // 问不到答复时不显示提示。
      return undefined
    }
  }
  const ask = async (directory: string): Promise<void> => {
    const offer = await readOffer(directory)
    asking.delete(directory)
    // 等待期间用户可能已经处理了提示。
    if (signal.aborted || offer === undefined || answered.has(directory)) return
    publish(directory, offer)
  }
  const answer = async (directory: string): Promise<void> => {
    answered.add(directory)
    publish(directory, { show: false })
    try {
      await ctx.remote.contextMode.answerSyncOffer({ directory }, signal)
    } catch (_unreachable) {
      // 提示已经收起；Host 没有记下答复时，下次加载页面会再提示一次。
    }
  }
  // 插件页只在当前 Peer 可以使用时提供导航。
  const navigation = createSnapshotStore(false)
  ctx.inject(['pluginNavigation'], (scope: Context) => {
    scope.effect(() => {
      navigation.set(true)
      return () => { navigation.set(false) }
    }, 'context-mode: plugin navigation presence')
  })
  const face: SyncOfferInjected = {
    hooks: { contextModeOffers: offers, contextModeNavigation: navigation },
    checkOffer: (directory) => {
      // 设置和共享目录都会变化，所以每次打开对话都重新询问。
      if (answered.has(directory) || asking.has(directory)) return
      asking.add(directory)
      void ask(directory)
    },
    openSyncSettings: (directory) => {
      const offer = offers.getSnapshot()[directory]
      if (offer?.show !== true) return
      focus.set({ directory, databaseKey: offer.databaseKey, pending: true })
      void answer(directory)
      ctx.get('pluginNavigation')?.openBundle(BUNDLE)
    },
    dismissOffer: (directory) => { void answer(directory) },
  }
  // 提示排在输入区上方各面板的最上面，离输入框最远。
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'context-mode.sync-offer', order: -20, locale: NS, inject: () => face,
  }, SyncOfferNotice))
}

function registerUi(ctx: Context, { selection, focus }: Kept): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
  const form = new ContextModeSettingsForm(ctx.configForms.get<ContextModeSettingsValues>(ROW))
  ctx.effect(() => () => { form.dispose() })
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'context-mode: status queries')
  const status = createSnapshotStore<StatusView>({ phase: 'loading' })
  let reading = 0
  const readStatus = async (): Promise<Status | undefined> => {
    try {
      const result = await ctx.remote.contextMode.status(lifetime.signal)
      return result.ok ? result.value : undefined
    } catch (_unreachable) {
      // A transport failure and a Host refusal read the same on the page.
      return undefined
    }
  }
  const refresh = async (): Promise<void> => {
    const turn = ++reading
    const next = await readStatus()
    if (turn !== reading || lifetime.signal.aborted) return
    if (next === undefined) {
      const shown = status.getSnapshot()
      status.set(shown.phase === 'ready' ? { ...shown, stale: true } : { phase: 'failed' })
      return
    }
    if (!next.workspaces.some(row => row.directory === selection.getSnapshot())) selection.set(undefined)
    status.set({
      phase: 'ready', status: next, today: new Date().toISOString().slice(0, 10), home: ctx.remote.$host.home, stale: false,
    })
  }
  const section: ContextModeStatusInjected = {
    hooks: { contextModeStatus: status, contextModeProject: selection },
    selectProject: (directory) => { selection.set(directory) },
    refresh,
    report: async (directory, kind) => {
      const result = await ctx.remote.contextMode.report({ directory, kind }, lifetime.signal)
      if (!result.ok) throw result.error
      return result.value
    },
    purge: async (directory) => {
      const result = await ctx.remote.contextMode.purge({ directory }, lifetime.signal)
      if (!result.ok) throw result.error
      void refresh()
    },
  }
  const config = form.inject()
  const sync = syncFace(ctx, lifetime.signal, focus)
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE, locale: NS,
    inject: () => ({ ...config, ...section, ...sync, hooks: { ...config.hooks, ...section.hooks, ...sync.hooks } }),
  }, ContextModeSettings))
  registerOffer(ctx, lifetime.signal, focus)
}

/**
 * Mount the context-mode Remote and withdraw the page entries before it.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated context-mode Remote definitions.
 * @returns disposer that removes both contributions.
 */
export async function mountContextMode(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  // 远程服务在保存后可能重挂。保留当前项目，不保留旧报告或清理确认，也不把路径写进浏览器存储。
  const kept: Kept = {
    selection: createSnapshotStore<string | undefined>(undefined),
    focus: createSnapshotStore<SyncFocus | undefined>(undefined),
  }
  const ui = ctx.inject(['remote:contextMode', ...inject.slice(1)], (child) => { registerUi(child, kept) })
  try { await ui } catch (error) { await ui.dispose(); await unmountRemote(); throw error }
  return async () => { await ui.dispose(); await unmountRemote() }
}
