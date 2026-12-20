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

/** The glyph a kit card and the kit picker show; a closed set the Web client maps to its icons. */
export type ScenarioKitIcon = 'layers' | 'code' | 'globe' | 'database' | 'terminal' | 'mail' | 'plan' | 'users'

/**
 * One stored scenario kit: an Agent preset, ordered prompt templates, and Skill and MCP server lists that a Session
 * starts with. Every part is optional; a kit that `extends` another inherits each part it leaves out.
 */
export interface ScenarioKit {
  /** Display name. */
  readonly name: string
  /** One sentence on what the kit is for. */
  readonly description?: string
  /** Card and picker glyph; absent shows `layers`. */
  readonly icon?: ScenarioKitIcon
  /** Parent kit whose parts this kit inherits. */
  readonly extends?: string
  /** Agent preset id a blank Session is composed under. */
  readonly agentPreset?: string
  /** Prompt template ids turned on in the Session, after the parent's. */
  readonly promptTemplates?: readonly string[]
  /** Skill list; its items join the parent's, and its mode replaces the parent's. */
  readonly skills?: ScenarioKitList
  /** MCP server list; its items join the parent's, and its mode replaces the parent's. */
  readonly mcp?: ScenarioKitList
}

/** What one kit resolves to after its `extends` chain is merged; this is what a Session records. */
export interface ScenarioKitExpansion {
  /** The kit, then each ancestor up to the root. */
  readonly chain: readonly string[]
  readonly agentPreset?: string
  /** Prompt template ids, ancestors first, each once. */
  readonly promptTemplates: readonly string[]
  readonly skills?: ScenarioKitList
  readonly mcp?: ScenarioKitList
}

/** Kind of one name a kit refers to. */
export type ScenarioKitReferentKind = 'agent-preset' | 'prompt-template' | 'skill' | 'mcp'

/** One name a kit's expansion refers to that this deployment does not supply. */
export interface ScenarioKitReferent {
  readonly kind: ScenarioKitReferentKind
  readonly name: string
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
export interface ScenarioKitRow {
  /** Stable identifier, also the storage key. */
  readonly kit: string
  /** The stored document. */
  readonly document: ScenarioKit
  /** The merged parts, empty when the kit cannot be expanded. */
  readonly expansion: ScenarioKitExpansion
  /** Names the expansion refers to that this deployment does not supply; a kit with any cannot be applied. */
  readonly missing: readonly ScenarioKitReferent[]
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

/** The kit one Session runs, as its log records it, with the context a picker shows. */
export interface ScenarioKitSessionState {
  /** The recorded kit, or `null` when the Session runs none. */
  readonly kit: string | null
  /** The recorded expansion, or `null` when the Session runs no kit. */
  readonly expansion: ScenarioKitExpansion | null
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
}

/** Request of a YAML import. */
export interface ScenarioKitImportRequest {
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
    scenarioKit: ScenarioKitRecord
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
  /** Whether the Session recorded any kit choice, `null` included, so a project default no longer applies to it. */
  readonly chosen: boolean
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
    /** Another stored kit extends the kit a request deletes. */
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
