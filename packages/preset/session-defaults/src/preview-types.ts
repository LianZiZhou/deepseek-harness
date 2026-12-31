/**
 * 没有生效的默认值，以及预览一个假设的新会话的请求和结果。只有类型。
 * @module @deepseek-ai/dsh-session-defaults/preview-types
 */
import type { ScenarioKitReferent } from '@deepseek-ai/dsh-scenario-kits/types'
import type { DefaultsField, DefaultsSource } from './types.ts'

/** 各层给出的一个值没有写入会话的原因。 */
export type SkippedReason =
  /** 没有保存这个套件或提示词预设。 */
  | 'not-stored'
  /** 套件引用的名称不存在，见 {@link SkippedDefault.missing}。 */
  | 'missing-referent'
  /** 当前环境不能使用这个值。 */
  | 'unavailable'
  /** 供应商还没有回答；会话先保持原来的模型和推理强度，得到回答后再应用。 */
  | 'unanswered'

/** 各层给出、但没有写入会话的一个值。 */
export interface SkippedDefault {
  readonly field: Exclude<DefaultsField, 'startText'>
  /** 值的 id；模型写成 `供应商/模型`。 */
  readonly value: string
  /** 给出它的层。 */
  readonly sources: readonly DefaultsSource[]
  readonly reason: SkippedReason
  /** 套件引用、但不存在的名称。 */
  readonly missing?: readonly ScenarioKitReferent[]
  /** 写入日志的英文说明，包括供应商或其他服务给出的原因。 */
  readonly message: string
}
