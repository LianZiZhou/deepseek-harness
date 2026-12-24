import { describe, expect, it } from 'vitest'
import type { CompactAt, CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import type { BasicCompactionConfig } from '../src/index.ts'
import {
  agentOf, conversation, exchange, fails, harness, inTurn, ScriptedAdapter, TALK, writes,
} from './scripted-engine.ts'
import type { Reply } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal
const tokens = (size: number): CompactAt => ({ kind: 'tokens', tokens: size })
const DOWN = fails({ message: 'down', code: 'PROVIDER' })

/** Thresholds of the compactions that started, in order. */
function thresholds(progress: readonly CompactionProgressUpdate[]): (number | undefined)[] {
  return progress.flatMap(update => update.kind === 'start' ? [update.thresholdTokens] : [])
}

/** One conversation in an open turn whose model has a chosen size beside a configured headroom of 65,536 tokens. */
async function chosen(
  { size = 12_000, contextWindow = 200_000, reply = writes('short summary'), ...config }:
    BasicCompactionConfig & { size?: number; contextWindow?: number; reply?: Reply } = {},
) {
  const talk = new ScriptedAdapter(reply, { context: { contextWindow } })
  const composed = await harness({ talk }, { headroomTokens: 65_536, ...config })
  const session = await conversation(composed.ctx, size * 1.1)
  const agent = agentOf(session)
  composed.control.sizes['talk/talk'] = tokens(size)
  let steps = 0
  return {
    ...composed,
    talk,
    session,
    agent,
    check: () => composed.engine.compactIfNeeded(agent, 'pressure', SIGNAL),
    answer: (length: number) => { exchange(session, length, 2, steps += 1) },
  }
}

type Chosen = Awaited<ReturnType<typeof chosen>>

/** Four summaries of 92% of a size, then short ones. */
function fills(size = 12_000): Reply {
  const long = writes('s'.repeat(size * 0.92 * 4))
  return inTurn(long, long, long, long, writes('short summary'))
}

/** Four compactions in one turn that each leave the size nearly full; the model replies with {@link fills}. */
async function refill({ check, answer }: Chosen, size = 12_000): Promise<void> {
  for (let round = 1; round <= 4; round += 1) {
    expect(await check()).not.toBeNull()
    answer(size * 0.2)
  }
}

/** Steps of one turn until a check compacts. */
async function grow({ check, answer }: Chosen, length: number): Promise<void> {
  for (let step = 1; step <= 100; step += 1) {
    answer(length)
    if (await check() !== null) return
  }
  throw new Error('no check compacted')
}

function addTools(session: Session, size: number): void {
  session.append('request/header', {
    reason: 'change',
    header: { config: TALK, tools: [{ name: 't', description: 'd'.repeat(size * 4), parameters: { type: 'object' } }] },
  })
}

describe('pause of the size the user chose', () => {
  it('keeps one long turn below the size when each compaction frees a quarter of it', async () => {
    const run = await chosen({ size: 60_000, reply: writes('s'.repeat(6_000)) })
    addTools(run.session, 16_000)

    let largest = 0
    for (let step = 1; step <= 40; step += 1) {
      await run.check()
      largest = Math.max(largest, run.ctx.tokenMeter.measure(run.session).totalTokens)
      run.answer(5_000)
    }

    expect(thresholds(run.progress).length).toBeGreaterThan(4)
    expect(new Set(thresholds(run.progress))).toEqual(new Set([60_000]))
    expect(largest).toBeLessThan(60_000)
    expect(run.warnings).toEqual([])
  })

  it.each([
    ['the configured threshold', { size: 12_000, contextWindow: 200_000 }, 134_464],
    ['the largest size when the configured threshold is smaller', { size: 40_000, contextWindow: 100_000 }, 65_654],
    ['the largest size when the window has no room for the headroom', { size: 12_000, contextWindow: 60_000 }, 30_654],
  ])('moves to %s after repeated refills, and logs that once', async (_case, model, fallback) => {
    const run = await chosen({ ...model, reply: fills(model.size) })
    await refill(run, model.size)
    expect(thresholds(run.progress)).toEqual(Array.from({ length: 4 }, () => model.size))
    expect(run.warnings).toEqual([])

    await grow(run, model.size / 2)

    expect(thresholds(run.progress).at(-1)).toBe(fallback)
    expect(run.warnings).toEqual([
      `automatic compaction of talk/talk at the chosen size of ${model.size} tokens is paused after 3 rapid refills: `
      + `the threshold of ${fallback} tokens applies instead. `
      + 'A manual compaction or a changed compaction preference ends the pause.',
    ])
  })

  it('stays paused while a compaction at the larger threshold leaves the size nearly full', async () => {
    const run = await chosen({ reply: fills() })
    await refill(run)

    await grow(run, 6_000)
    // The configured threshold quotes with its own budget of 32,000 tokens, not the share that the chosen size gets.
    expect(run.ctx.tokenMeter.measure(run.session).totalTokens).toBeGreaterThan(25_000)
    await grow(run, 6_000)

    expect(thresholds(run.progress).slice(4)).toEqual([134_464, 134_464])
  })

  it('applies again once a compaction at the larger threshold leaves enough of the size free', async () => {
    const run = await chosen({ quoteTokens: 0, userMessageTokens: 0, reply: fills() })
    await refill(run)

    await grow(run, 60_000)
    await grow(run, 6_000)

    expect(thresholds(run.progress).slice(4)).toEqual([134_464, 12_000])
  })

  it('leaves the failure count of the configured threshold untouched', async () => {
    const run = await chosen({ reply: DOWN })
    for (let attempt = 1; attempt <= 3; attempt += 1) await expect(run.check()).rejects.toThrow('down')
    expect(await run.check()).toBeNull()
    expect(run.talk.requests).toHaveLength(3)

    run.answer(140_000)
    for (let attempt = 1; attempt <= 3; attempt += 1) await expect(run.check()).rejects.toThrow('down')
    expect(await run.check()).toBeNull()

    expect(thresholds(run.progress)).toEqual([12_000, 12_000, 12_000, 134_464, 134_464, 134_464])
    expect(run.warnings).toEqual([
      expect.stringContaining('at the chosen size of 12000 tokens is paused after 3 consecutive failures'),
      expect.stringContaining('at 134464 tokens is paused after 3 consecutive failures: steps request no summary.'),
    ])
  })

  it('requests no summary when no larger size can start one, until overflow recovery frees enough', async () => {
    const run = await chosen({ size: 34_000, contextWindow: 60_000, reply: inTurn(DOWN, DOWN, DOWN, writes('short summary')) })
    run.session.append('request/context', { ...TALK, contextWindow: 60_000 })
    for (let attempt = 1; attempt <= 3; attempt += 1) await expect(run.check()).rejects.toThrow('down')
    expect(await run.check()).toBeNull()
    expect(run.warnings).toEqual([expect.stringContaining(
      'at the chosen size of 30654 tokens is paused after 3 consecutive failures: no larger size can start a compaction.',
    )])

    expect(await run.engine.compactIfNeeded(run.agent, 'context-overflow', SIGNAL)).not.toBeNull()
    await grow(run, 34_000)

    expect(run.talk.requests).toHaveLength(5)
  })

  it.each<[string, (run: Chosen) => unknown]>([
    ['its value changes', (run) => { run.control.sizes['talk/talk'] = tokens(12_001) }],
    ['another preference changes', (run) => { run.control.preference = { fallback: false } }],
    ['the model changes', (run) => {
      run.control.sizes['talk/other'] = tokens(12_000)
      run.session.append('request/header', { reason: 'change', header: { config: { ...TALK, model: 'other' } } })
    }],
    ['a manual compaction succeeds', async ({ engine, session, agent }) => {
      session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      await engine.compactNow(agent, SIGNAL)
      session.append('turn/start', { turn: 3 })
    }],
  ])('ends when %s', async (_case, change) => {
    const run = await chosen({ reply: fills() })
    await refill(run)
    expect(await run.check()).toBeNull()

    await change(run)
    run.answer(13_000)

    expect(await run.check()).not.toBeNull()
    expect(thresholds(run.progress).at(-1)).toBeLessThan(12_002)
  })

  it('prepares background summaries for the threshold that applies', async () => {
    const run = await chosen({ enablePrecompute: true, precomputeThresholdRatio: 0.4, reply: inTurn(DOWN, DOWN, DOWN, writes('short summary')) })
    for (let attempt = 1; attempt <= 3; attempt += 1) await expect(run.check()).rejects.toThrow('down')
    run.answer(30_000)
    expect(await run.engine.maybeSchedulePrecompute(run.agent, 'idle')).toBe(false)

    run.answer(40_000)
    expect(await run.engine.maybeSchedulePrecompute(run.agent, 'idle')).toBe(true)
  })

  it('prepares no background summary while no threshold may request one', async () => {
    const run = await chosen({ enablePrecompute: true, reply: DOWN })
    run.answer(140_000)
    for (let attempt = 1; attempt <= 6; attempt += 1) await expect(run.check()).rejects.toThrow('down')

    expect(await run.engine.maybeSchedulePrecompute(run.agent, 'idle')).toBe(false)
    expect(run.talk.requests).toHaveLength(6)
  })
})

describe('pause of the configured threshold after repeated refills', () => {
  /** A configured threshold of 24,000 tokens. */
  async function configured(reply?: Reply) {
    const run = await chosen({ thresholdRatio: 0.12, quoteTokens: 0, ...reply === undefined ? {} : { reply } })
    run.control.sizes = {}
    return run
  }

  /** That threshold after four compactions in one turn that each left it nearly full. */
  async function refilled() {
    const run = await configured(fills(24_000))
    run.answer(12_000)
    await refill(run, 24_000)
    run.answer(24_000)
    expect(await run.check()).toBeNull()
    return run
  }

  it('does not start while each compaction leaves enough room', async () => {
    const run = await configured()
    for (let step = 1; step <= 24; step += 1) {
      run.answer(6_000)
      await run.check()
    }

    expect(thresholds(run.progress).length).toBeGreaterThan(4)
    expect(run.ctx.tokenMeter.measure(run.session).totalTokens).toBeLessThan(24_000)
    expect(run.warnings).toEqual([])
  })

  it('ends when overflow recovery leaves enough room', async () => {
    const run = await refilled()
    run.session.append('request/context', { ...TALK, contextWindow: 200_000 })
    expect(await run.engine.compactIfNeeded(run.agent, 'context-overflow', SIGNAL)).not.toBeNull()

    run.answer(24_000)

    expect(await run.check()).not.toBeNull()
  })

  it('is logged once', async () => {
    const run = await refilled()
    expect(await run.check()).toBeNull()
    expect(run.warnings).toEqual([expect.stringContaining('at 24000 tokens is paused after 3 rapid refills: steps request no summary.')])
  })

  it('ends when a preference changes', async () => {
    const run = await refilled()
    run.control.preference = { fallback: false }
    expect(await run.check()).not.toBeNull()
  })

  it('continues on another model', async () => {
    const run = await refilled()
    run.session.append('request/header', { reason: 'change', header: { config: { ...TALK, model: 'other' } } })
    expect(await run.check()).toBeNull()
    expect(run.warnings).toHaveLength(1)
  })
})
