/** 两项草稿设置：本页立即生效的值，以及把它们写回 Host 设置。 */
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  CONFIRM_DRAFT_REMOVAL_FIELD, DEFAULT_CONFIRM_DRAFT_REMOVAL, DEFAULT_SEPARATE_WORKSPACE_DRAFTS,
  SEPARATE_WORKSPACE_DRAFTS_FIELD, type ConversationSettings,
} from '../../submission-settings.ts'
import type { ConversationConfig } from '../../types.ts'

/** 可由用户切换的草稿设置字段。 */
export type DraftPreferenceField = typeof SEPARATE_WORKSPACE_DRAFTS_FIELD | typeof CONFIRM_DRAFT_REMOVAL_FIELD

/** 读取两项草稿设置并写回 Host；Host 没有发送某个字段时使用它的默认值。 */
export class DraftPreferences {
  /** 草稿是否按 Workspace 分开。 */
  readonly separate: SnapshotStore<boolean>
  /** 清空或删除整份草稿前是否先确认。 */
  readonly confirm: SnapshotStore<boolean>
  /** 最近一次写入是否失败；失败后两项设置恢复为 Host 接受的值。 */
  readonly failed: SnapshotStore<boolean> = createSnapshotStore(false)

  /**
   * @param config - Host 同步的实时配置。
   * @param form - 写回设置的表单。
   */
  constructor(
    private readonly config: Pick<SyncedConfig<ConversationConfig>, DraftPreferenceField>,
    private readonly form: Pick<ConfigForm<ConversationSettings>, 'set'>,
  ) {
    this.separate = createSnapshotStore(this.accepted(SEPARATE_WORKSPACE_DRAFTS_FIELD))
    this.confirm = createSnapshotStore(this.accepted(CONFIRM_DRAFT_REMOVAL_FIELD))
  }

  /**
   * 跟随 Host 设置的变化。
   * @returns 停止跟随的函数。
   */
  start(): () => void {
    const adopt = (): void => { this.adopt() }
    const stops = [
      this.config[SEPARATE_WORKSPACE_DRAFTS_FIELD].subscribe(adopt), this.config[CONFIRM_DRAFT_REMOVAL_FIELD].subscribe(adopt),
    ]
    return () => { for (const stop of stops) stop() }
  }

  /**
   * 切换一项设置：先在本页生效，再写回 Host。
   * @param field - 要切换的字段。
   * @param value - 新值。
   */
  set(field: DraftPreferenceField, value: boolean): void {
    this.failed.set(false)
    ;(field === SEPARATE_WORKSPACE_DRAFTS_FIELD ? this.separate : this.confirm).set(value)
    const settle = (saved: boolean): void => {
      if (saved) return
      this.failed.set(true)
      this.adopt()
    }
    // 传输失败会拒绝；对用户来说和 Host 拒绝写入一样，都是没有保存。
    this.form.set(field, value).then(settle, () => { settle(false) })
  }

  private adopt(): void {
    this.separate.set(this.accepted(SEPARATE_WORKSPACE_DRAFTS_FIELD))
    this.confirm.set(this.accepted(CONFIRM_DRAFT_REMOVAL_FIELD))
  }

  private accepted(field: DraftPreferenceField): boolean {
    return this.config[field].get()
      ?? (field === SEPARATE_WORKSPACE_DRAFTS_FIELD ? DEFAULT_SEPARATE_WORKSPACE_DRAFTS : DEFAULT_CONFIRM_DRAFT_REMOVAL)
  }
}
