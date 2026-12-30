import { describe, expect, it } from 'vitest'
import type { CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import {
  averageSpeed, foldShare, formatElapsed, formatEstimate, formatStepDuration, formatTokens, outputSpeed, percentOf,
  runSteps, speedLine, splitOutput, windowSizes,
} from '../src/client/progress/facts.ts'
import { inlineRuns, SummaryLineReader, summaryOutline } from '../src/client/progress/summary-lines.ts'
import { DONE, REQUEST, SUMMARY, t, tZh, WRITING } from './progress-harness.client.ts'

describe('numbers', () => {
  it('shortens token counts and marks estimates', () => {
    expect([0, 517, 12_240, 517_300, 999_600, 1_250_000].map(value => formatTokens(value, t)))
      .toEqual(['0', '517', '12.2K', '517K', '1M', '1.3M'])
    expect(formatEstimate(1_900, false, t)).toBe('~1.9K')
    expect(formatEstimate(1_900, true, t)).toBe('1.9K')
    expect(formatEstimate(0, false, t)).toBe('0')
  })

  it('states durations in the locale', () => {
    expect([-1, 999, 59_999, 125_000].map(ms => formatElapsed(ms, t))).toEqual(['0s', '0s', '59s', '2m 5s'])
    expect(formatElapsed(125_000, tZh)).toBe('2 分 5 秒')
    expect([1_240, 12_400].map(ms => formatStepDuration(ms, t))).toEqual(['1.2s', '12s'])
  })

  it('bounds percentages', () => {
    expect([percentOf(1, 3), percentOf(5, 0), percentOf(-1, 4), percentOf(9, 4)]).toEqual([33, 0, 0, 100])
  })
})

describe('output', () => {
  it('divides the output by the received text until the provider reports the reasoning', () => {
    expect(splitOutput(WRITING, 'abc', 'x')).toEqual({ summary: 750, reasoning: 250 })
    expect(splitOutput(WRITING, '', '')).toEqual({ summary: 1_000, reasoning: 0 })
    expect(splitOutput(DONE, 'abc', 'x')).toEqual({ summary: 1_500, reasoning: 500 })
  })

  it('measures the recent and the average speed once enough output arrived', () => {
    const samples = [0, 10, 20, 120, 220, 320].map((outputTokens, second) => ({ atMs: second * 1_000, outputTokens }))
    expect(outputSpeed(samples)).toBe(100)
    expect(averageSpeed(samples)).toBe(64)
    expect(outputSpeed(samples.slice(0, 1))).toBeUndefined()
    expect(outputSpeed([])).toBeUndefined()
    expect(outputSpeed([{ atMs: 0, outputTokens: 1 }, { atMs: 100, outputTokens: 9 }])).toBeUndefined()
    expect(speedLine(samples)).toHaveLength(5)
    expect(speedLine([])).toEqual([])
  })
})

describe('context sizes', () => {
  it('estimates the size after the compaction until the run reports it', () => {
    expect(windowSizes(WRITING, 800)).toEqual({
      before: 128_000, after: 18_800, kept: 18_000, replaced: 110_000, summary: 800, scale: 200_000,
    })
    expect(windowSizes(DONE, 800)).toMatchObject({ after: 20_000, summary: 2_000 })
  })

  it('scales the bar without a known window and never reads a negative remainder', () => {
    const { contextWindow: _contextWindow, ...unknown } = WRITING
    expect(windowSizes(unknown, 0).scale).toBe(128_000)
    expect(windowSizes({ ...unknown, contextTokens: 5_000 }, 100)).toMatchObject({ kept: 0, replaced: 5_000, after: 100 })
  })

  it('folds more as the summary grows and everything once the messages are replaced', () => {
    const shares = [0, 200, 800, 100_000].map(tokens => foldShare(WRITING, tokens))
    expect(shares).toEqual([...shares].sort((left, right) => left - right))
    expect(shares[0]).toBe(0)
    expect(shares[3]).toBe(0.94)
    expect(foldShare({ ...WRITING, stage: 'waiting' }, 800)).toBe(0)
    expect(foldShare({ ...WRITING, stage: 'committing' }, 1)).toBe(1)
  })
})

describe('steps', () => {
  const states = (run: CompactionRunStatus, elapsedMs = run.elapsedMs) =>
    runSteps(run, elapsedMs).map(step => [step.stage, step.state, step.durationMs])

  it('times each reached step and leaves later ones pending', () => {
    expect(states(WRITING, 5_000)).toEqual([
      ['preparing', 'done', 300], ['waiting', 'done', 1_000], ['thinking', 'done', 1_200],
      ['writing', 'active', 2_500], ['committing', 'pending', undefined],
    ])
    expect(states(DONE)).toEqual([
      ['preparing', 'done', 300], ['waiting', 'done', 1_000], ['thinking', 'done', 1_200],
      ['writing', 'done', 9_000], ['committing', 'done', 500],
    ])
  })

  it('skips a stage the model did not enter', () => {
    const { thinking: _thinking, ...stageStartedMs } = WRITING.stageStartedMs
    expect(states({ ...WRITING, stageStartedMs })[2]).toEqual(['thinking', 'skipped', undefined])
    expect(states({ ...WRITING, stageStartedMs })[1]).toEqual(['waiting', 'done', 2_200])
  })

  it('drops the times of an earlier request once a retry reads the history again', () => {
    const retried = {
      ...WRITING, stage: 'waiting' as const, elapsedMs: 9_000,
      stageStartedMs: { preparing: 0, waiting: 8_000, thinking: 1_300, writing: 2_500 },
      request: { ...REQUEST, attempt: 2, reason: 'recovered' as const },
    }
    expect(states(retried)).toEqual([
      ['preparing', 'done', undefined], ['waiting', 'active', 1_000], ['thinking', 'pending', undefined],
      ['writing', 'pending', undefined], ['committing', 'pending', undefined],
    ])
  })

  it('lists a stage whose start is not reported, and skips stages that a finished run never entered', () => {
    expect(states({ ...WRITING, stage: 'committing' })[4]).toEqual(['committing', 'active', undefined])
    const { committing: _committing, ...stageStartedMs } = DONE.stageStartedMs
    expect(states({ ...DONE, stageStartedMs })[4]).toEqual(['committing', 'skipped', undefined])
  })

  it('marks the step that failed', () => {
    const failed = { ...WRITING, stage: 'failed' as const, stageStartedMs: { ...WRITING.stageStartedMs, failed: 6_000 } }
    expect(states(failed, 60_000)[3]).toEqual(['writing', 'failed', 3_500])
    expect(states({ ...failed, stageStartedMs: WRITING.stageStartedMs }, 7_500)[3]).toEqual(['writing', 'failed', 5_000])
  })
})

describe('summary lines', () => {
  it('keeps finished lines and reads only the growing one again', () => {
    const reader = new SummaryLineReader()
    const first = reader.read('## Goal\nShip the car')
    const next = reader.read('## Goal\nShip the card\n- One')
    expect(first.map(line => [line.kind, line.text, line.open])).toEqual([['heading', 'Goal', false], ['text', 'Ship the car', true]])
    expect(next[0]).toBe(first[0])
    expect(next.map(line => [line.kind, line.text, line.open]))
      .toEqual([['heading', 'Goal', false], ['text', 'Ship the card', false], ['bullet', 'One', true]])
    expect(reader.read('Another summary').map(line => line.text)).toEqual(['Another summary'])
  })

  it('hides markers whose text has not arrived', () => {
    for (const partial of ['#', '## ', '-', '1.', '```', '``']) expect(new SummaryLineReader().read(partial)).toEqual([])
    expect(new SummaryLineReader().read('half *')).toMatchObject([{ text: 'half ' }])
  })

  it('reads code, numbered items, nesting, and bold headings', () => {
    const lines = new SummaryLineReader().read('**Next**\n1. one\n  - two\n```ts\n# not a heading\n```\n\nafter')
    expect(lines.map(line => [line.kind, line.depth, line.marker, line.text])).toEqual([
      ['heading', 3, undefined, 'Next'], ['bullet', 0, '1.', 'one'], ['bullet', 1, undefined, 'two'],
      ['code', 0, undefined, '# not a heading'], ['blank', 0, undefined, ''], ['text', 0, undefined, 'after'],
    ])
  })

  it('keeps a growing code line as it is', () => {
    expect(new SummaryLineReader().read('```\na *').at(-1)).toEqual({ kind: 'code', depth: 0, text: 'a *', open: true })
  })

  it('formats an unclosed marker only while its line grows', () => {
    const [open] = new SummaryLineReader().read('a **bold')
    const [finished] = new SummaryLineReader().read('a **bold\n')
    expect(inlineRuns(open!)).toEqual([{ kind: 'plain', text: 'a ' }, { kind: 'strong', text: 'bold' }])
    expect(inlineRuns(finished!)).toEqual([{ kind: 'plain', text: 'a **bold' }])
    expect(inlineRuns({ ...finished!, text: '`x` and **y**.' })).toEqual([
      { kind: 'code', text: 'x' }, { kind: 'plain', text: ' and ' }, { kind: 'strong', text: 'y' }, { kind: 'plain', text: '.' },
    ])
  })

  it('counts the headings and items of the outline', () => {
    const outline = summaryOutline(new SummaryLineReader().read(SUMMARY))
    expect(outline).toMatchObject({ sections: 2, items: 2 })
    expect(outline.entries.map(line => line.text)).toEqual(['Goal', 'Steps', 'Follow the stream', 'Show `usage`'])
  })
})
