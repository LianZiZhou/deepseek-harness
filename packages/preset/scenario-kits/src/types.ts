/**
 * Client-safe payloads, failure codes, and declaration merges owned by the scenario-kit domain. Types only.
 * @module @deepseek-ai/dsh-scenario-kits/types
 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/**
 * How a kit's Skill or MCP server list joins a Session's set. `add` includes every listed item on top of the
 * project's set. `only` includes the listed items, the deployment's always-on items, and the items the project's own
 * files provide, and excludes every other item.
 */
export type ScenarioKitListMode = 'only' | 'add'

/** One kit list of Skill names or MCP `serverName`s with the mode the user chose for it. */
export interface ScenarioKitList {
  /** `only` keeps only the listed, always-on, and project-provided items; `add` adds the listed items to the project's set. */
  readonly mode: ScenarioKitListMode
  /** Skill names or MCP `serverName`s, each once. */
  readonly items: readonly string[]
}

/** 套件为新会话选择的模型。 */
export interface ScenarioKitModel {
  /** 供应商 id。 */
  readonly provider: string
  /** 该供应商的模型 id。 */
  readonly model: string
}

/** 套件在新会话聊天框里预先填好的文字。 */
export interface ScenarioKitStartText {
  /** `replace` 丢弃套件之前已有的文字，`append` 接在它后面。 */
  readonly mode: 'replace' | 'append'
  /** 文字内容；空字符串与 `replace` 一起使用时只丢弃之前的文字。 */
  readonly text: string
}

/** The glyph a kit card and the kit picker show; a closed set the Web client maps to its icons. */
export type ScenarioKitIcon = 'layers' | 'code' | 'globe' | 'database' | 'terminal' | 'mail' | 'plan' | 'users'

/**
 * 套件可以组合多个父项，显式指定的预设与列表模式优先于继承值。
 */
export interface ScenarioKit {
  /** Display name. */
  readonly name: string
  /** One sentence on what the kit is for. */
  readonly description?: string
  /** Card and picker glyph; absent shows `layers`. */
  readonly icon?: ScenarioKitIcon
  /** 旧格式的父项，在 includes 之前展开。 */
  readonly extends?: string
  /** 按顺序引用的套件，不能重复或与 extends 重叠。 */
  readonly includes?: readonly string[]
  /** Agent preset id a blank Session is composed under. */
  readonly agentPreset?: string
  /** 空白会话使用的权限预设名。 */
  readonly permission?: string
  /** 空白会话使用的模型。 */
  readonly model?: ScenarioKitModel
  /** 推理强度 id，由模型定义；没有 `model` 时用于会话已有的模型。 */
  readonly reasoningEffort?: string
  /** 新会话聊天框里预先填好的文字，由 session-defaults 填入。 */
  readonly startText?: ScenarioKitStartText
  /** 当前套件开启的提示词模板，在依赖项之后去重。 */
  readonly promptTemplates?: readonly string[]
  /** Skill 与继承项合并，模式以当前套件为准。 */
  readonly skills?: ScenarioKitList
  /** MCP 服务器与继承项合并，模式以当前套件为准。 */
  readonly mcp?: ScenarioKitList
}

/** 会话记录的实际展开结果，不依赖后续的套件配置。 */
export interface ScenarioKitExpansion {
  /** 展开顺序的逆序，首项始终是当前套件。 */
  readonly chain: readonly string[]
  readonly agentPreset?: string
  readonly permission?: string
  readonly model?: ScenarioKitModel
  readonly reasoningEffort?: string
  /** 按展开顺序合并的文字；其中任何一个套件使用 `replace` 时，结果也是 `replace`。 */
  readonly startText?: ScenarioKitStartText
  /** Prompt template ids, ancestors first, each once. */
  readonly promptTemplates: readonly string[]
  readonly skills?: ScenarioKitList
  readonly mcp?: ScenarioKitList
}

/** Kind of one name a kit refers to. */
export type ScenarioKitReferentKind = 'agent-preset' | 'permission' | 'model' | 'prompt-template' | 'skill' | 'mcp'

