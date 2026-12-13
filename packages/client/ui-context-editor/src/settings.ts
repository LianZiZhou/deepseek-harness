/** Context editor preferences stored in the Host user-settings document. */

import z from '@deepseek-ai/schemastery'

/** Settings namespace owned by the context editor: its cordis row id. */
export const CONTEXT_EDITOR_SETTINGS_NAMESPACE = 'ui-context-editor'

/** What deleting a tool call or a message with tool calls does with the answering tool results. */
export const TOOL_RESULT_DELETIONS = ['ask', 'always'] as const

/** `ask` offers deleting the results too or keeping them; `always` deletes them with the call. */
export type ToolResultDeletion = typeof TOOL_RESULT_DELETIONS[number]

/** Context editor preferences. */
export interface ContextEditorSettings {
  /** The Session header menu offers editing the conversation in the Chat view. */
  readonly chatEditing: boolean
  /** What deleting a tool call does with its result. */
  readonly toolResults: ToolResultDeletion
}

/** Preferences used before the Host serves the namespace or when a field is unset. */
export const DEFAULT_CONTEXT_EDITOR_SETTINGS: ContextEditorSettings = { chatEditing: true, toolResults: 'ask' }

/** Field schemas of the context editor preferences. */
export const ContextEditorSettingsFields = {
  chatEditing: z.boolean().default(DEFAULT_CONTEXT_EDITOR_SETTINGS.chatEditing)
    .description('Offer "Edit conversation" in the Session header menu of the Chat view.'),
  toolResults: z.union([...TOOL_RESULT_DELETIONS]).default(DEFAULT_CONTEXT_EDITOR_SETTINGS.toolResults)
    .description('Deleting a tool call asks whether to delete its result too (ask), or always deletes it (always).'),
}
