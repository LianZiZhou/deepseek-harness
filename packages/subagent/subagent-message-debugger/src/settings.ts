/** Subagent message debugger preferences stored in the Host user-settings document. */

import z from '@deepseek-ai/schemastery'

/** Settings namespace owned by the debugger: its cordis row id in the shipped bundles. */
export const SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE = 'subagent-message-debugger'

/** Which messages the debugger holds. */
export interface SubagentDebuggerSettings {
  /** Hold requests: initial tasks and `send_message` follow-ups. */
  readonly requests: boolean
  /** Hold responses: a subagent's settlement notice to its creator. */
  readonly responses: boolean
  /** Hold messages from a creator to a subagent (Main → Sub). */
  readonly mainToSub: boolean
  /** Hold messages from a subagent to a creator (Sub → Main). */
  readonly subToMain: boolean
}

/** Preferences used before the Host serves the namespace or when a field is unset: nothing is held. */
export const DEFAULT_SUBAGENT_DEBUGGER_SETTINGS: SubagentDebuggerSettings = {
  requests: false,
  responses: false,
  mainToSub: true,
  subToMain: true,
}

/** Field schemas of the debugger preferences. */
export const SubagentDebuggerSettingsFields = {
  requests: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.requests)
    .description('Hold requests: a subagent\'s initial task and send_message follow-ups.'),
  responses: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.responses)
    .description('Hold responses: the notice a creator receives when its subagent ends.'),
  mainToSub: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.mainToSub)
    .description('Hold messages that travel from a creator to a subagent (Main → Sub).'),
  subToMain: z.boolean().default(DEFAULT_SUBAGENT_DEBUGGER_SETTINGS.subToMain)
    .description('Hold messages that travel from a subagent to a creator (Sub → Main).'),
}

/**
 * Whether the preferences hold a message.
 * @param settings - current preferences.
 * @param kind - request or response.
 * @param direction - travel direction.
 * @returns true when both the kind and the direction are selected.
 */
export function holdsMessage(
  settings: SubagentDebuggerSettings,
  kind: 'request' | 'response',
  direction: 'main-to-sub' | 'sub-to-main',
): boolean {
  const kindSelected = kind === 'request' ? settings.requests : settings.responses
  const directionSelected = direction === 'main-to-sub' ? settings.mainToSub : settings.subToMain
  return kindSelected && directionSelected
}
