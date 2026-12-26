/** Subagent message debugger preferences stored in the Host user-settings document. */

import z from '@deepseek-ai/schemastery'
import type { SubagentDebuggerDirection, SubagentDebuggerKind, SubagentDebuggerMessageType } from './types.ts'

/** Settings namespace owned by the debugger: its cordis row id in the shipped bundles. */
export const SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE = 'subagent-message-debugger'

/** Where the debugger is active: in every Session, or only in the selected places. */
export const SUBAGENT_DEBUGGER_SCOPES = ['all', 'selected'] as const

/** One value of {@link SUBAGENT_DEBUGGER_SCOPES}. */
export type SubagentDebuggerScope = typeof SUBAGENT_DEBUGGER_SCOPES[number]

/** Which Sessions the debugger is active in, which messages it holds there, and whether it shows the others. */
export interface SubagentDebuggerSettings {
  /** `all` covers every Session; `selected` covers the groups, Workspaces, and Sessions chosen below. */
  readonly scope: SubagentDebuggerScope
  /** Workspace groups covered by the `selected` scope, with every member Workspace and Session. */
  readonly scopeGroupIds: readonly string[]
  /** Workspaces covered by the `selected` scope. */
  readonly scopeWorkspaceIds: readonly string[]
  /** Whether the `selected` scope covers Sessions outside every Workspace. */
  readonly scopeOutsideWorkspaces: boolean
  /** Cover only Sessions whose first turn starts at or after this Unix time in milliseconds; 0 covers older ones too. */
  readonly newSessionsSince: number
  /** Hold a new subagent's initial task. */
  readonly initialTasks: boolean
  /** Hold `send_message` messages between agents. */
  readonly agentMessages: boolean
  /** Hold the settlement notice a creator receives when its subagent ends. */
  readonly settlements: boolean
  /** Hold messages from a creator to a subagent (Main → Sub). */
  readonly mainToSub: boolean
  /** Hold messages from a subagent to a creator (Sub → Main). */
  readonly subToMain: boolean
  /** Show messages that are not held in the debugger as read-only entries. */
  readonly showUnheld: boolean
}

/** Preferences used before the Host serves the namespace or when a field is unset: nothing is held or shown. */
export const DEFAULT_SUBAGENT_DEBUGGER_SETTINGS: SubagentDebuggerSettings = {
  scope: 'all',
  scopeGroupIds: [],
  scopeWorkspaceIds: [],
  scopeOutsideWorkspaces: false,
  newSessionsSince: 0,
  initialTasks: false,
  agentMessages: false,
  settlements: false,
  mainToSub: true,
  subToMain: true,
  showUnheld: false,
}

/** Field schemas of the debugger preferences. */
export const SubagentDebuggerSettingsFields = {
  scope: z.union(SUBAGENT_DEBUGGER_SCOPES.map(value => z.const(value))).default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.scope)
    .description('Sessions the debugger is active in: all of them, or only the selected groups, Workspaces, and Sessions outside every Workspace.'),
  scopeGroupIds: z.array(z.string()).default([])
    .description('Workspace groups covered by the selected scope.'),
  scopeWorkspaceIds: z.array(z.string()).default([])
    .description('Workspaces covered by the selected scope.'),
  scopeOutsideWorkspaces: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.scopeOutsideWorkspaces)
    .description('Whether the selected scope covers Sessions outside every Workspace.'),
  newSessionsSince: z.natural().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.newSessionsSince)
    .description('Cover only Sessions whose first turn starts at or after this Unix time in milliseconds; 0 covers older Sessions too.'),
  initialTasks: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.initialTasks)
    .description('Hold the initial task that starts a subagent.'),
  agentMessages: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.agentMessages)
    .description('Hold messages that agents send each other with send_message.'),
  settlements: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.settlements)
    .description('Hold the notice a creator receives when its subagent ends.'),
  mainToSub: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.mainToSub)
    .description('Hold messages that travel from a creator to a subagent (Main → Sub).'),
  subToMain: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.subToMain)
    .description('Hold messages that travel from a subagent to a creator (Sub → Main).'),
  showUnheld: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.showUnheld)
    .description('Show messages that are not held in the debugger as read-only entries, without delaying them.'),
}

/**
 * Classify one message for the preferences and the window.
 * @param kind - request or response.
 * @param initial - whether the request is a new subagent's initial task.
 * @returns the initial task, a later agent message, or a settlement notice.
 */
export function messageTypeOf(kind: SubagentDebuggerKind, initial: boolean): SubagentDebuggerMessageType {
  if (kind === 'response') return 'settlement'
  return initial ? 'task' : 'message'
}

/** Preference field that selects each message type. */
const TYPE_FIELD = {
  task: 'initialTasks',
  message: 'agentMessages',
  settlement: 'settlements',
} as const satisfies Record<SubagentDebuggerMessageType, keyof SubagentDebuggerSettings>

/**
 * What the preferences do with a message.
 * @param settings - current preferences.
 * @param type - message type.
 * @param direction - travel direction.
 * @returns `hold` when both the type and the direction are selected, `show` when the others are shown
 * read-only, otherwise `skip`.
 */
export function treatmentOf(
  settings: SubagentDebuggerSettings,
  type: SubagentDebuggerMessageType,
  direction: SubagentDebuggerDirection,
): 'hold' | 'show' | 'skip' {
  const directionSelected = direction === 'main-to-sub' ? settings.mainToSub : settings.subToMain
  if (settings[TYPE_FIELD[type]] && directionSelected) return 'hold'
  return settings.showUnheld ? 'show' : 'skip'
}
