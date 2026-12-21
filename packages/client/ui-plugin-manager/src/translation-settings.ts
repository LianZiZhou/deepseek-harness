/** 插件概述翻译偏好由主机配置和浏览器表单共用。 */

/** 内联请求的默认 UTF-8 字节数上限，含说明和提示。 */
export const DEFAULT_OVERVIEW_INLINE_BYTES = 8 * 1024

/** 模型标识为空时没有保存偏好；空语言跟随界面，空强度沿用模型默认值。 */
export interface TranslationSettings {
  /** 翻译所用的模型提供方标识。 */
  provider: string
  /** 模型标识。空字符串表示没有已保存的偏好。 */
  model: string
  /** 推理强度，留空使用模型默认值。 */
  effort: string
  /** 目标语言，留空跟随界面语言。 */
  language: string
  /** 每次请求附加的翻译要求。 */
  instructions: string
}
