/**
 * 本插件与场景套装、提示词预设和会话模式的约定。编辑器摆放这里声明的部件、保存改动，由本插件画出内容；
 * 没有加载本插件时，编辑器不显示它们。只有类型。
 */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PromptPresetInput } from '@deepseek-ai/dsh-prompt-presets/types'
import type { ScenarioKit } from '@deepseek-ai/dsh-scenario-kits/types'
import type { DefaultsTarget } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsSettings, SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { ItemNames } from './names.ts'
import type { SessionDefaultsPageState } from './page-store.ts'
import type { FinalResultState, PreviewRequest } from './result-store.ts'
import type { CatalogInjected } from './use-catalog.ts'

/** 会话模式的名单。 */
export interface SessionModeRoster {
  readonly status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  /** 已有的全部模式。 */
  readonly options: readonly { readonly id: string }[]
  /** 现在可以选择的模式。 */
  readonly offered: readonly { readonly id: string }[]
}

/** `ctx.sessionModes`：为新会话选择模式所需的名单和名称，由会话模式插件提供。 */
export interface SessionModes {
  /** 模式名单；设置、连接变化后自动更新。 */
  readonly roster: HostObservable<SessionModeRoster>
  /** 读取名单。 */
  load(): Promise<void>
  /**
   * 按当前语言得出模式的名称。
   * @param id - 模式 id。
   * @returns 名称；名单中没有时为 id 本身。
   */
  nameOf(id: string): string
}

/** 一项内容在哪些层作为默认值，以及还没有保存的改动。 */
export interface DefaultTargetsState {
  /** 正在编辑的套装或提示词预设；新建的内容保存之前使用不会与真实 id 相同的占位 id。 */
  readonly item: DefaultsTarget
  readonly status: 'loading' | 'ready' | 'error'
  /** 改动所依据的 Host 数据；没有读到时为 null。 */
  readonly view: SessionDefaultsView | null
  /** 编辑后的各层。 */
  readonly draft: SessionDefaultsSettings | null
  readonly dirty: boolean
  readonly saving: boolean
  /** 上一次保存为什么没有成功；`conflict` 表示别处先保存了修改，只能重新载入。 */
  readonly problem: { readonly kind: 'conflict' } | { readonly kind: 'failed'; readonly reason?: string } | null
}

/** 编辑一项内容的“默认用于”。 */
export interface DefaultTargetsEditor {
  readonly store: HostObservable<DefaultTargetsState>
  /** 修改各层；改动留在草稿里。 */
  readonly change: (change: (settings: SessionDefaultsSettings) => SessionDefaultsSettings) => void
  /** 放弃改动；别处已经改过时重新读取。 */
  readonly revert: () => Promise<void>
  /**
   * 保存改动；内容本身必须已经保存。
   * @param id - 内容的 id；新建的内容从占位 id 换成它。
   * @returns 全部改动都已保存时为 true。
   */
  readonly save: (id: string) => Promise<boolean>
  /** 编辑器关闭后调用。 */
  readonly close: () => void
}

/** `ctx.defaultTargets`：把套装和提示词预设设为各层的默认值。 */
export interface DefaultTargets {
  /**
   * 开始编辑一项内容的“默认用于”。
   * @param kind - 内容的种类。
   * @param id - 内容的 id；新建时为 undefined。
   * @returns 编辑器；读取完成前 `view` 为 null。
   */
  edit(kind: DefaultsTarget['kind'], id: string | undefined): DefaultTargetsEditor
  /**
   * 从全部层里去掉一项内容，供删除它之前调用。
   * @param target - 内容。
   * @returns 没有完成时的原因；完成后为 undefined。
   */
  forget(target: DefaultsTarget): Promise<{ readonly reason?: string } | undefined>
}

/** 套装给聊天框设的值；没有的字段沿用。 */
export type KitComposerValues = Pick<ScenarioKit, 'agentPreset' | 'permission' | 'model' | 'reasoningEffort' | 'startText'>

/** `sessionDefaults.kitComposer` 的属性。 */
export interface KitComposerInput {
  readonly values: KitComposerValues
  /** 引用的套装给出的值，在没有设自己的值时显示。 */
  readonly inherited: KitComposerValues
  readonly disabled: boolean
  /** 换成新的一组值；需要确认的权限在此之前已经问过用户。 */
  readonly onChange: (values: KitComposerValues) => void
}

/** `sessionDefaults.targets` 的属性。 */
export interface TargetsInput {
  readonly targets: DefaultTargetsState
  readonly disabled: boolean
  readonly onChange: DefaultTargetsEditor['change']
  /** 放弃改动并重新读取。 */
  readonly onReload: () => void
  /** 部署已把它设为默认预设时，可以移除的一项；没有时省略。 */
  readonly builtin?: { readonly onRemove: () => void }
}

/** `sessionDefaults.result` 的属性。 */
export interface FinalResultInput {
  /** 正在编辑的内容；`id` 必须是 Host 接受的 id，新建时可以是任何还没有使用的 id。 */
  readonly draft:
    | { readonly kind: 'kit'; readonly id: string; readonly document: ScenarioKit }
    | { readonly kind: 'prompt-preset'; readonly id: string; readonly document: PromptPresetInput }
  readonly targets: DefaultTargetsState
}

/** `sessionDefaults.usedBy` 的属性。 */
export interface UsedByInput {
  /** 已保存的套装或提示词预设。 */
  readonly item: DefaultsTarget
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 把套装和提示词预设设为各层的默认值；由管理会话默认值的插件提供。 */
    defaultTargets: DefaultTargets
    /** 为新会话选择模式所需的名单和名称；由会话模式插件提供。 */
    sessionModes: SessionModes
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /** 聊天框外观的编辑器，给一个套装设会话模式、权限、模型、推理强度和开场文字。 */
    'sessionDefaults.kitComposer': {
      scope: 'root'
      locale: 'settings.sessionDefaults'
      props: KitComposerInput
      inject: CatalogInjected & { confirmPermission: (preset: string) => Promise<boolean> }
    }
    /** “默认用于”：一个套装或提示词预设在哪些层作为默认值。 */
    'sessionDefaults.targets': {
      scope: 'root'
      locale: 'settings.sessionDefaults'
      props: TargetsInput
      inject: CatalogInjected & { hooks: { names: HostObservable<ItemNames> }; loadNames: () => void }
    }
    /** 列表的一行：已保存的各层里，哪些以它为默认值；只读，没有时不画。 */
    'sessionDefaults.usedBy': {
      scope: 'root'
      inline: true
      locale: 'settings.sessionDefaults'
      props: UsedByInput
      inject: CatalogInjected & {
        hooks: { saved: HostObservable<Pick<SessionDefaultsPageState, 'view'>> }
        /** 还没有读到各层时读取；同时显示的各行只读取一次。 */
        load: () => void
      }
    }
    /** “最终结果”：保存以后，在所选工作区新建的会话得到的全部内容。 */
    'sessionDefaults.result': {
      scope: 'root'
      locale: 'settings.sessionDefaults'
      props: FinalResultInput
      inject: CatalogInjected & {
        hooks: { names: HostObservable<ItemNames>; result: HostObservable<FinalResultState> }
        /** 预览这个请求；与正在显示的相同时不重复请求。 */
        show: (request: PreviewRequest) => void
        retry: () => void
        close: () => void
        loadNames: () => void
        /** 资源库选中的项目，或者主视图正在显示的工作区。 */
        currentWorkspace: () => WorkspaceId | undefined
      }
    }
  }
}
