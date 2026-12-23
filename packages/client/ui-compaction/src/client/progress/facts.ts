/** Values the progress displays derive from a run, its text, and the elapsed time. */

import type { CompactionRunStatus, CompactionStage } from '@deepseek-ai/dsh-compaction-control/types'
import type { ProgressTranslate } from './locales.ts'

/** One point of the output-over-time record. */
export interface ProgressSample {
  /** Time since the start of the run. */
  readonly atMs: number
  readonly outputTokens: number
}

/**
 * Compact token count: 517, 12.2K, 517K, 1.2M.
 * @param value - non-negative token count.
 * @param t - progress translate function.
 * @returns the localized count.
 */
export function formatTokens(value: number, t: ProgressTranslate): string {
  const count = Math.round(value)
  const scaled = (candidate: number): string => candidate >= 100
    ? String(Math.round(candidate))
    : String(Math.round(candidate * 10) / 10)
  if (count < 1_000) return String(count)
  if (count < 999_500) return t('number.thousand', { value: scaled(count / 1_000) })
  return t('number.million', { value: scaled(count / 1_000_000) })
}

/**
 * Compact token count with `~` while it is an estimate; zero needs no mark, because nothing arrived yet.
 * @param value - non-negative token count.
 * @param exact - whether a provider reported the count.
 * @param t - progress translate function.
 * @returns the localized count.
 */
export function formatEstimate(value: number, exact: boolean, t: ProgressTranslate): string {
  const count = formatTokens(value, t)
  return exact || value === 0 ? count : `~${count}`
}

/**
 * Whole-second duration, with minutes from one minute on.
 * @param ms - duration in milliseconds.
 * @param t - progress translate function.
 * @returns the localized duration.
 */
