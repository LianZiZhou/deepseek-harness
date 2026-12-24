/** Words for an estimated effect. */

import type { CompactionSettingsTranslate } from '../locales.ts'
import { estimateRun, type RunEstimate, type RunPlan } from '@deepseek-ai/dsh-compaction-insights/estimate'

/**
 * Compare the price of two runs.
 * @param t - copy.
 * @param cost - price of the run to describe.
 * @param usual - price it is compared with.
 * @returns how much less or more it costs, in steps of 5%, because the estimate is no finer than that.
 */
export function costEffect(t: CompactionSettingsTranslate, cost: number, usual: number): string {
  const percent = Math.round((cost / usual - 1) * 20) * 5
  if (percent === 0) return t('effect.same')
  return percent < 0 ? t('effect.less', { percent: -percent }) : t('effect.more', { percent })
}

/**
 * Describe what one plan changes against another.
 * @param t - copy.
 * @param plan - the plan to describe.
 * @param usual - run of the plan it is compared with.
 * @returns its price and the number of summaries.
 */
export function planEffect(t: CompactionSettingsTranslate, plan: RunPlan, usual: RunEstimate): string {
  const run = estimateRun(plan)
  return t('effect.line', { cost: costEffect(t, run.cost, usual.cost), summaries: run.summaries.length })
}