/** One name a kit's expansion refers to that this deployment does not supply; a model is named `provider/model`. */
export interface ScenarioKitReferent {
  readonly kind: ScenarioKitReferentKind
  readonly name: string
}

/** 未保存套件的展开结果及当前环境缺少的资源。 */
export interface ScenarioKitPreview {
  readonly expansion: ScenarioKitExpansion
  /** 缺少其中任何一项时套件不能应用。 */
  readonly missing: readonly ScenarioKitReferent[]
  /** 供应商目录里没有的模型。套件仍可应用，只跳过模型和推理强度；目录没有回答时不列出。 */
  readonly unavailable?: readonly ScenarioKitReferent[]
  /** 套件生效前能力库关闭的资源，与完全缺失的资源区分。 */
  readonly disabled?: readonly ScenarioKitReferent[]
  /** 项目中的 MCP 定义尚未获信任或已更改。 */
  readonly untrusted?: readonly string[]
}

/** Which layer supplied a kit; a `deployment` kit cannot be deleted. */
export type ScenarioKitSource = 'deployment' | 'user'

/**
 * Where a project's default kit is stored. `private` is this profile's settings, keyed by Workspace id, and stays on
 * this machine; `shared` is `<projectRoot>/.dsh/scenario-kit.json`, which a team can commit. A private default wins.
 */
export type ScenarioKitDefaultLayer = 'private' | 'shared'

/** A project's default kit and the layer that set it. */
export interface ScenarioKitProjectDefault {
  readonly kit: string
  readonly layer: ScenarioKitDefaultLayer
}

/** One kit as a client reads it. */
export interface ScenarioKitRow extends ScenarioKitPreview {
  /** Stable identifier, also the storage key. */
  readonly kit: string
  /** The stored document. */
  readonly document: ScenarioKit
  readonly source: ScenarioKitSource
}

/** Everything a picker or editor needs in one read. */
export interface ScenarioKitRoster {
  /** Every stored kit, sorted by name. */
  readonly kits: readonly ScenarioKitRow[]
  /** The Workspace the roster was read for, when the request named one. */
  readonly workspaceId?: WorkspaceId
  /** That Workspace's default kit, when one is set. */
  readonly projectDefault?: ScenarioKitProjectDefault
  /** Namespace revision to send back as `expectedRevision`. */
  readonly revision: number
  /** Whether this deployment can store a kit at all. */
  readonly writable: boolean
  /** Most kits this deployment stores. */
  readonly maxKits: number
}

/** Request of a roster read. */
export interface ScenarioKitListRequest {
  /** Project whose default kit and project Skills the roster includes. */
  readonly workspaceId?: WorkspaceId
}

/** Request that sets or clears a project's default kit in one layer. */
export interface ScenarioKitProjectDefaultRequest {
  readonly workspaceId: WorkspaceId
  /** The kit, or `null` to clear the layer's default. */
  readonly kit: string | null
  readonly layer: ScenarioKitDefaultLayer
}

/** What applying a kit did to the receiving Session's Agent preset. */
export type ScenarioKitAgentPresetOutcome =
  /** The Session was blank and now runs the kit's preset. */
  | 'applied'
  /** The Session already ran the kit's preset. */
  | 'unchanged'
  /** The Session has started, so its preset is fixed; the other parts still applied. */
  | 'locked'
  /** The kit names no Agent preset. */
  | 'none'

/** 应用套件时会话的一项设置得到的结果。 */
export type ScenarioKitFieldOutcome =
  /** 已写入会话。 */
  | 'applied'
  /** 会话原来就是这个值。 */
  | 'unchanged'
  /** 会话已经开始，保持原值。 */
  | 'locked'
  /** 当前环境不能使用这个值，会话保持原值。 */
  | 'unavailable'
  /** 套件没有指定这一项。 */
  | 'none'

/** The kit one Session runs, as its log records it, with the context a picker shows. */
export interface ScenarioKitSessionState {
  /** The recorded kit, or `null` when the Session runs none. */
  readonly kit: string | null
  /** The recorded expansion, or `null` when the Session runs no kit. */
  readonly expansion: ScenarioKitExpansion | null
  /** 套件是否由用户在会话里选择；为 false 时来自默认值，或者会话没有套件。 */
  readonly chosen: boolean
  /** The Workspace that contains the Session's working directory. */
  readonly workspaceId?: WorkspaceId
  /** That Workspace's default kit. */
  readonly projectDefault?: ScenarioKitProjectDefault
}

