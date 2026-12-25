/**
 * Describes the prompt-cache lifetimes each model accepts and writes a configured lifetime into the request
 * payload. pi-ai itself knows only `none`, `short`, and `long`, and writes one fixed value for `long`.
 * @see [Choose the prompt-cache lifetime](../README.md#choose-the-prompt-cache-lifetime)
 * @module dsh-llm-pi-ai/prompt-cache
 */

import { hasApi } from '@earendil-works/pi-ai'
import type { Api, CacheRetention, Model, OpenAICompletionsCompat } from '@earendil-works/pi-ai'
import type { LlmModelPromptCache, LlmPromptCacheGroup } from '@deepseek-ai/dsh-llm'
import { catalogProvider, openAIModel, takesPromptCacheOptions } from './catalog.ts'

/** A lifetime such as `45m` or `12h`, sent to the endpoint exactly as written. */
export type PromptCacheDuration = `${number}${'s' | 'm' | 'h' | 'd'}`

/** The spelling of a {@link PromptCacheDuration}: a positive whole number and one unit letter. */
export const PROMPT_CACHE_DURATION = /^[1-9]\d*[smhd]$/

/** The switch that says whether a model's endpoint takes a lifetime at all. */
type LongRetentionCompat = Pick<OpenAICompletionsCompat, 'supportsLongCacheRetention'>

/** Prompt-cache behavior of one model. */
type ModelPromptCache = Omit<LlmPromptCacheGroup, 'models'>

/** The vendor decides the lifetime and offers no request field for it. */
const VENDOR_MANAGED: ModelPromptCache = { family: 'other', custom: false, optional: false }

/** Claude lifetimes: https://platform.claude.com/docs/en/build-with-claude/prompt-caching */
const CLAUDE: ModelPromptCache = {
  family: 'claude',
  standard: { duration: '5m', writeCost: 1.25 },
  extended: { duration: '1h', writeCost: 2 },
  custom: true,
  optional: true,
}

/** OpenAI models that take `prompt_cache_options`: https://developers.openai.com/api/docs/guides/prompt-caching */
const GPT: ModelPromptCache = {
  family: 'gpt',
  standard: { duration: '30m', writeCost: 1.25 },
  extended: { duration: '12h', writeCost: 2.5 },
  custom: true,
  optional: true,
}

/** OpenAI models before `prompt_cache_options`: every request is cached for 24 hours, and writes cost nothing extra. */
const GPT_FIXED: ModelPromptCache = { family: 'gpt-fixed', standard: { duration: '24h' }, custom: false, optional: false }

/** Chat Completions takes `prompt_cache_options` too, but only with the default lifetime. */
const GPT_CHAT_COMPLETIONS: ModelPromptCache = { ...GPT_FIXED, standard: { duration: '30m', writeCost: 1.25 } }

/** A gateway that speaks an OpenAI protocol and lists models this adapter does not know. */
const OPENAI_GATEWAY: ModelPromptCache = { family: 'other', extended: { duration: '24h' }, custom: true, optional: false }

/** Claude models are recognized by name, because resellers spell their ids differently. */
function isClaude(model: Model<Api>): boolean {
  return /claude/i.test(`${model.id} ${model.name}`)
}

/** Lifetimes of a model whose requests mark cached blocks with `cache_control`. */
function markerCache(model: Model<Api>, compat: LongRetentionCompat | undefined): ModelPromptCache {
  const cache: ModelPromptCache = isClaude(model) ? CLAUDE : { ...CLAUDE, family: 'other' }
  if (compat?.supportsLongCacheRetention !== false) return cache
  const { extended: _extended, ...standard } = cache
  return { ...standard, custom: false }
}

/** Lifetimes of a model on a gateway the catalog does not ship, which speaks an OpenAI protocol. */
function gatewayCache(model: Model<Api>, compat: LongRetentionCompat | undefined): ModelPromptCache {
  const known = openAIModel(model.id)
  if (known === undefined) return compat?.supportsLongCacheRetention === false ? VENDOR_MANAGED : OPENAI_GATEWAY
  return takesPromptCacheOptions(known) ? GPT_CHAT_COMPLETIONS : GPT_FIXED
}

/**
 * Describe the prompt-cache lifetimes one model accepts.
 * @param model - the resolved model descriptor.
 * @returns the lifetimes and whether requests can turn the cache off or carry another value.
 */
