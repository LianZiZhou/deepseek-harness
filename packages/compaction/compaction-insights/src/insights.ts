/** From token counts of Sessions to a score and to the sizes worth comparing for one model. */

import { scheduler } from 'node:timers/promises'
import type { CompactionBalance } from '@deepseek-ai/dsh-compaction'
import { DEFAULT_THRESHOLD_CAP_TOKENS, MIN_COMPACT_AT_TOKENS } from '@deepseek-ai/dsh-compaction/compact-at'
import {
  estimateRun, REQUESTS_BETWEEN_COMPACTIONS, TRIMMABLE_SHARE, type InputPrices, type LoadStep, type RunLoad,
} from './estimate.ts'
import { REREAD_REQUESTS, type RequestHistory } from './history.ts'
import { inputPrices } from './model-advice.ts'
import type {
  InsightCompactions, InsightScoreKind, InsightScorePart, InsightSize, InsightSizes, ModelInsight,
} from './types.ts'

/** Window and sizes of one model. */
export interface ModelSizes {
  readonly contextWindow: number
  /** Where the model compacts without a choice of the user; absent when it does so only at a full window. */
  readonly defaultTokens?: number | undefined
  /** Largest size that a compaction can start at. */
  readonly largestTokens: number
  /** Size in use. */
  readonly currentTokens: number
}

/** The recorded Sessions of one model. */
export interface ModelHistory {
  readonly provider: string
  readonly model: string
  readonly histories: readonly RequestHistory[]
}

/**
 * Points of each part, and the values between which they fall from all to none. The shares are of the context window
 * for `start` and `pace`, of all input for `cache`, and of the lowest price for `size`.
 */
const SCORE = {
  cache: { max: 35, best: 0.9, worst: 0 },
  start: { max: 25, best: 0.05, worst: 0.3 },
  pace: { max: 20, best: 0.01, worst: 0.06 },
  size: { max: 20, best: 0, worst: 0.5 },
} as const satisfies Record<InsightScoreKind, { max: number; best: number; worst: number }>

/** 候选按 5K 对齐；窗口越大，比较点之间的倍率越高。 */
const SIZE_STEP = 5_000
const SIZE_STEPS = 40
const COMPARISON_SIZES = [DEFAULT_THRESHOLD_CAP_TOKENS, 400_000, 800_000]
/** Smallest compared size, and its smallest ratio to the first request, which no compaction makes shorter. */
const SMALLEST_SIZE = 20_000
const SMALLEST_START_RATIO = 2.5

/** Difference in price that the estimate can tell apart. */
const PRICE_MARGIN = 0.05

/** Size of a first request when every recorded Session continues an earlier one. */
const USUAL_START_TOKENS = 20_000

/** What a model reads again after a compaction when the user's own Sessions do not show it. */
const USUAL_REREAD_TOKENS = 10_000
/** Requests after compactions from which the user's own figure counts. */
const MEASURED_REREAD_REQUESTS = 3 * REREAD_REQUESTS

/** Add up one number of each entry. */
function sum<T>(entries: readonly T[], read: (entry: T) => number): number {
  return entries.reduce((total, entry) => total + read(entry), 0)
}

/** The middle value; `undefined` without values. */
function median(values: readonly number[]): number | undefined {
  return values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]
}

/** Tokens and requests of a growth record. */
function grownTokens({ growth }: RequestHistory): number {
  return sum(growth.entries, tokens => tokens) + growth.openTokens
}

function part(kind: InsightScoreKind, value: number): InsightScorePart {
  const { max, best, worst } = SCORE[kind]
  const reached = Math.min(1, Math.max(0, (value - worst) / (best - worst)))
  return { kind, points: Math.round(reached * max), max }
}

/** Average the recorded compactions. */
function compactionsOf(histories: readonly RequestHistory[]): InsightCompactions {
  const total = (read: (compactions: RequestHistory['compactions']) => number): number => sum(histories, history => read(history.compactions))
  const sized = total(compactions => compactions.sized)
  const timed = total(compactions => compactions.timed)
  return {
    count: total(compactions => compactions.count),
    ...sized === 0 ? {} : {
      beforeTokens: Math.round(total(compactions => compactions.beforeTokens) / sized),
      afterTokens: Math.round(total(compactions => compactions.afterTokens) / sized),
    },
    ...timed === 0 ? {} : { waitMs: Math.round(total(compactions => compactions.waitMs) / timed) },
  }
}

