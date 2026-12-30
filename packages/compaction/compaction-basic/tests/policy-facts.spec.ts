import { describe, expect, it } from 'vitest'
import { modelCompactionSizes } from '@deepseek-ai/dsh-compaction'
import { harness, TALK } from './scripted-engine.ts'

describe('model compaction sizes', () => {
  it('reports deployed model limits without folding in a user override', async () => {
    const { ctx, control } = await harness({}, {
      auto: true, thresholdCapTokens: 400_000,
      modelPolicies: [{ ...TALK, thresholdCapTokens: 150_000, minSummaryTokens: 48_000 }],
    })
    control.sizes[`${TALK.provider}/${TALK.model}`] = { kind: 'tokens', tokens: 600_000 }
    const facts = modelCompactionSizes(ctx, TALK, 1_000_000, 0)
    expect(facts.defaultTokens).toBe(150_000)
    const other = modelCompactionSizes(ctx, { ...TALK, provider: 'other' }, 1_000_000, 0)
    expect(other.defaultTokens).toBe(400_000)
    expect(facts.largestTokens).toBeLessThan(other.largestTokens)
  })

  it('keeps a manual size available for a window without a default', async () => {
    const { ctx } = await harness({}, { auto: true })
    expect(modelCompactionSizes(ctx, TALK, 32_000, 0)).toEqual({ defaultTokens: undefined, largestTokens: 6_154 })
  })

  it('does not advertise automatic sizes with the listener disabled', async () => {
    const { ctx } = await harness({}, { auto: false })
    expect(modelCompactionSizes(ctx, TALK, 1_000_000, 0)).toEqual({ defaultTokens: undefined, largestTokens: 0 })
  })
})
