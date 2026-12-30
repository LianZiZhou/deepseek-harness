/**
 * Context editor, Host half: the `ui-context-editor` preferences the browser
 * half reads through its configuration form. The Context view and Chat
 * editing live in the browser half, discovered from the package.json
 * dsh.client declaration.
 */
import type {} from '@deepseek-ai/dsh-settings'

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ContextEditorSettingsFields, type ToolResultDeletion } from './settings.ts'

export type { ContextEditorSettings, ToolResultDeletion } from './settings.ts'

/** Live preferences projected to the browser. */
export interface Config {
  /** The Session header menu offers editing the conversation in the Chat view. */
  chatEditing: Volatile<boolean>
  /** What deleting a tool call does with its result. */
  toolResults: Volatile<ToolResultDeletion>
}

/** Live preferences projected to the browser. */
export const Config = z.object({
  chatEditing: ContextEditorSettingsFields.chatEditing.volatile(),
  toolResults: ContextEditorSettingsFields.toolResults.volatile(),
})

/**
 * Host preferences are consumed through the configuration form projection.
 * @param ctx - Plugin context used for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