export function formatElapsed(ms: number, t: ProgressTranslate): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  return seconds < 60
    ? t('time.seconds', { seconds })
    : t('time.minutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}

/**
 * Duration of one step: tenths of a second below ten seconds, whole seconds from there on.
 * @param ms - duration in milliseconds.
 * @param t - progress translate function.
 * @returns the localized duration.
 */
export function formatStepDuration(ms: number, t: ProgressTranslate): string {
  return ms < 10_000 ? t('time.seconds', { seconds: (Math.max(0, ms) / 1_000).toFixed(1) }) : formatElapsed(ms, t)
}

/**
 * Tell whether a run can still change.
 * @param run - run status.
 * @returns whether the compaction has neither finished nor failed.
 */
export function isActive(run: CompactionRunStatus): boolean {
  return run.stage !== 'done' && run.stage !== 'failed'
}

/** Output tokens split into the summary and the reasoning before it. */
export interface OutputSplit {
  readonly summary: number
  readonly reasoning: number
}

/**
 * Split the output tokens. Until the provider reports the reasoning share, the received text lengths divide them.
 * @param run - run status.
 * @param text - summary text received so far.
 * @param thinking - reasoning text received so far.
 * @returns the tokens of each part.
 */
export function splitOutput(run: CompactionRunStatus, text: string, thinking: string): OutputSplit {
  const { outputTokens, reasoningTokens } = run.usage
  const length = text.length + thinking.length
  const estimate = length === 0 ? 0 : outputTokens * thinking.length / length
  const reasoning = Math.min(outputTokens, reasoningTokens ?? estimate)
  return { summary: outputTokens - reasoning, reasoning }
}

/** Sizes of the context window display, in tokens. */
export interface WindowSizes {
  readonly before: number
  /** Request size after the compaction; an estimate from the summary written so far until the run reports it. */
  readonly after: number
  /** Messages the checkpoint leaves in place, with the system prompt and tools. */
  readonly kept: number
  readonly summary: number
  readonly replaced: number
  /** Size of the complete bar. */
  readonly scale: number
}

/**
 * Compute the context sizes around the compaction.
 * @param run - run status.
 * @param summaryTokens - tokens of the summary written so far.
 * @returns the sizes of the window display.
 */
export function windowSizes(run: CompactionRunStatus, summaryTokens: number): WindowSizes {
  const before = run.contextTokens
  const replaced = Math.min(before, run.shadowedTokens)
  const kept = before - replaced
  const after = run.contextTokensAfter ?? kept + summaryTokens
  return {
    before, after, kept, replaced,
    summary: Math.max(0, after - kept),
    scale: Math.max(1, before, after, run.contextWindow ?? 0),
  }
}

/** Largest share a running summary folds; the rest folds when the checkpoint replaces the messages. */
const MAX_RUNNING_FOLD = 0.94

/**
 * Share of the replaced messages drawn as folded. No provider announces a summary's final size, so the share
 * approaches its limit as the summary grows; it only drives the drawing and is never shown as a number.
 * @param run - run status.
 * @param summaryTokens - tokens of the summary written so far.
 * @returns a share from 0 to 1.
 */
export function foldShare(run: CompactionRunStatus, summaryTokens: number): number {
  switch (run.stage) {
    case 'committing':
    case 'done':
      return 1
    case 'writing': {
      const typical = Math.min(2_500, Math.max(400, run.shadowedTokens * 0.03))
      return Math.min(MAX_RUNNING_FOLD, 1 - Math.exp(-summaryTokens / typical))
    }
    default:
      return 0
  }
}

/** Stages listed by the steps display, in order. */
const STEP_STAGES = ['preparing', 'waiting', 'thinking', 'writing', 'committing'] as const satisfies readonly CompactionStage[]

/** Stage shown as a step. */
export type StepStage = typeof STEP_STAGES[number]

/** One row of the steps display. */
export interface RunStep {
  readonly stage: StepStage
  readonly state: 'done' | 'active' | 'failed' | 'pending' | 'skipped'
  /** Absent for a step that has not run, and for one whose first entry an additional request replaced. */
  readonly durationMs?: number
}

/**
 * Derive the steps of a run. A stage time of an earlier request is ignored once a later request entered the stage
 * before it again.
 * @param run - run status.
 * @param elapsedMs - time since the start of the run.
 * @returns every step in order.
 */
export function runSteps(run: CompactionRunStatus, elapsedMs: number): RunStep[] {
  const starts: (number | undefined)[] = []
  let floor = 0
  for (const stage of STEP_STAGES) {
    const start = run.stageStartedMs[stage]
    const current = start !== undefined && start >= floor
    starts.push(current ? start : undefined)
    if (current) floor = start
  }
  const reached = starts.findLastIndex(start => start !== undefined)
  const active = isActive(run) ? STEP_STAGES.findIndex(stage => stage === run.stage) : reached
  const endMs = isActive(run) ? elapsedMs : run.stageStartedMs[run.stage] ?? elapsedMs
  return STEP_STAGES.map((stage, index): RunStep => {
    if (index > active) return { stage, state: run.stage === 'done' ? 'skipped' : 'pending' }
    const start = starts[index]
    if (start === undefined) return { stage, state: index === active ? 'active' : 'skipped' }
    const next = starts.find((other, position) => position > index && position <= active && other !== undefined)
    const durationMs = Math.max(0, (next ?? endMs) - start)
    const measured = stage === 'preparing' && (run.request?.attempt ?? 1) > 1 ? {} : { durationMs }
    if (index < active || run.stage === 'done') return { stage, state: 'done', ...measured }
    return { stage, state: run.stage === 'failed' ? 'failed' : 'active', ...measured }
  })
}

/** Recent output that the current speed averages. */
const SPEED_WINDOW_MS = 3_000

/** Shortest measured output that yields a speed. */
const MIN_SPEED_MS = 400

function speedBetween(from: ProgressSample | undefined, to: ProgressSample | undefined): number | undefined {
  if (from === undefined || to === undefined || to.atMs - from.atMs < MIN_SPEED_MS) return undefined
  return Math.max(0, to.outputTokens - from.outputTokens) * 1_000 / (to.atMs - from.atMs)
}

/**
 * Average the output speed over the latest samples.
 * @param samples - output over time, oldest first.
 * @returns tokens per second, or `undefined` before enough output arrived.
 */
export function outputSpeed(samples: readonly ProgressSample[]): number | undefined {
  const last = samples.at(-1)
  const from = samples.findLast(sample => last !== undefined && last.atMs - sample.atMs >= SPEED_WINDOW_MS)
  return speedBetween(from ?? samples[0], last)
}

/**
 * Average the output speed over every sample.
 * @param samples - output over time, oldest first.
 * @returns tokens per second, or `undefined` before enough output arrived.
 */
export function averageSpeed(samples: readonly ProgressSample[]): number | undefined {
  return speedBetween(samples[0], samples.at(-1))
}

/** Most points of the speed line. */
const SPEED_POINTS = 40

/**
 * Speeds between consecutive samples, each averaged with its neighbors.
 * @param samples - output over time, oldest first.
 * @returns the latest speeds, oldest first.
 */
export function speedLine(samples: readonly ProgressSample[]): number[] {
  const speeds: number[] = []
  const recent = samples.slice(-SPEED_POINTS - 1)
  for (let index = 1; index < recent.length; index += 1) {
    const from = recent[index - 1]
    const to = recent[index]
    /* v8 ignore next -- both indexes are inside the slice. */
    if (from === undefined || to === undefined) continue
    speeds.push(Math.max(0, to.outputTokens - from.outputTokens) * 1_000 / Math.max(1, to.atMs - from.atMs))
  }
  return speeds.map((_speed, index) => {
    const near = speeds.slice(Math.max(0, index - 1), index + 2)
    return near.reduce((sum, value) => sum + value, 0) / near.length
  })
}

/**
 * Whole percentage of a part.
 * @param part - part size.
 * @param whole - complete size; zero yields zero.
 * @returns an integer from 0 to 100.
 */
export function percentOf(part: number, whole: number): number {
  return whole <= 0 ? 0 : Math.round(Math.min(1, Math.max(0, part / whole)) * 100)
}
