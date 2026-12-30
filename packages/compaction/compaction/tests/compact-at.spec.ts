import { describe, expect, it } from 'vitest'
import {
  compactAtTokens, defaultCompactTokens, maxCompactTokens, MIN_COMPACT_AT_PERCENT, MIN_COMPACT_AT_TOKENS, parseCompactAt,
} from '@deepseek-ai/dsh-compaction/compact-at'
import type { CompactAt } from '@deepseek-ai/dsh-compaction/compact-at'

describe('compact-at text', () => {
  it.each<[string, CompactAt]>([
    ['200000', { kind: 'tokens', tokens: 200_000 }],
    ['272k', { kind: 'tokens', tokens: 272_000 }],
    [' 272 K ', { kind: 'tokens', tokens: 272_000 }],
    ['1.5m', { kind: 'tokens', tokens: 1_500_000 }],
    ['12.3456k', { kind: 'tokens', tokens: 12_346 }],
    [String(MIN_COMPACT_AT_TOKENS), { kind: 'tokens', tokens: MIN_COMPACT_AT_TOKENS }],
    ['80%', { kind: 'percent', percent: 80 }],
    ['62.5 %', { kind: 'percent', percent: 62.5 }],
    [`${MIN_COMPACT_AT_PERCENT}%`, { kind: 'percent', percent: MIN_COMPACT_AT_PERCENT }],
    ['100%', { kind: 'percent', percent: 100 }],
  ])('reads %j', (text, parsed) => {
    expect(parseCompactAt(text)).toEqual(parsed)
  })

  it.each(['', '   '])('reads %j as no choice', (text) => {
    expect(parseCompactAt(text)).toBeUndefined()
  })

  it.each([
    '9999', '9.9k', '4.9%', '100.1%', '0', '-200k', '+200k', '200kb', '200 000', '200,000', '1e6', '.5m', '80 percent',
    '%', 'k', 'auto', '99999999999m',
  ])('rejects %j', (text) => {
    expect(parseCompactAt(text)).toBeNull()
  })
})

describe('compact-at sizes on one model', () => {
  it.each([
    // The cap decides on this model, and the fraction of the window on the next one.
    { contextWindow: 1_048_576, reserved: 65_536, size: 256_000 },
    { contextWindow: 200_000, reserved: 8_000, size: 160_000 },
    // A tenth of the room beside the reply stays free for the steps taken while a background summary is written.
    { contextWindow: 200_000, reserved: 32_000, size: 151_200 },
    { contextWindow: 128_000, reserved: 32_000, size: 86_400 },
    // The summary request has to fit.
    { contextWindow: 128_000, reserved: 8_000, size: 90_154 },
    { contextWindow: 80_000, reserved: 8_000, size: 48_154 },
    // A smaller size would request a summary every few steps.
    { contextWindow: 70_682, reserved: 8_000, size: 40_000 },
    { contextWindow: 70_681, reserved: 8_000, size: undefined },
    { contextWindow: 40_960, reserved: 8_192, size: undefined },
    { contextWindow: 8_000, reserved: 8_000, size: undefined },
  ])('starts by default at $size on a $contextWindow window', ({ contextWindow, reserved, size }) => {
    expect(defaultCompactTokens(contextWindow, reserved)).toBe(size)
  })

  it.each([
    // The reply's reservation is the smaller limit here.
    { contextWindow: 200_000, reserved: 64_000, minSummaryTokens: 16_384, size: 136_000 },
    // The summary request is the smaller limit here: 16,384 of output, a quarter of the room as its margin, and the slack.
    { contextWindow: 200_000, reserved: 8_000, minSummaryTokens: 16_384, size: 161_770 },
    { contextWindow: 1_000_000, reserved: 0, minSummaryTokens: 16_384, size: 961_770 },
    // Below a window of 131,072 the slack is an eighth of it.
    { contextWindow: 128_000, reserved: 0, minSummaryTokens: 16_384, size: 90_154 },
    { contextWindow: 60_001, reserved: 0, minSummaryTokens: 16_384, size: 30_654 },
    { contextWindow: 8_000, reserved: 9_000, minSummaryTokens: 1_000, size: -1_000 },
  ])('starts at most at $size with $reserved tokens reserved in a $contextWindow window', ({ contextWindow, reserved, minSummaryTokens, size }) => {
    expect(maxCompactTokens(contextWindow, reserved, minSummaryTokens)).toBe(size)
  })

  it('uses the shipped smallest summary when none is given', () => {
    expect(maxCompactTokens(200_000, 8_000)).toBe(161_770)
  })

  it.each<{ at: CompactAt; limit: number; size: number }>([
    { at: { kind: 'tokens', tokens: 120_000 }, limit: 161_770, size: 120_000 },
    { at: { kind: 'percent', percent: 62.5 }, limit: 161_770, size: 125_000 },
    { at: { kind: 'tokens', tokens: 272_000 }, limit: 161_770, size: 161_770 },
    { at: { kind: 'percent', percent: 100 }, limit: 161_770, size: 161_770 },
    { at: { kind: 'percent', percent: 100 }, limit: -1_000, size: 1 },
  ])('turns $at into $size with a limit of $limit', ({ at, limit, size }) => {
    expect(compactAtTokens(at, 200_000, limit)).toBe(size)
  })

  it('raises a percentage that comes to less than the smallest size, within the limit', () => {
    const smallest: CompactAt = { kind: 'percent', percent: MIN_COMPACT_AT_PERCENT }
    expect(compactAtTokens(smallest, 64_000, 34_154)).toBe(MIN_COMPACT_AT_TOKENS)
    expect(compactAtTokens(smallest, 32_000, 6_154)).toBe(6_154)
    expect(compactAtTokens(smallest, 1_000_000, 961_770)).toBe(50_000)
  })
})
