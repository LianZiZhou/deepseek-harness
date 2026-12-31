/**
 * 新会话默认值的分层数据：每一层是一份可选字段的集合，Host 应用和客户端预览共用。只有类型。
 * @module @deepseek-ai/dsh-session-defaults/types
 */
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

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
  readonly provider: string
  readonly model: string
}

/** `replace` 丢弃更低层的内容，`append` 接在更低层的内容之后。 */
export type StackMode = 'replace' | 'append'

/** 新会话聊天框里预先填好的文字。 */
export interface StartText {
  readonly mode: StackMode
  readonly text: string
}

/** 一层填写的默认值；没有的字段沿用更低的层。 */
export interface SessionDefaults {
  /** 会话模式，即 Agent 预设 id。 */
  readonly agentPreset?: string
  /** 权限预设名。 */
  readonly permission?: string
  readonly model?: ModelRoute
  readonly reasoningEffort?: string
  readonly startText?: StartText
}

/** 供应商层和模型层由模型决定是否生效，所以不能再指定模型。 */
export type RouteDefaults = Omit<SessionDefaults, 'model'>

/** 一个供应商的默认值和它各个模型的默认值。 */
export interface ProviderDefaults {
  readonly defaults?: RouteDefaults
  readonly models?: Readonly<Record<string, RouteDefaults>>
}

/** 用户保存的全部层。 */
export interface SessionDefaultsSettings {
  /** 层的次序，从最低到最高；后面的覆盖前面的。 */
  readonly order: readonly DefaultsScopeKind[]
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
