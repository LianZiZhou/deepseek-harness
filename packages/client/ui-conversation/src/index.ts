/** Browser conversation preferences. */
import type {} from '@deepseek-ai/dsh-settings'

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ConversationConfig } from './types.ts'
import {
  BUSY_ENTER_FIELD, CONFIRM_DRAFT_REMOVAL_FIELD, ConversationSettingsFields, SEPARATE_WORKSPACE_DRAFTS_FIELD,
} from './submission-settings.ts'

export {
  BUSY_ENTER_BEHAVIORS, BUSY_ENTER_FIELD, CONFIRM_DRAFT_REMOVAL_FIELD, CONVERSATION_SETTINGS_NAMESPACE,
  DEFAULT_BUSY_ENTER_BEHAVIOR, DEFAULT_CONFIRM_DRAFT_REMOVAL, DEFAULT_SEPARATE_WORKSPACE_DRAFTS,
  SEPARATE_WORKSPACE_DRAFTS_FIELD, type BusyEnterBehavior, type ConversationSettings,
} from './submission-settings.ts'

/** Live preferences; the browser receives every field through its synced Config. */
export type Config = ConversationConfig

/** Live preferences projected to the browser. */
export const Config = z.object({
  [BUSY_ENTER_FIELD]: ConversationSettingsFields[BUSY_ENTER_FIELD].volatile(),
  [SEPARATE_WORKSPACE_DRAFTS_FIELD]: ConversationSettingsFields[SEPARATE_WORKSPACE_DRAFTS_FIELD].volatile(),
  [CONFIRM_DRAFT_REMOVAL_FIELD]: ConversationSettingsFields[CONFIRM_DRAFT_REMOVAL_FIELD].volatile(),
  maxConcurrentFileUploads: z.natural().min(1).default(2).volatile(),
})

/** Register browser conversation preferences.
 * @param ctx Plugin context used for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
