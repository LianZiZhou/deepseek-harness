import { describe, expect, it } from 'vitest'
import { inputPrices, sizeAdvice } from '../src/model-advice.ts'

const MILLION = { contextWindow: 1_048_576, maxThresholdTokens: 917_504 }

describe('model references', () => {
  it('applies Kimi Code’s two triggers to the actual model window, including subscription aliases', () => {
    expect(sizeAdvice('moonshotai/Kimi-K3.1-Pro', 256_000, MILLION)).toMatchObject([
      { size: '891290', reason: 'vendor', figures: { tool: 'kimi' } },
    ])
    expect(sizeAdvice('k3.1-pro', 209_715, { contextWindow: 262_144, maxThresholdTokens: 223_914 })).toMatchObject([
      { size: '212144', reason: 'vendor', figures: { tool: 'kimi' } },
    ])
  })

  it('uses Kimi Code rules for named K2 and K3 aliases, without borrowing another model’s pricing', () => {
    const small = { contextWindow: 262_144, maxThresholdTokens: 223_914 }
    for (const model of ['kimi-k2.5', 'kimi-k2.7-code', 'kimi-k3.1-pro-prime']) {
      expect(sizeAdvice(model, 209_715, small)[0]).toMatchObject({ size: '212144', reason: 'vendor', figures: { tool: 'kimi' } })
    }
    expect(sizeAdvice('kimi-k2.99', 256_000, MILLION)).toEqual([])
    expect(sizeAdvice('kimi-k3.1-pro', 256_000, MILLION)[0]?.source).toContain('/src/features/compaction/strategy.ts#L17-L149')
  })

  it('uses the standard and highspeed input prices separately', () => {
    expect(inputPrices('kimi-k3.1-pro').cached).toBe(0.1)
    expect(inputPrices('kimi-k3.1-pro-highspeed').cached).toBe(0.05)
    expect(inputPrices('k3.1-pro-highspeed').cached).toBe(0.05)
  })

  it('distinguishes a Google CLI reference from an opt-in Anthropic API trigger', () => {
    expect(sizeAdvice('google/gemini-3.5-flash', 256_000, MILLION)).toContainEqual(expect.objectContaining({
      size: '524288', reason: 'vendor', figures: { tool: 'gemini' },
    }))
    expect(sizeAdvice('claude-opus-5-5', 256_000, MILLION)).toContainEqual(expect.objectContaining({
      size: '150k', reason: 'vendor', figures: { tool: 'api' },
    }))
  })

  it('does not label a constrained route as the original vendor setting', () => {
    const limited = { ...MILLION, maxThresholdTokens: 350_000 }
    const [reference] = sizeAdvice('kimi-k3.1-pro', 256_000, limited)
    expect(reference?.reason).toBe('estimate')
    expect(reference?.source).toMatch(/^https:/)
    expect(sizeAdvice('kimi-k3.1-pro', 256_000, { ...limited, maxThresholdTokens: 9_999 })).toEqual([])
  })

  it('uses the exact model generation for price, API and CLI comparisons', () => {
    expect(sizeAdvice('anthropic/claude-opus-5-6[1m]', 256_000, MILLION).map(item => item.size)).toEqual(['367k', '150k'])
    expect(sizeAdvice('claude-sonnet-4-6', 256_000, MILLION).map(item => item.size)).toEqual(['150k'])
    expect(inputPrices('gpt-5.4-mini').tier).toBeUndefined()
    expect(inputPrices('openai/gpt-5.4-2026-03-05').tier?.above).toBe(272_000)
    expect(inputPrices('qwen4-max').tier).toBeUndefined()
    expect(inputPrices('grok-4.7').tier?.inclusive).toBe(true)
    expect(sizeAdvice('claude-fable-5-2', 256_000, MILLION)[0]?.size).toBe('367k')
  })

  it.each([
    ['gpt-6.3-astra', 272_000, 250_000, '244800', 'codex'],
    ['qwen3.7-plus', 1_000_000, 915_000, '850k', 'qwen'],
    ['glm-5.4[1m]', 1_000_000, 900_000, '512k', 'window'],
    ['minimax/MiniMax-M4', 1_048_576, 917_504, '524288', 'window'],
    ['deepseek-v4.1-flash-1214', 1_048_576, 917_504, '786432', 'window'],
  ] as const)('reports the supported reference on %s', (model, contextWindow, maxThresholdTokens, size, tool) => {
    expect(sizeAdvice(model, 256_000, { contextWindow, maxThresholdTokens })).toContainEqual(
      expect.objectContaining({ size, reason: 'vendor', figures: { tool } }),
    )
  })

  it('keeps a local GLM estimate distinct from the example for another version', () => {
    expect(sizeAdvice('glm-5.3', 256_000, MILLION)).toMatchObject([{ size: '400k', reason: 'estimate' }])
    expect(sizeAdvice('gpt-5.4', 256_000, MILLION).map(item => item.reason)).toEqual(['price', 'estimate'])
  })

  it('uses the GLM route rather than assuming the same plan in every region', () => {
    const global = sizeAdvice('glm-5.4', 256_000, { ...MILLION, provider: 'zai' })
    expect(global).toMatchObject([
      { size: '1000k', reason: 'vendor', figures: { tool: 'window' }, source: 'https://docs.z.ai/devpack/latest-model' },
      { size: '800k', reason: 'estimate' },
    ])
    expect(sizeAdvice('glm-5.4', 256_000, { ...MILLION, provider: 'zhipuai' })[1]?.size).toBe('409600')
    expect(sizeAdvice('glm-5.4', 256_000, { ...MILLION, maxThresholdTokens: 300_000 })[1]?.size).toBe('270k')
    expect(inputPrices('glm-5.4', 'zhipuai').cached).toBe(0.25)
    expect(inputPrices('z-ai/glm-5.4').cached).toBe(0.186)
    expect(inputPrices('minimax-m3').tier?.above).toBe(512_000)
    expect(inputPrices('minimax-m4').tier).toBeUndefined()
  })

  it.each(['kimi-k30', 'kimi-k3.10-pro', 'glm-5.40', 'gpt-6.20', 'gpt-5.4-fast', 'gemini-3.5-transcribe', 'unknown'])(
    'does not borrow advice for %s from a lookalike version or another modality', (model) => {
      expect(sizeAdvice(model, 256_000, MILLION)).toEqual([])
    },
  )
})
