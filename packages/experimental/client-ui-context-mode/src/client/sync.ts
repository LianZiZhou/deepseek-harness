/** 共享目录的读数、同步区块调用的 Host 操作，以及列表的分组和草稿状态。 */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SharedDatabase, SharedDeleteBlock, SyncConflict, SyncDirectory, SyncOffer, SyncOverview, SyncResolution,
} from '@deepseek-ai/dsh-context-mode/types'
import { workspaceTitleOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { ContextModeKey } from './locales.ts'
import { directoryChoice, type ContextModeFormState } from './settings-form.ts'

/** 页面对共享目录的了解。 */
export type SyncView =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed' }
  | {
    readonly phase: 'ready'
    readonly overview: SyncOverview
    /** Host 账户的主目录，路径缩写为 `~`。 */
    readonly home: string | undefined
    /** 之后的一次读取失败，当前内容来自更早的读取。 */
    readonly stale: boolean
  }

/** 对话中的提示要求设置页显示的目录。 */
export interface SyncFocus {
  readonly directory: string
  /** 保存着这个目录记录的共享数据库。Host 要到 DSH 首次索引后才知道两者的对应关系。 */
  readonly databaseKey: string
  /** 页面还没有滚动到这个目录。 */
  readonly pending: boolean
}

/** 同步区块读取的状态和调用的 Host 操作。每个操作只针对一个目录或一个共享数据库。 */
export interface ContextModeSyncInjected {
  hooks: { contextModeSync: HostObservable<SyncView>; contextModeSyncFocus: HostObservable<SyncFocus | undefined> }
  /** @returns 读数发布之后，无论成功与否。Host 正在合并时要等合并结束。 */
  refreshSync: () => Promise<void>
  /**
   * @param directory - 已保存为开启同步的目录。
   * @returns 合并结束且目录状态已发布之后；合并失败记在目录状态里，Host 拒绝请求时 reject。
   */
  syncNow: (directory: string) => Promise<void>
  /**
   * @param directory - 已保存为开启同步的目录。
   * @returns 等待选择的冲突；Host 无法读取时 reject。
   */
  readConflicts: (directory: string) => Promise<readonly SyncConflict[]>
  /**
   * @param directory - 冲突所属的目录。
   * @param resolutions - 每个冲突保留哪一侧。
   * @returns 仍在等待选择的冲突数；Host 拒绝时 reject，两侧都不改动。
   */
  resolveConflicts: (directory: string, resolutions: readonly SyncResolution[]) => Promise<number>
  /**
   * @param key - 用户确认删除的共享数据库。
   * @returns 删除成功为 undefined；数据库仍在使用时返回原因，且数据库保留。其他失败 reject。
   */
  deleteShared: (key: string) => Promise<SharedDeleteBlock | undefined>
  /** 页面已滚动到提示指向的目录。 */
  syncFocused: () => void
}

/** 对话输入区上方的提示读取的状态和操作。 */
export interface SyncOfferInjected {
  hooks: {
    /** 每个已询问目录的答复；没有条目表示还没有答复。 */
    contextModeOffers: HostObservable<Readonly<Record<string, SyncOffer>>>
    /** 当前是否可以打开插件页。 */
    contextModeNavigation: HostObservable<boolean>
  }
  /** 向 Host 询问一个目录是否显示提示；处理过的目录不再询问。 */
  checkOffer: (directory: string) => void
  /** 记录提示已处理，并打开插件设置页，定位到这个目录的同步开关。 */
  openSyncSettings: (directory: string) => void
  /** 记录提示已处理。 */
  dismissOffer: (directory: string) => void
}

/** 一个共享数据库，以及与它同步的 DSH 目录。 */
export interface DatabaseGroup {
  readonly database: SharedDatabase
  readonly directories: readonly SyncDirectory[]
}

/**
 * 按共享数据库给目录分组。提示指向的目录即使 Host 还没有列出或对应，也排在保存着它的记录的数据库下，用户才能为它开启同步。
 * @param overview - 一次读数。
 * @param focus - 提示指向的目录。
 * @returns 每个数据库及其目录，以及共享目录里还没有数据库的目录。
 */
export function groupDirectories(overview: SyncOverview, focus: Pick<SyncFocus, 'directory' | 'databaseKey'> | undefined): {
  readonly groups: readonly DatabaseGroup[]
  readonly unmatched: readonly SyncDirectory[]
} {
  const keys = new Set(overview.databases.map(database => database.key))
  const known = focus === undefined || overview.directories.some(row => row.directory === focus.directory)
    ? overview.directories
    : [...overview.directories, { directory: focus.directory, enabled: false, running: false, received: 0, sent: 0, conflicts: 0 }]
  const listed = known.map(row => row.directory === focus?.directory ? { databaseKey: focus.databaseKey, ...row } : row)
  return {
    groups: overview.databases.map(database => ({ database, directories: listed.filter(row => row.databaseKey === database.key) })),
    unmatched: listed.filter(row => row.databaseKey === undefined || !keys.has(row.databaseKey)),
  }
}

/**
 * 给共享数据库取显示名。数据库按 Git 仓库建立，名称取最近使用的工作树。
 * @param group - 数据库及其目录。
 * @returns 工作树或目录的名称；都没有时为数据库的目录名。
 */
export function databaseTitle(group: DatabaseGroup): string {
  const path = group.database.contents?.worktrees[0]?.path ?? group.directories[0]?.directory
  return path === undefined ? group.database.key : workspaceTitleOf(path)
}

/** context-mode 记录的程序名对应的显示名。 */
const PROGRAMS: Readonly<Record<string, string>> = { 'claude-code': 'Claude Code', codex: 'Codex' }

/**
 * 把 context-mode 记录的程序名转成显示名。DSH 通过 OpenCode 入口运行 context-mode，它的记录和 OpenCode 的记录都叫 `opencode`。
 * @param agent - 记录中的程序名。
 * @param t - 翻译函数。
 * @returns 显示名；不认识的程序显示原名。
 */
export function programName(agent: string, t: (key: ContextModeKey) => string): string {
  return agent === 'opencode' ? t('programDsh') : PROGRAMS[agent] ?? agent
}

/** 一个目录的开关草稿。 */
export interface DirectoryDraft {
  /** 同步开关的草稿：目录自己的设置，没有时跟随默认。 */
  readonly sync: boolean
  /** context-mode 的草稿是否对此目录开启。关闭时这个目录不同步。 */
  readonly contextMode: boolean
  /** 保存后是否同步，与 Host 当前使用的设置不同。 */
  readonly unsaved: boolean
}

/** 计算目录草稿所需的表单字段。 */
export type SyncFormState = Pick<ContextModeFormState,
  'enabledByDefault' | 'projectOverrides' | 'syncByDefault' | 'syncOverrides' | 'syncConflicts' | 'saved'>

/**
 * 读取一个目录的开关草稿，并与已保存的设置比较。
 * @param form - 表单草稿和已保存的值。
 * @param directory - 目录。
 * @returns 两个开关的草稿，以及保存后是否改变同步状态。
 */
export function directoryDraft(form: SyncFormState, directory: string): DirectoryDraft {
  const contextMode = directoryChoice(form.projectOverrides, directory, form.enabledByDefault.text === 'true')
  const sync = directoryChoice(form.syncOverrides, directory, form.syncByDefault.text === 'true')
  const { saved } = form
  const before = saved === undefined
    ? contextMode && sync
    : directoryChoice(saved.projectOverrides, directory, saved.enabledByDefault)
      && directoryChoice(saved.syncOverrides, directory, saved.syncByDefault)
  return { sync, contextMode, unsaved: (contextMode && sync) !== before }
}