/** Tokens that the model reads again after one compaction beyond the usual growth. */
function rereadTokens(histories: readonly RequestHistory[], growthTokens: number): number {
  const requests = sum(histories, ({ reread }) => reread.requests)
  if (requests < MEASURED_REREAD_REQUESTS) return USUAL_REREAD_TOKENS
  return Math.max(0, sum(histories, ({ reread }) => reread.tokens) / requests - growthTokens) * REREAD_REQUESTS
}

/** Spread the growth record of one Session over its requests again. */
function loadOf(history: RequestHistory, startTokens: number, reread: number): RunLoad {
  const { growth, inheritedEvents } = history
  const first = history.firstTokens ?? 0
  // A continued Session starts with the messages of an earlier one, which a compaction does remove.
  const fixed = inheritedEvents > 0 ? Math.min(first, startTokens) : first
  const step = (tokens: number): LoadStep => ({
    text: tokens * (1 - TRIMMABLE_SHARE), trimmable: tokens * TRIMMABLE_SHARE, words: 0,
  })
  const spread = (tokens: number, requests: number): LoadStep[] => Array.from({ length: requests }, () => step(tokens / requests))
  return {
    fixed,
    opening: first - fixed,
    steps: [
      ...growth.entries.flatMap(tokens => spread(tokens, growth.requestsPerEntry)),
      ...spread(growth.openTokens, growth.openRequests),
      // The newest request; nothing has followed it.
      step(0),
    ],
    reread,
  }
}

/** 当前值作为计价基准，比较范围包括可选的部署默认值、常用档位和安全上限。 */
function sizesToCompare(startTokens: number, { currentTokens, defaultTokens, largestTokens }: ModelSizes): readonly number[] {
  const sizes = new Set([currentTokens, largestTokens])
  for (const anchor of [defaultTokens, ...COMPARISON_SIZES]) {
    if (anchor !== undefined && anchor <= largestTokens) sizes.add(anchor)
  }
  const smallest = Math.max(SMALLEST_SIZE, Math.ceil(startTokens * SMALLEST_START_RATIO / SIZE_STEP) * SIZE_STEP)
  const ratio = Math.max(1.1, (largestTokens / smallest) ** (1 / SIZE_STEPS))
  let tokens = smallest
  for (let step = 0; step < SIZE_STEPS && tokens < largestTokens; step += 1) {
    sizes.add(tokens)
    tokens = Math.max(tokens + SIZE_STEP, Math.round(tokens * ratio / SIZE_STEP) * SIZE_STEP)
  }
  return [...sizes].toSorted((left, right) => left - right)
}

/** 新增输入已按全价计费，只有可复用的前缀需要按实测命中比例折算。无样本时沿用前缀全命中的估算。 */
function replayPrices(prices: InputPrices, { cachedTokens, cacheReusableTokens }: RequestHistory): InputPrices {
  if (cachedTokens === null || cacheReusableTokens === 0) return prices
  const hit = cachedTokens / cacheReusableTokens
  return { ...prices, cached: hit * prices.cached + (1 - hit) }
}

/** 每条历史独立计算间隔；只写一次或不写摘要时，没有过近的相邻摘要。 */
function spaced(summaries: readonly number[]): boolean {
  return summaries.every((request, index) => {
    const previous = summaries[index - 1]
    return previous === undefined || request - previous >= REQUESTS_BETWEEN_COMPACTIONS
  })
}

