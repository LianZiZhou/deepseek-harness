/** 共享偏好的一次写入使用发起编辑时的版本，不以旧规则覆盖另一页面的修改。 */
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'

/**
 * 原子更新限流恢复总开关或同一批规则。
 * @param form - command-continue 的设置。
 * @param previous - 本次操作所见的已接受快照。
 * @param next - 编辑后的偏好。
 * @returns 是否获 Host 确认；冲突时由表单重新读取。
 */
export async function saveRateLimitSettings(
  form: ConfigForm<RateLimitSettings>, previous: ConfigFormSnapshot<RateLimitSettings>, next: RateLimitSettings,
): Promise<boolean> {
  const { revision, status, writable, value } = previous
  if (status !== 'ready' || !writable || revision === undefined || value === undefined) return false
  if (value.autoResumeEnabled !== next.autoResumeEnabled) {
    return form.mutate([{ op: 'set', path: ['autoResumeEnabled'], value: next.autoResumeEnabled }], revision)
  }
  return form.mutate([
    { op: 'set', path: ['autoResume'], value: next.autoResume.map(entry => ({ ...entry })) },
    { op: 'set', path: ['rateLimitExceptions'], value: next.rateLimitExceptions.map(entry => ({ ...entry })) },
  ], revision)
}
