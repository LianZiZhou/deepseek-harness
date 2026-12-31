/**
 * 新会话默认值的分层数据：每一层是一份可选字段的集合，Host 应用和客户端预览共用。只有类型。
 * @module @deepseek-ai/dsh-session-defaults/types
 */
import type { WorkspaceGroupId, WorkspaceGroupSummary, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** 层的种类。`default` 是部署和现有设置给出的值，在这里只读；其余由用户填写。 */
export type DefaultsScopeKind = 'default' | 'user' | 'group' | 'workspace' | 'provider' | 'model'

/** 某一层的具体对象。 */
export type DefaultsScope =
  | { readonly kind: 'default' }
  | { readonly kind: 'user' }
  | { readonly kind: 'group'; readonly groupId: WorkspaceGroupId }
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
  | { readonly kind: 'provider'; readonly provider: string }
  | { readonly kind: 'model'; readonly provider: string; readonly model: string }

/** 一个供应商和它的一个模型。 */
export interface ModelRoute {
  /** 供应商 id。 */
  readonly provider: string
  /** 该供应商的模型 id。 */
  readonly model: string
}

/** `replace` 丢弃更低层的内容，`append` 接在更低层的内容之后。 */
export type StackMode = 'replace' | 'append'

/** 新会话聊天框里预先填好的文字。 */
export interface StartText {
  /** 替换更低层的文字，或者接在它后面。 */
  readonly mode: StackMode
  /** 文字内容；空字符串与 `replace` 一起使用时清除更低层的文字。 */
  readonly text: string
}

/** 一层填写的默认值；没有的字段沿用更低的层。 */
export interface SessionDefaults {
  /** 会话模式，即 Agent 预设 id。 */
  readonly agentPreset?: string
  /** 权限预设名。 */
  readonly permission?: string
  /** 供应商和模型。 */
  readonly model?: ModelRoute
  /** 推理强度 id，由模型定义。 */
  readonly reasoningEffort?: string
  /** 聊天框里预先填好的文字。 */
  readonly startText?: StartText
}

/** 供应商层和模型层由模型决定是否生效，所以不能再指定模型。 */
export type RouteDefaults = Omit<SessionDefaults, 'model'>

/** 一个供应商的默认值和它各个模型的默认值。 */
export interface ProviderDefaults {
  /** 该供应商全部模型的值。 */
  readonly defaults?: RouteDefaults
  /** 以模型 id 为键。 */
  readonly models?: Readonly<Record<string, RouteDefaults>>
}

/** 用户保存的全部层。 */
export interface SessionDefaultsSettings {
  /** 层的次序，从最低到最高；后面的覆盖前面的。 */
  readonly order: readonly DefaultsScopeKind[]
  /** 全部会话的值。 */
  readonly user: SessionDefaults
  /** 以工作区分组 id 为键。 */
  readonly groups: Readonly<Record<string, SessionDefaults>>
  /** 以工作区 id 为键。 */
  readonly workspaces: Readonly<Record<string, SessionDefaults>>
  /** 以供应商 id 为键。 */
  readonly providers: Readonly<Record<string, ProviderDefaults>>
}

/** 会话所在的位置和已经确定的模型；`route` 缺省时由各层的 `model` 决定。 */
export interface DefaultsContext {
  readonly workspaceId?: WorkspaceId
  readonly groupId?: WorkspaceGroupId
  readonly route?: ModelRoute
}

/** 参与解析的一层。 */
export interface DefaultsLayer {
  readonly scope: DefaultsScope
  readonly values: SessionDefaults
}

/** 某层的值在结果中的去向。`same` 表示被更高层覆盖，但两者的值相同。 */
export type ContributionEffect = 'applied' | 'overridden' | 'same'

/** 一层对某个字段给出的值。 */
export interface DefaultsContribution<Value> {
  readonly scope: DefaultsScope
  readonly value: Value
  readonly effect: ContributionEffect
}

/** 一个字段的结果，以及按次序从低到高的全部来源。 */
export interface ResolvedField<Value, Given = Value> {
  readonly value: Value
  readonly contributions: readonly DefaultsContribution<Given>[]
}

/** 每个有值字段的解析结果。 */
export interface ResolvedDefaults {
  readonly agentPreset?: ResolvedField<string>
  readonly permission?: ResolvedField<string>
  readonly model?: ResolvedField<ModelRoute>
  readonly reasoningEffort?: ResolvedField<string>
  readonly startText?: ResolvedField<string, StartText>
}

/** 可以单独设置的字段。 */
export type DefaultsField = keyof SessionDefaults

/** 用户填写的值被另一层的不同值覆盖。 */
export interface DefaultsConflict {
  readonly field: DefaultsField
  /** 生效的那一层。 */
  readonly applied: DefaultsScope
  /** 没有生效的层，从低到高。 */
  readonly overridden: readonly DefaultsScope[]
}

/** 部署和现有设置给出的值；权限和模型总是有值。 */
export interface DefaultsBaseline extends SessionDefaults {
  readonly permission: string
  readonly model: ModelRoute
}

/** 一次读取得到设置页需要的全部 Host 数据。 */
export interface SessionDefaultsView {
  readonly settings: SessionDefaultsSettings
  /** 保存时原样带回，用来发现别处的修改。 */
  readonly revision: number
  /** 部署没有设置服务时为 false。 */
  readonly writable: boolean
  /** 部署和现有设置给出的值，即 `default` 层。 */
  readonly baseline: DefaultsBaseline
  /** 工作区分组，按侧栏次序；没有启用分组时为空。 */
  readonly groups: readonly WorkspaceGroupSummary[]
}

/** 保存全部层。 */
export interface SessionDefaultsSaveRequest {
  readonly settings: SessionDefaultsSettings
  /** 编辑所依据的 {@link SessionDefaultsView.revision}。 */
  readonly expectedRevision: number
}

/**
 * 各层上次给会话的值；没有的字段表示各层没有给过。
 * 会话的当前值与它不同，说明用户在该会话里自己改过，之后不再跟随各层。
 */
export interface AppliedDefaults {
  readonly agentPreset?: string
  readonly permission?: string
  readonly model?: ModelRoute
  /** 推理强度只对给出它时的模型有意义。 */
  readonly reasoningEffort?: ModelRoute & { readonly effort: string }
  /** 叠加之后的起始文本。 */
  readonly startText?: string
}

/** 客户端需要的部分。 */
export interface SessionStart {
  /** 聊天框里应当预先填好的文字。 */
  readonly startText?: string
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** 空白会话的起始内容；第一轮开始后为 null。 */
    sessionDefaults: SessionStart | null
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * {@link SessionDefaultsView} 中除 `revision` 以外的内容变了，使用者重新读取。
     * @mode emit
     */
    'session-defaults/changed'(): void
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 读取之后设置又被修改过。 */
    'session-defaults/conflict': { readonly revision: number }
    /** 设置不能使用，例如层的次序缺少或重复某一层。 */
    'session-defaults/invalid': { readonly reason: string }
    /** 部署没有设置服务，或者更高的配置层固定了这些设置。 */
    'session-defaults/read-only': { readonly reason: string }
  }
}
