/** Compaction sizes of a provider's models, read from its adapter. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmModelPromptCache, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CompactionControlService from '@deepseek-ai/dsh-compaction-control'

/** What the adapter knows about one model; `undefined` makes its resolution fail. */
type Facts = { window?: number; reserved?: number; promptCache?: LlmModelPromptCache } | undefined

/** Lists and resolves scripted models, and counts simultaneous resolutions. */
class ListingAdapter extends LlmAdapter {
  resolving = 0
  busiest = 0

  constructor(private readonly models: Record<string, Facts>, private readonly failure?: unknown) { super() }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    // eslint-disable-next-line typescript/prefer-promise-reject-errors -- an adapter can reject with any value.
    if (this.failure !== undefined) return Promise.reject(this.failure)
    return Promise.resolve(Object.keys(this.models).map(id => ({ provider, id, name: id.toUpperCase() })))
  }

  override async resolveModel(provider: string, id: string): Promise<LlmResolvedModelInfo> {
    this.resolving += 1
    this.busiest = Math.max(this.busiest, this.resolving)
    await Promise.resolve()
    this.resolving -= 1
    const facts = this.models[id]
    if (facts === undefined) throw new Error(`unknown model ${id}`)
    return {
      provider, id, name: id,
      ...facts.window === undefined ? {} : { context: { contextWindow: facts.window } },
      ...facts.reserved === undefined ? {} : { defaultMaxTokens: facts.reserved },
      ...facts.promptCache === undefined ? {} : { promptCache: facts.promptCache },
    }
  }

  async * stream(): AsyncIterable<StreamChunk> { throw new Error('unexpected request') }
}

async function describeWith(adapter: LlmAdapter, provider = 'listed') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(TypertRegistry)
  ctx.llm.registerAdapter(['listed'], adapter)
  await ctx.plugin(CompactionControlService)
  return (ctx.get('compactionControl') as CompactionControlService).describeProvider(provider)
}

describe('describeProvider', () => {
  it('states each model\'s window and the sizes that follow from it', async () => {
    expect(await describeWith(new ListingAdapter({
      large: { window: 1_000_000, reserved: 64_000 },
      medium: { window: 200_000, reserved: 32_000 },
      small: { window: 32_000 },
      tiny: { window: 8_000, reserved: 8_000 },
      unsized: { reserved: 4_000, promptCache: { kind: 'timed', duration: '1h', writeCost: 2 } },
      unknown: undefined,
    }))).toEqual({
      provider: 'listed',
      models: [
        { model: 'large', name: 'LARGE', contextWindow: 1_000_000, reservedOutputTokens: 64_000, defaultThresholdTokens: 256_000, maxThresholdTokens: 936_000 },
        { model: 'medium', name: 'MEDIUM', contextWindow: 200_000, reservedOutputTokens: 32_000, defaultThresholdTokens: 151_200, maxThresholdTokens: 161_770 },
        // Too little room for the shipped policy: only a size of the user's own makes it compact.
        { model: 'small', name: 'SMALL', contextWindow: 32_000, maxThresholdTokens: 6_154 },
        { model: 'tiny', name: 'TINY', contextWindow: 8_000, reservedOutputTokens: 8_000 },
        { model: 'unsized', name: 'UNSIZED', reservedOutputTokens: 4_000, promptCache: { kind: 'timed', duration: '1h', writeCost: 2 } },
      ],
    })
  })

  it('keeps the adapter\'s order and resolves a bounded number of models at a time', async () => {
    const ids = Array.from({ length: 30 }, (_, index) => `m${String(index)}`)
    const adapter = new ListingAdapter(Object.fromEntries(ids.map(id => [id, { window: 100_000 }])))
    expect((await describeWith(adapter)).models.map(({ model }) => model)).toEqual(ids)
    expect(adapter.busiest).toBe(8)
  })

  it('lists nothing for a provider that no adapter serves', async () => {
    expect(await describeWith(new ListingAdapter({ a: {} }), 'not-configured')).toEqual({ provider: 'not-configured', models: [] })
  })

  it.each([
    [new Error('listing timed out'), 'listing timed out'],
    ['offline', 'offline'],
  ])('reports that the models could not be listed', async (failure, reason) => {
    await expect(describeWith(new ListingAdapter({}, failure))).rejects.toMatchObject({
      code: 'compaction-control/models-unavailable', details: { provider: 'listed' },
      message: `The models of provider "listed" could not be listed: ${reason}`,
    })
  })
})
