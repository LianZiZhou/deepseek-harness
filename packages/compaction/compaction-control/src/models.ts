/** 按当前后端的部署策略列出供应商模型的压缩大小。 */

import type { Context } from '@deepseek-ai/cordis'
import { modelCompactionSizes } from '@deepseek-ai/dsh-compaction'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { LlmModelInfo } from '@deepseek-ai/dsh-llm'
import type { CompactionModelFacts, CompactionProviderFacts } from './types.ts'

/** Models resolved at the same time; an adapter can read a file or a listing for each one. */
const CONCURRENT_LOOKUPS = 8

/** Read one model's window and derive its sizes; `undefined` when the adapter cannot resolve it. */
async function modelFacts(ctx: Context, listed: LlmModelInfo): Promise<CompactionModelFacts | undefined> {
  try {
    const { context, defaultMaxTokens, promptCache } = await ctx.llm.resolveModelInfo(listed.provider, listed.id)
    const facts: CompactionModelFacts = { model: listed.id, name: listed.name }
    if (defaultMaxTokens !== undefined) facts.reservedOutputTokens = defaultMaxTokens
    if (promptCache !== undefined) facts.promptCache = promptCache
    if (context === undefined) return facts
    const { contextWindow } = context
    facts.contextWindow = contextWindow
    const { defaultTokens, largestTokens } = modelCompactionSizes(
      ctx, { provider: listed.provider, model: listed.id }, contextWindow, defaultMaxTokens ?? 0,
    )
    if (defaultTokens !== undefined) facts.defaultThresholdTokens = defaultTokens
    if (largestTokens > 0) facts.maxThresholdTokens = largestTokens
    return facts
  } catch (error) {
    // One misconfigured model must not hide the sizes of the others; its own requests report the failure.
    ctx.logger.debug('compaction-control: model "%s" of provider "%s" is left out', listed.id, listed.provider)
    ctx.logger.debug(error)
    return undefined
  }
}

/**
 * Describe the sizes at which each listed model of a provider can compact.
 * @param ctx - context providing the LLM registry.
 * @param provider - provider route id.
 * @returns the models the adapter lists and can resolve, in its order; none when no adapter serves the provider now.
 * @throws {RemoteError} when the adapter cannot list its models.
 */
export async function describeProviderModels(ctx: Context, provider: string): Promise<CompactionProviderFacts> {
  if (!ctx.llm.listProviders().some(({ id }) => id === provider)) return { provider, models: [] }
  let listed: LlmModelInfo[]
  try {
    listed = await ctx.llm.listModels(provider)
  } catch (cause) {
    throw new RemoteError(
      'compaction-control/models-unavailable',
      `The models of provider "${provider}" could not be listed: ${cause instanceof Error ? cause.message : String(cause)}`, { provider }, { cause },
    )
  }
  const facts: Array<CompactionModelFacts | undefined> = []
  const pending = listed.entries()
  await Promise.all(Array.from({ length: Math.min(CONCURRENT_LOOKUPS, listed.length) }, async () => {
    for (const [index, model] of pending) facts[index] = await modelFacts(ctx, model)
  }))
  return { provider, models: facts.filter(model => model !== undefined) }
}
