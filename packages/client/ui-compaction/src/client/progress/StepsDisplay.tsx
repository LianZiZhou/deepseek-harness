/** The compaction as a list of steps with their durations. */

import type { ReactNode } from 'react'
import { IconCheckOutlineRegular, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatEstimate, formatStepDuration, runSteps, type RunStep } from './facts.ts'
import type { DisplayProps } from './parts.tsx'
import css from './progress.module.css'

function StepMark({ state }: { state: RunStep['state'] }): ReactNode {
  if (state === 'done') return <IconCheckOutlineRegular size={12} aria-hidden="true" />
  if (state === 'failed') return <IconCloseOutlineRegular size={12} aria-hidden="true" />
  return <span className={css.stepDot} aria-hidden="true" />
}

/** What a step handled: the request's input, the reasoning, the summary, or the replaced messages. */
function stepDetail({ stage, state }: RunStep, { run, split, t }: DisplayProps): string {
  if (state === 'pending' || state === 'skipped') return ''
  const { usage, request } = run
  switch (stage) {
    case 'preparing':
      return ''
    case 'waiting': {
      if (request === undefined) return ''
      const input = `↑ ${formatEstimate(usage.inputTokens, usage.exact, t)}`
      return request.attempt > 1 ? `${t('step.attempt', { attempt: request.attempt })} · ${input}` : input
    }
    case 'thinking':
      return `↓ ${formatEstimate(split.reasoning, usage.reasoningTokens !== undefined, t)}`
    case 'writing':
      return `↓ ${formatEstimate(split.summary, usage.exact, t)}`
    case 'committing':
      return t('fold.items', { items: run.shadowedItems })
  }
}

/**
 * Render the steps of the compaction.
 * @param props - run facts and elapsed time.
 * @returns the step list.
 */
export function StepsDisplay(props: DisplayProps): ReactNode {
  const { run, elapsedMs, t } = props
  return (
    <ol className={css.steps}>
      {runSteps(run, elapsedMs).map(step => (
        <li key={step.stage} className={css.step} data-step={step.stage} data-state={step.state}
          aria-current={step.state === 'active' ? 'step' : undefined}
        >
          <span className={css.stepMark}><StepMark state={step.state} /></span>
          <span className={css.stepName}>{t(`step.${step.stage}`)}</span>
          <span className={css.stepDetail}>{stepDetail(step, props)}</span>
          <span className={css.stepTime}>{step.durationMs === undefined ? '' : formatStepDuration(step.durationMs, t)}</span>
        </li>
      ))}
    </ol>
  )
}
