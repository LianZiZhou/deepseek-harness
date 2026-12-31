/** Composer preferences stored in the Host user-settings document. */

import z from '@deepseek-ai/schemastery'

/** Settings namespace owned by the conversation plugin. */
export const CONVERSATION_SETTINGS_NAMESPACE = 'ui-conversation'

/** Field carrying the delivery mode for plain Enter while an agent is busy. */
export const BUSY_ENTER_FIELD = 'busyEnter'

/** Busy-Enter behaviors accepted at settings and input boundaries. */
export const BUSY_ENTER_BEHAVIORS = ['queue', 'steer'] as const

/** Configurable meaning of plain Enter while the addressed agent is busy. */
export type BusyEnterBehavior = typeof BUSY_ENTER_BEHAVIORS[number]

/** Default preserves Enter-as-Queue for running conversations. */
export const DEFAULT_BUSY_ENTER_BEHAVIOR: BusyEnterBehavior = 'queue'

/** 是否让每个 Workspace 各留一份草稿的字段。 */
export const SEPARATE_WORKSPACE_DRAFTS_FIELD = 'separateWorkspaceDrafts'

/** 默认让草稿跟随到所选 Workspace。 */
export const DEFAULT_SEPARATE_WORKSPACE_DRAFTS = false

/** 清空或删除草稿前是否先确认的字段。 */
export const CONFIRM_DRAFT_REMOVAL_FIELD = 'confirmDraftRemoval'

/** 默认先确认，因为清掉的草稿无法找回。 */
export const DEFAULT_CONFIRM_DRAFT_REMOVAL = true

/** Durable conversation section shared by the Host schema and the browser scope. */
export interface ConversationSettings {
  /** Delivery mode for plain Enter while the addressed agent is busy. */
  busyEnter: BusyEnterBehavior
  /** 选择另一个 Workspace 时，草稿是否留在原来的 Workspace。 */
  separateWorkspaceDrafts: boolean
  /** 清空或删除整份草稿前是否先确认。 */
  confirmDraftRemoval: boolean
}

/** Durable conversation schema; also the wire envelope the browser scope validates against. */
export const ConversationSettingsFields = {
  [BUSY_ENTER_FIELD]: z.union([...BUSY_ENTER_BEHAVIORS]).default(DEFAULT_BUSY_ENTER_BEHAVIOR),
  [SEPARATE_WORKSPACE_DRAFTS_FIELD]: z.boolean().default(DEFAULT_SEPARATE_WORKSPACE_DRAFTS),
  [CONFIRM_DRAFT_REMOVAL_FIELD]: z.boolean().default(DEFAULT_CONFIRM_DRAFT_REMOVAL),
}

/** Schema for shared configuration values. */
export const ConversationSettingsSchema = z.object(ConversationSettingsFields)
