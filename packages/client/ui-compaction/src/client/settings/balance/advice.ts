/** 每一种参考依据的类别和说明。 */

import type { InputPrices } from '@deepseek-ai/dsh-compaction-insights/estimate'
import type { SizeAdvice } from '@deepseek-ai/dsh-compaction-insights/model-advice'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { CompactionSettingsTranslate } from '../locales.ts'
import { sizeLabel, tokenLabel } from '../sizes.ts'

/** 页面怎样说明一条依据。 */
export interface AdviceText {
  /** 依据的类别，例如“计价”或“论文”。 */
  readonly kind: string
  readonly text: string
  /** 这个大小能否直接用作压缩阈值；厂商示例里的窗口大小不能。 */
  readonly usable: boolean
}

/**
 * 说明一个计价阶梯。
 * @param t - 文案。
 * @param step - 阶梯的边界和倍数。
 * @returns 一句话；阶梯含边界时写“达到”，否则写“超过”。
 */
export function priceStepText(t: CompactionSettingsTranslate, step: NonNullable<InputPrices['tier']>): string {
  return t(step.inclusive === true ? 'advice.price.from' : 'advice.price', { above: tokenLabel(step.above), factor: step.factor })
}

/**
 * 说明一条依据。厂商工具的默认值、厂商示例和 DSH 的推算各用各的说法，不合称为厂商建议。
 * @param t - 文案。
 * @param advice - 依据。
 * @returns 类别、说明，以及能否直接应用。
 */
export function adviceText(t: CompactionSettingsTranslate, advice: SizeAdvice): AdviceText {
  switch (advice.reason) {
    case 'price': return { kind: t('advice.kind.price'), text: priceStepText(t, advice.figures), usable: true }
    case 'accuracy': {
      const { short, long } = advice.figures
      return { kind: t('advice.kind.accuracy'), text: t('advice.accuracy', { short, long }), usable: true }
    }
    case 'estimate':
      return { kind: t('advice.kind.estimate'), text: t('advice.estimate', { percent: Math.round(advice.figures.percent) }), usable: true }
    case 'vendor': {
      const { tool } = advice.figures
      switch (tool) {
        case 'api': return { kind: t('advice.kind.api'), text: t('advice.api'), usable: true }
        case 'window':
          return { kind: t('advice.kind.window'), text: t('advice.window', { size: sizeLabel(advice.size) }), usable: false }
        case 'claude':
        case 'codex':
        case 'gemini':
        case 'kimi':
        case 'qwen':
          return { kind: t('advice.kind.tool'), text: t('advice.tool', { tool: t(`advice.tool.${tool}`) }), usable: true }
        default: return assertNever(tool)
      }
    }
    default: return assertNever(advice)
  }
}
