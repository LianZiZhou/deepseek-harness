/** Browser copy of the debugger preference values that the Host package owns; a test keeps both equal. */

import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'

/** Settings namespace served by `@deepseek-ai/dsh-subagent-message-debugger`. */
export const SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE = 'subagent-message-debugger'

/** Preferences shown before the Host serves the namespace or when a field is unset: nothing is held or shown. */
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

/** A field that saves on change has no staged draft, so it never shows the form's override badge and reset. */
export const IMMEDIATE_FIELD = {
  overridden: false, overriddenLabel: '', resetLabel: '',
  /* v8 ignore next -- the reset button shows only on an overridden field. */
  onReset: () => {},
} as const
