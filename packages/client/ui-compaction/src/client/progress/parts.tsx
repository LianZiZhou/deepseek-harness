/** Pieces shared by the progress displays. */

import type { ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { formatElapsed, formatEstimate, type OutputSplit } from './facts.ts'
import type { ProgressTranslate } from './locales.ts'
import css from './progress.module.css'

/** Inputs of one display body. */
export interface DisplayProps {
  readonly run: CompactionRunStatus
  readonly text: string
  readonly thinking: string
  readonly elapsedMs: number
  /** Output tokens of the summary and of the reasoning. */
  readonly split: OutputSplit
  readonly t: ProgressTranslate
}

/** Token count behind its direction arrow, named for screen readers. */
function TokenCount({ direction, tokens, exact, t }: {
  direction: 'input' | 'output'
  tokens: number
  exact: boolean
  t: ProgressTranslate
}): ReactNode {
  return (
    <span className={css.count} data-token-count={direction}>
      <span aria-hidden="true">{direction === 'input' ? '↑' : '↓'}</span>
      <span className={css.visuallyHidden}>{t(direction === 'input' ? 'usage.input' : 'usage.output')}</span>
      {formatEstimate(tokens, exact, t)}
    </span>
  )
}

/**
 * Render the model that writes the summary; its tooltip names the provider and the whole model id.
 * @param props - run status.
 * @returns the model name, or nothing before the first request.
 */
export function RunModel({ run }: { run: CompactionRunStatus }): ReactNode {
  if (run.request === undefined) return null
  const { provider, model } = run.request
  return (
    <Tooltip label={`${provider} / ${model}`} side="top" delayMs={300} portal openOnClick>
      <span className={css.model} data-compaction-model="">{model}</span>
    </Tooltip>
  )
}

/**
 * Render the tokens of the current request and the elapsed time.
 * @param props - run status, elapsed time, and whether the display already shows the tokens.
 * @returns the counts, without tokens before the first request.
 */
export function RunCounts({ run, elapsedMs, tokens = true, t }: Pick<DisplayProps, 'run' | 'elapsedMs' | 't'> & {
  tokens?: boolean
}): ReactNode {
  const { usage, request } = run
  return (
    <>
      {tokens && request !== undefined && <TokenCount direction="input" tokens={usage.inputTokens} exact={usage.exact} t={t} />}
      {tokens && request !== undefined && <TokenCount direction="output" tokens={usage.outputTokens} exact={usage.exact} t={t} />}
      <span className={css.elapsed} data-compaction-elapsed="">{formatElapsed(elapsedMs, t)}</span>
    </>
  )
}
