/**
 * 没有生效的默认值，以及预览一个假设的新会话的请求和结果。只有类型。
 * @module @deepseek-ai/dsh-session-defaults/preview-types
 */
import type { CapabilityLayer, CapabilityLayerChanges, CapabilityPreviewItem } from '@deepseek-ai/dsh-capability-library/types'
import type { PromptPresetInput } from '@deepseek-ai/dsh-prompt-presets/types'
import type { ScenarioKit, ScenarioKitPreview, ScenarioKitReferent } from '@deepseek-ai/dsh-scenario-kits/types'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type {
  ChosenKit, DefaultsConflict, DefaultsField, DefaultsSource, ModelRoute, ResolvedDefaults, SessionDefaultsSettings,
} from './types.ts'

/** 各层给出的一个值没有写入会话的原因。 */
export type SkippedReason =
  /** 没有保存这个套件或提示词预设。 */
  | 'not-stored'
  /** 套件引用的名称不存在，见 {@link SkippedDefault.missing}。 */
  | 'missing-referent'
  /** 当前环境不能使用这个值。 */
  | 'unavailable'
  /** 供应商还没有回答；会话先保持原来的模型和推理强度，得到回答后再应用。 */
  | 'unanswered'

/** 各层给出、但没有写入会话的一个值。 */
export interface SkippedDefault {
  readonly field: Exclude<DefaultsField, 'startText'>
  /** 值的 id；模型写成 `供应商/模型`。 */
  readonly value: string
  /** 给出它的层。 */
  readonly sources: readonly DefaultsSource[]
  readonly reason: SkippedReason
  /** 套件引用、但不存在的名称。 */
  readonly missing?: readonly ScenarioKitReferent[]
  /** 写入日志的英文说明，包括供应商或其他服务给出的原因。 */
  readonly message: string
}

/** 预览哪一个新会话，以及用哪些尚未保存的内容代替已保存的内容。 */
export interface SessionDefaultsPreviewRequest {
  /** 会话所在的工作区；省略时会话不属于任何工作区。 */
  readonly workspaceId?: WorkspaceId
  /** 用户在会话里自己选的模型；省略时由各层决定。 */
  readonly route?: ModelRoute
  /** 用户在会话里自己选的套件，`null` 表示选择了不使用套件；省略时由各层决定。 */
  readonly kit?: string | null
  /** 代替已保存的全部层。其中的次序也决定分组的技能和 MCP 服务器开关是否高于工作区的。 */
  readonly settings?: SessionDefaultsSettings
  /** 分组和工作区的技能和 MCP 服务器开关中尚未保存的部分，与 `capabilityLibrary.saveLayers` 的改动相同；没有组合能力库时不起作用。 */
  readonly capabilities?: CapabilityLayerChanges
  /** 代替或补充一个已保存的套件。 */
  readonly draftKit?: { readonly id: string; readonly document: ScenarioKit }
  /** 代替或补充一个已保存的提示词预设。 */
  readonly draftPromptPreset?: { readonly id: string; readonly document: PromptPresetInput }
}

/** 新会话实际得到的值。 */
export interface PreviewedSession {
  /** 会话模式；没有任何可用的模式时缺省。 */
  readonly agentPreset?: string
  readonly permission: string
  /** 推理强度缺省时，使用模型自己的默认值。 */
  readonly model: ModelRoute & { readonly reasoningEffort?: string }
  /** 聊天框里预先填好的文字；没有时为空字符串。 */
  readonly startText: string
}

/**
 * 生效的套件：选择它的层，会话将会记录的内容，以及当前环境关闭、没有获得信任或不提供的项目。
 * 由项目文件指定的套件不给出权限，因此它的内容里也没有权限。
 */
export interface PreviewedKit extends ChosenKit, ScenarioKitPreview {}

/**
 * 一个提示词预设参与新会话的原因：`match` 表示按模型匹配，`default` 表示它是部署默认预设，
 * `layer` 表示由某一层添加；有 `via` 时，由该层选择的套件添加。
 */
export type PreviewedPromptPresetReason = { readonly kind: 'match' | 'default' } | ({ readonly kind: 'layer' } & DefaultsSource)

/** 新会话运行的一个提示词预设。 */
export interface PreviewedPromptPreset {
  readonly id: string
  /** 全部原因，至少一个。 */
  readonly reasons: readonly PreviewedPromptPresetReason[]
}

/** 本来会参与、但没有运行的一个提示词预设。 */
export interface DroppedPromptPreset extends PreviewedPromptPreset {
  /** `exclusive`：另一个预设独占；`replaced`：更高的一层替换了它。 */
  readonly cause: 'exclusive' | 'replaced'
}

/**
 * 决定一项技能或一个 MCP 服务器能否使用的一层：`default` 表示没有任何设置，因此可用；
 * `project-file` 表示由项目自己的文件提供，也没有其他设置；`library` 是全局开关；
 * `private` 和 `shared` 是工作区的覆盖，分别保存在本机和项目文件中；`group` 是工作区所在分组的开关；`kit` 是生效的套件。
 */
export type PreviewedCapabilityDecision =
  | { readonly by: 'default' | 'project-file' | 'library' | CapabilityLayer }
  | { readonly by: 'group'; readonly groupId: WorkspaceGroupId }
  | { readonly by: 'kit'; readonly kit: string }

/** 一项技能或一个 MCP 服务器在新会话里的结果。`overrides` 是各层填写的值，已计入请求中的改动。 */
export interface PreviewedCapability extends Pick<
  CapabilityPreviewItem, 'kind' | 'name' | 'scope' | 'present' | 'mcpStatus' | 'globalSwitch' | 'globalEnabled' | 'overrides' | 'enabled'
> {
  /** 给出这个结果的最高的一层。 */
  readonly decidedBy: PreviewedCapabilityDecision
  /** 给出了相反的结果、因此没有生效的层，从低到高。不含 `default` 和 `project-file`。 */
  readonly overridden: readonly PreviewedCapabilityDecision[]
}

/** 一个新会话的完整结果。 */
export interface SessionDefaultsPreview {
  /** 会话实际得到的值。与 {@link resolved} 不同时，原因在 {@link skipped} 中，或者是请求指定了用户自己选的模型。 */
  readonly session: PreviewedSession
  /** 各层的解析结果和全部来源。套件给出的值带有该套件的 id，包括没有生效的套件仍然给出的权限或模型。 */
  readonly resolved: ResolvedDefaults
  readonly conflicts: readonly DefaultsConflict[]
  /** 各层给出、但没有写入会话的值。 */
  readonly skipped: readonly SkippedDefault[]
  /** 生效的套件；没有时缺省。 */
  readonly kit?: PreviewedKit
  /** 新会话的提示词预设；没有组合 prompt-presets 时缺省。 */
  readonly promptPresets?: {
    /** 运行的预设，按应用次序。 */
    readonly active: readonly PreviewedPromptPreset[]
    readonly dropped: readonly DroppedPromptPreset[]
  }
  /** 全部技能和 MCP 服务器；没有组合 capability-library 时缺省。 */
  readonly capabilities?: readonly PreviewedCapability[]
}