/** Outcome of applying a kit to one Session. */
export interface ScenarioKitApplyResult {
  readonly kit: string | null
  readonly expansion: ScenarioKitExpansion | null
  readonly agentPreset: ScenarioKitAgentPresetOutcome
  readonly permission: ScenarioKitFieldOutcome
  readonly model: ScenarioKitFieldOutcome
  readonly reasoningEffort: ScenarioKitFieldOutcome
}

/** 仅按所选项目检查缺失资源，导入的套件仍保存在用户配置中。 */
export interface ScenarioKitImportRequest extends ScenarioKitListRequest {
  /** A YAML document whose top-level `kits` mapping holds kits keyed by id. */
  readonly yaml: string
  /** Replace a stored user kit with the same id; otherwise such a kit is skipped. */
  readonly replace?: boolean
}

/** Outcome of a YAML import. */
export interface ScenarioKitImportReport {
  /** Imported kit ids, in document order. */
  readonly imported: readonly string[]
  /** Kits left out, with the reason. */
  readonly skipped: readonly { readonly kit: string; readonly reason: string }[]
  /** Imported kits whose expansion refers to names this deployment does not supply. */
  readonly missing: readonly { readonly kit: string; readonly referents: readonly ScenarioKitReferent[] }[]
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    scenarioKit: ScenarioKitState
  }
  interface SessionProjectionMap {
    /** The kit the Session runs and its recorded expansion. */
    scenarioKit: ScenarioKitRecord
  }
}

/** The kit one Session records: its id and expansion, both `null` when it runs none. */
export interface ScenarioKitRecord {
  readonly kit: string | null
  readonly expansion: ScenarioKitExpansion | null
  /** 套件是否由用户在会话里选择，包括选择不使用套件。为 true 时默认套件不再影响会话。 */
  readonly chosen: boolean
}

/** 会话投影保存的状态，比客户端读到的记录多一项内部标记。 */
export interface ScenarioKitState extends ScenarioKitRecord {
  /** 记录来自较早的版本，它把套件的模板写成了会话里手动打开的模板。 */
  readonly templateToggles: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The stored kits or a project default changed. Payload-free because every consumer re-reads the roster.
     * @mode emit
     */
    'scenario-kit/changed'(): void
    /**
     * One Session recorded a kit, or cleared it with `null`.
     * @mode emit
     * @param sessionId - the Session whose kit changed.
     * @param kit - the recorded kit id, or null.
     */
    'scenario-kit/applied'(sessionId: SessionId, kit: string | null): void
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No stored kit carries that id. */
    'scenario-kit/not-found': { readonly kit: string; readonly available: readonly string[] }
    /** The document is unusable: a bad id, an unknown or cyclic parent, a repeated item, or a bound. */
    'scenario-kit/invalid': { readonly kit: string; readonly reason: string }
    /** The kit comes from the deployment's composition, or the deployment composes no settings service. */
    'scenario-kit/read-only': { readonly kit: string }
    /** 删除前必须先移除其他套件对该项的直接引用。 */
    'scenario-kit/in-use': { readonly kit: string; readonly children: readonly string[] }
    /** The stored document moved past the revision the caller read. */
    'scenario-kit/conflict': { readonly kit: string; readonly revision: number }
    /** The kit refers to names this deployment does not supply, so it cannot be applied. */
    'scenario-kit/missing-referent': { readonly kit: string; readonly missing: readonly ScenarioKitReferent[] }
    /** A request names a Workspace that no registration carries. */
    'scenario-kit/unknown-workspace': { readonly workspaceId: WorkspaceId }
    /** A YAML import document is not YAML or has no `kits` mapping. */
    'scenario-kit/invalid-import': { readonly reason: string }
    /** A project's `.dsh/scenario-kit.json` cannot be read or fails validation. */
    'scenario-kit/invalid-shared-default': { readonly path: string; readonly reason: string }
  }
}