/** Repeat the recorded requests with each size. */
async function compareSizes(
  { provider, model, histories }: ModelHistory, sizes: ModelSizes, balance: CompactionBalance, startTokens: number, growthTokens: number,
): Promise<InsightSizes> {
  const { contextWindow, currentTokens, largestTokens } = sizes
  const defaultThresholdTokens = sizes.defaultTokens ?? largestTokens
  const prices = inputPrices(model, provider)
  const reread = rereadTokens(histories, growthTokens)
  const tasks = histories.map(history => ({
    load: loadOf(history, startTokens, reread), prices: replayPrices(prices, history),
  }))
  const peak = histories.reduce((max, history) => Math.max(max, (history.firstTokens ?? 0) + grownTokens(history)), 0)
  const compared: InsightSize[] = []
  const eligible: InsightSize[] = []
  let currentCost = 0
  let uncompressedCost: number | undefined
  for (const thresholdTokens of sizesToCompare(startTokens, sizes)) {
    let cost = uncompressedCost ?? 0
    let summaries = 0
    let selectable = uncompressedCost === undefined && thresholdTokens >= MIN_COMPACT_AT_TOKENS && thresholdTokens <= largestTokens
    if (uncompressedCost === undefined) {
      for (const task of tasks) {
        const run = estimateRun({ ...balance, contextWindow, thresholdTokens, defaultThresholdTokens, prices: task.prices }, task.load)
        cost += run.cost
        summaries += run.summaries.length
        if (!spaced(run.summaries)) selectable = false
      }
      // 超过未压缩的重放峰值后不再触发修剪或摘要。更大档位仅用于比较，不据此推荐用满窗口。
      if (thresholdTokens > peak) uncompressedCost = cost
      await scheduler.yield()
    }
    const size = { tokens: thresholdTokens, cost, summaries }
    compared.push(size)
    if (thresholdTokens === currentTokens) currentCost = cost
    if (selectable) eligible.push(size)
  }
  const lowest = Math.min(...eligible.map(size => size.cost))
  const best = eligible.findLast(size => size.cost <= lowest * (1 + PRICE_MARGIN))
  return {
    compared: compared.map(size => ({ ...size, cost: size.cost / currentCost })),
    currentTokens,
    ...eligible[0] === undefined ? {} : { roomyTokens: eligible[0].tokens },
    ...best !== undefined && best.cost < currentCost * (1 - PRICE_MARGIN) ? { betterTokens: best.tokens } : {},
  }
}

/** Rate how the requests used the window. */
function scoreOf(
  contextWindow: number, cachedShare: number | undefined, startTokens: number | undefined, growthTokens: number,
  sizes: InsightSizes | undefined,
): NonNullable<ModelInsight['score']> {
  const parts = [
    ...cachedShare === undefined ? [] : [part('cache', cachedShare)],
    ...startTokens === undefined ? [] : [part('start', startTokens / contextWindow)],
    part('pace', growthTokens / contextWindow),
    ...sizes === undefined ? [] : [part('size', wasteOf(sizes))],
  ]
  return { total: Math.round(sum(parts, ({ points }) => points) / sum(parts, ({ max }) => max) * 100), parts }
}

/** What the size in use costs more than the better one, as a share of the latter. */
function wasteOf({ compared, betterTokens }: InsightSizes): number {
  const better = compared.find(size => size.tokens === betterTokens)
  return better === undefined ? 0 : 1 / better.cost - 1
}

/**
 * Describe the user's requests to one model.
 * @param history - the recorded Sessions, at least one of them with a request.
 * @param sizes - window and sizes of the model; `undefined` when its adapter does not know them.
 * @param balance - what the user's compactions keep.
 * @param minRequests - requests from which a score is given.
 * @returns the figures, with a score and compared sizes when there are enough requests.
 */
export async function describeModel(
  history: ModelHistory, sizes: ModelSizes | undefined, balance: CompactionBalance, minRequests: number,
): Promise<ModelInsight> {
  const { provider, model, histories } = history
  const requests = sum(histories, entry => entry.requests)
  const growthTokens = sum(histories, grownTokens) / Math.max(1, sum(histories, entry => entry.growthSamples))
  const startTokens = median(histories.flatMap(({ inheritedEvents, firstTokens }) =>
    inheritedEvents === 0 && firstTokens !== null ? [firstTokens] : []))
  const reported = sum(histories, entry => entry.cacheReportedInputTokens)
  const cachedShare = reported === 0
    ? undefined
    : sum(histories, entry => entry.cachedTokens ?? 0) / reported
  const rated = sizes !== undefined && requests >= minRequests
  const compared = rated && sizes.largestTokens > 0
    ? await compareSizes(history, sizes, balance, startTokens ?? USUAL_START_TOKENS, growthTokens)
    : undefined
  return {
    provider,
    model,
    sessions: histories.length,
    requests,
    ...cachedShare === undefined ? {} : { cachedShare },
    ...startTokens === undefined ? {} : { startTokens },
    growthTokens: Math.round(growthTokens),
    compactions: compactionsOf(histories),
    ...sizes === undefined ? {} : { contextWindow: sizes.contextWindow },
    ...rated ? { score: scoreOf(sizes.contextWindow, cachedShare, startTokens, growthTokens, compared) } : {},
    ...compared === undefined ? {} : { sizes: compared },
  }
}
