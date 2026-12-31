/** Client-safe payloads and event declarations owned by the agent-preset domain. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Dictionary keys carrying one shipped preset's display copy. */
export type BuiltInPresetCopyKey =
  | 'presetStandardName' | 'presetStandardDescription'
  | 'presetChatName' | 'presetChatDescription'
  | 'presetAgentName' | 'presetAgentDescription'
  | 'presetMinimalName' | 'presetMinimalDescription'
  | 'presetCordisName' | 'presetCordisDescription'

/** Preset roster fields needed to resolve display copy. */
export interface PresetDisplaySource {
  /** Stable preset id. */
  readonly id: string
  /** Unlocalized name published by the preset. */
  readonly name?: string
  /** Unlocalized description published by the preset. */
  readonly description?: string
}

/** Display copy resolved for the active locale. */
export interface PresetDisplayText {
  /** Localized built-in name or the preset's own fallback name. */
  readonly name: string
  /** Localized built-in description or the preset's own description. */
  readonly description?: string
}

/**
 * One declared preset as a client reads it.
 */
export interface AgentPresetRow {
  /** Stable identifier; also the label's fallback. */
  readonly id: string
  /** Whether a session naming no preset composes this one. */
  readonly isDefault: boolean
  /** Display name the preset published. */
  readonly name?: string
  /** One sentence on what this preset is for. */
  readonly description?: string
  /** Why this preset cannot compose a session; absent when it can. */
  readonly broken?: string
}

/** The roster one deployment currently supplies. */
export interface AgentPresetRoster {
  /** Selectable declarations, including activation failures for Settings diagnostics. */
  readonly presets: readonly AgentPresetRow[]
  /** Current switch value, omitted when no legacy declaration is installed. */
  readonly legacyEnabled?: boolean
  /** Recorded ids governed by the switch, including historical selections. */
  readonly legacyIds?: readonly string[]
  /** Effective display metadata keyed by recorded ids absent from the picker. */
  readonly unavailable?: Readonly<Record<string, PresetDisplaySource>>
}

/** One preset's declared composition, rendered for reading. */
export interface AgentPresetDocument {
  /** The preset the composition belongs to. */
  readonly agentPreset: string
  /** The declared child plugin list as entry-list YAML, `!!js` expressions included. */
  readonly content: string
  /** Display name the preset published. */
  readonly name?: string
  /** One sentence on what this preset is for. */
  readonly description?: string
}

/** 一次没有指定预设的新会话请求。 */
export interface NewSessionPresetRequest {
  /** 请求的工作目录，按请求中的写法。 */
  readonly cwd: string
  /** 将被重新使用的空白会话；新建会话时缺省。 */
  readonly sessionId?: SessionId
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The request omitted a preset and the deployment has no default. */
    'agent-preset/no-default': { readonly available: readonly string[] }
    /** No declaration supplies the resolved preset id. */
    'agent-preset/not-found': { readonly agentPreset: string; readonly available: readonly string[] }
    /** The id is unusable, already taken, or its composition cannot be installed. */
    'agent-preset/invalid': { readonly agentPreset: string; readonly reason: string }
    /** A turn has started under the session's recorded preset, or one is running, so its composition is fixed. */
    'agent-preset/locked': { readonly sessionId: SessionId; readonly agentPreset: string }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Preset the Session's log records, or null when it records none. */
    agentPreset: string | null
    /** Whether the Session's preset can still change: no turn has started under the recorded one. */
    agentPresetSelectable: boolean
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 为没有指定预设的新会话选择 Agent 预设；没有监听者回答时使用注册表的默认预设。
     * 只在创建新会话或重新使用空白会话时询问，恢复和分叉会话沿用各自记录的预设。
     * 回答的预设不存在或无法使用、或者监听者失败时，注册表写日志并使用默认预设。
     * @mode waterfall
     * @param request - 新会话的目录，以及将被重新使用的空白会话。
     * @param next - 询问下一个监听者；最后得到 undefined。
     * @returns 预设 id，或 undefined 表示不指定。
     */
    'agent-preset/new-session'(request: NewSessionPresetRequest, next: () => Promise<string | undefined>): Promise<string | undefined>
    /**
     * One session committed a different agent preset to its durable log.
     * Consumers invalidate only state derived from that session's composition.
     * @mode emit
     * @param sessionId - the session whose composition changed.
     * @param agentPreset - the preset recorded by the committed selection.
     */
    'agent-preset/selected'(sessionId: SessionId, agentPreset: string): void
  }
}

export {}
