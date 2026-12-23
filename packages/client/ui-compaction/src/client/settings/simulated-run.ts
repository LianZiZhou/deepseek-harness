/** The compaction that the display gallery previews: every value follows from the elapsed time. */

import type { CompactionId } from '@deepseek-ai/dsh-compaction/types'
import type { CompactionRunStatus, CompactionStage } from '@deepseek-ai/dsh-compaction-control/types'
import type { CompactionProgressViewProps } from '../contract/progress.ts'

/** Localized text of the simulated response. */
export interface SampleText {
  readonly thinking: string
  readonly summary: string
}

/** What a simulated moment gives the progress view. */
export type SimulatedMoment = Pick<CompactionProgressViewProps, 'run' | 'text' | 'thinking' | 'elapsedMs' | 'samples'>

/** Start of each stage in the order it is reached. */
const STAGE_STARTS = [
  ['preparing', 0], ['waiting', 500], ['thinking', 1_700], ['writing', 3_900], ['committing', 11_500], ['done', 12_000],
] as const satisfies readonly (readonly [CompactionStage, number])[]

const THINKING_MS = 1_700
const WRITING_MS = 3_900
const COMMITTING_MS = 11_500
const DONE_MS = 12_000

/** Length of one simulated run, with the finished state held at its end. */
export const SIMULATED_RUN_MS = 15_000

/** The moment shown while previews stand still: the summary is about half written. */
export const STILL_MOMENT_MS = 8_200

/** Distance between two samples of the output. */
const SAMPLE_MS = 250

const THINKING_TOKENS = 310
const SUMMARY_TOKENS = 1_240
const CONTEXT_TOKENS = 273_400
const SHADOWED_TOKENS = 248_900
const INPUT_TOKENS = 251_700
const CACHED_TOKENS = 238_600

/** Share of a stage that has passed, from 0 to 1. */
function share(at: number, from: number, to: number): number {
  return Math.min(1, Math.max(0, (at - from) / (to - from)))
}

/** Output of one stage over its share; the slow wave keeps the speed from being a constant. */
function produced(tokens: number, passed: number): number {
  return Math.round(tokens * (passed + Math.sin(passed * Math.PI * 6) / 45))
}

/** Output tokens received by a time of the run. */
function outputAt(at: number): { readonly thinking: number; readonly summary: number } {
  return {
    thinking: produced(THINKING_TOKENS, share(at, THINKING_MS, WRITING_MS)),
    summary: produced(SUMMARY_TOKENS, share(at, WRITING_MS, COMMITTING_MS)),
  }
}

/** The part of a text that a share of its tokens spells, cut between characters. */
function textUpTo(text: string, tokens: number, total: number): string {
  const characters = Array.from(text)
  return characters.slice(0, Math.round(characters.length * Math.min(1, tokens / total))).join('')
}

/**
 * Compute the simulated run at one time.
 * @param elapsedMs - time since the run started; a time past the end shows the finished run.
 * @param sample - localized text of the response.
 * @param route - provider and model named by the preview.
 * @returns the status, text, and output record of that time.
 */
export function simulatedRun(
  elapsedMs: number,
  sample: SampleText,
  route: { readonly provider: string; readonly model: string },
): SimulatedMoment {
  const at = Math.min(Math.max(0, elapsedMs), DONE_MS)
  const reached = STAGE_STARTS.filter(([, start]) => start <= at)
  const stage = reached.reduce<CompactionStage>((_earlier, [entered]) => entered, 'preparing')
  const output = outputAt(at)
  const outputTokens = output.thinking + output.summary
  const requested = stage !== 'preparing'
  const run: CompactionRunStatus = {
    // The id never leaves this preview; it names no stored compaction.
    compactionId: 'simulated' as CompactionId,
    trigger: 'pressure',
    stage,
    startedAt: 0,
    elapsedMs: at,
    stageStartedMs: Object.fromEntries(reached),
    contextTokens: CONTEXT_TOKENS,
    ...stage === 'done' ? { contextTokensAfter: CONTEXT_TOKENS - SHADOWED_TOKENS + SUMMARY_TOKENS } : {},
    shadowedTokens: SHADOWED_TOKENS,
    shadowedItems: 214,
    contextWindow: 400_000,
    thresholdTokens: 272_000,
    ...requested
      ? { request: { ...route, reason: 'initial', attempt: 1, inputTokens: INPUT_TOKENS, maxOutputTokens: 16_384, precomputed: false } }
      : {},
    usage: {
      inputTokens: requested ? INPUT_TOKENS : 0,
      ...at >= THINKING_MS ? { cachedInputTokens: CACHED_TOKENS } : {},
      outputTokens,
      ...at >= COMMITTING_MS ? { reasoningTokens: output.thinking } : {},
      exact: at >= COMMITTING_MS,
    },
  }
  const sampled = Math.max(0, Math.floor((Math.min(at, COMMITTING_MS) - THINKING_MS) / SAMPLE_MS) + 1)
  const samples = Array.from({ length: sampled }, (_, index) => {
    const atMs = THINKING_MS + index * SAMPLE_MS
    const then = outputAt(atMs)
    return { atMs, outputTokens: then.thinking + then.summary }
  })
  return {
    run,
    text: textUpTo(sample.summary, output.summary, SUMMARY_TOKENS),
    thinking: textUpTo(sample.thinking, output.thinking, THINKING_TOKENS),
    elapsedMs: at,
    samples,
  }
}
