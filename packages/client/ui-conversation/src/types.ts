/** Conversation plugin configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { BusyEnterBehavior } from './submission-settings.ts'

/** Live preferences; the browser receives every field through its synced Config. */
export interface ConversationConfig {
  /** Delivery mode for Send and collapsed-composer Enter while a turn is running. */
  busyEnter: Volatile<BusyEnterBehavior>
  /** 选择另一个 Workspace 时，草稿是否留在原来的 Workspace。 */
  separateWorkspaceDrafts: Volatile<boolean>
  /** 清空或删除整份草稿前是否先确认。 */
  confirmDraftRemoval: Volatile<boolean>
  /** Maximum generic-file uploads allowed to run concurrently in browser Workers. */
  maxConcurrentFileUploads: Volatile<number>
}