export function modelPromptCache(model: Model<Api>): ModelPromptCache {
  // Only pi-ai's catalog says which of a shipped route's models read these fields; a declared gateway forwards them.
  const declared = catalogProvider(model.provider) === undefined
  if (hasApi(model, 'anthropic-messages')) return declared || isClaude(model) ? markerCache(model, model.compat) : VENDOR_MANAGED
  if (hasApi(model, 'openai-completions')) {
    if (model.compat?.cacheControlFormat === 'anthropic') return markerCache(model, model.compat)
    return declared ? gatewayCache(model, model.compat) : VENDOR_MANAGED
  }
  if (hasApi(model, 'openai-responses')) {
    if (takesPromptCacheOptions(model)) return GPT
    if (declared) return gatewayCache(model, model.compat)
    return model.provider === 'openai' && openAIModel(model.id) !== undefined ? GPT_FIXED : VENDOR_MANAGED
  }
  if (hasApi(model, 'bedrock-converse-stream')) return isClaude(model) ? CLAUDE : VENDOR_MANAGED
  // The Radius protocol carries only pi-ai's three preferences.
  if (hasApi(model, 'pi-messages')) return model.promptCache === undefined ? VENDOR_MANAGED : { ...CLAUDE, custom: false }
  return VENDOR_MANAGED
}

/**
 * Group a route's models by the prompt-cache lifetimes they accept.
 * @param models - every model the route serves.
 * @returns one entry per group: models with a choice first, then the rest.
 */
export function promptCacheGroups(models: Iterable<Model<Api>>): LlmPromptCacheGroup[] {
  const groups = new Map<string, LlmPromptCacheGroup>()
  for (const model of models) {
    const cache = modelPromptCache(model)
    const key = JSON.stringify(cache)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { ...cache, models: 1 })
    else group.models += 1
  }
  const choices = (group: LlmPromptCacheGroup): number => Number(group.optional) + Number(group.extended !== undefined)
  return [...groups.values()].sort((left, right) => choices(right) - choices(left) || right.models - left.models)
}

/** How one request states its prompt-cache preference. */
export interface PromptCacheRequest {
  /** Preference given to pi-ai; absent keeps pi-ai's default. */
  cacheRetention?: CacheRetention
  /** Lifetime to write over the value pi-ai puts in the payload; absent keeps pi-ai's value. */
  lifetime?: string
}

/**
 * Resolve a route's configured preference for one model.
 * @param configured - the profile's `cacheRetention`; `undefined` leaves the provider's default.
 * @param model - the model the request goes to.
 * @returns the preference for pi-ai and the lifetime {@link writeCacheLifetime} writes. A custom duration resolves
 *   to neither for a model that accepts none, so that model keeps its default.
 */
export function promptCacheRequest(
  configured: CacheRetention | PromptCacheDuration | undefined,
  model: Model<Api>,
): PromptCacheRequest {
  switch (configured) {
    case undefined: return {}
    case 'none':
    case 'short': return { cacheRetention: configured }
    case 'long': {
      const extended = modelPromptCache(model).extended?.duration
      return { cacheRetention: 'long', ...extended === undefined ? {} : { lifetime: extended } }
    }
    default: return modelPromptCache(model).custom ? { cacheRetention: 'long', lifetime: configured } : {}
  }
}

/**
 * Describe what the configured preference means for one model.
 * @param configured - the profile's `cacheRetention`; `undefined` leaves the provider's default.
 * @param model - the resolved model descriptor.
 * @returns the lifetime in force with its price, `off` where the preference turns the cache off, or `undefined` when
 *   the endpoint publishes no lifetime.
 */
export function promptCacheInfo(
  configured: CacheRetention | PromptCacheDuration | undefined,
  model: Model<Api>,
): LlmModelPromptCache | undefined {
  const { standard, extended, custom, optional } = modelPromptCache(model)
  if (configured === 'none' && optional) return { kind: 'off' }
  const lifetime = configured === 'long' ? extended ?? standard : standard
  // The price of a lifetime of the user's own is not published; the longest published one is the closest.
  const own = custom && configured !== undefined && PROMPT_CACHE_DURATION.test(configured)
    ? { ...extended, duration: configured }
    : lifetime
  if (own === undefined) return undefined
  const budget = hasApi(model, 'anthropic-messages') && model.reasoning && model.compat?.forceAdaptiveThinking !== true
  return { kind: 'timed', ...own, ...budget ? { reasoningBudget: true } : {} }
}

/** Narrow one JSON value of a payload to an object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The objects of one JSON array; empty for any other value. */
function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

/**
 * Replace the lifetime in every prompt-cache field pi-ai wrote for a `long` request. Fields pi-ai left out stay
 * out: it knows which endpoints and sign-ins refuse them.
 * @param payload - pi-ai's request-owned payload for any wire API; changed in place.
 * @param lifetime - the value to write.
 */
export function writeCacheLifetime(payload: unknown, lifetime: string): void {
  if (!isRecord(payload)) return
  if (isRecord(payload.prompt_cache_options)) payload.prompt_cache_options.ttl = lifetime
  if (typeof payload.prompt_cache_retention === 'string') payload.prompt_cache_retention = lifetime
  const messageBlocks = records(payload.messages).flatMap(message => records(message.content))
  for (const block of [...records(payload.system), ...records(payload.tools), ...messageBlocks]) {
    if (isRecord(block.cache_control)) block.cache_control.ttl = lifetime
    if (isRecord(block.cachePoint)) block.cachePoint.ttl = lifetime
  }
}
