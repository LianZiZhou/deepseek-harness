/** Browser copy of the debugger preference values that the Host package owns; a test keeps both equal. */

import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'

/** Settings namespace served by `@deepseek-ai/dsh-subagent-message-debugger`. */
export const SUBAGENT_DEBUGGER_SETTINGS_NAMESPACE = 'subagent-message-debugger'

/** Preferences shown before the Host serves the namespace or when a field is unset: nothing is held or shown. */
export const DEFAULT_SUBAGENT_DEBUGGER_SETTINGS: SubagentDebuggerSettings = {
  initialTasks: false,
  agentMessages: false,
  settlements: false,
  mainToSub: true,
  subToMain: true,
  showUnheld: false,
}
