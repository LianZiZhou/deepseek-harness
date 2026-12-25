/** A configured cache lifetime reaches the request fields each model takes, and the directory lists those lifetimes. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Api, Model } from '@earendil-works/pi-ai'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LlmPromptCacheGroup } from '@deepseek-ai/dsh-llm'
import * as PiAi from '../src/index.ts'
import { catalogModels, catalogProviderIds } from '../src/catalog.ts'
import { modelPromptCache, promptCacheGroups, promptCacheInfo, promptCacheRequest, writeCacheLifetime } from '../src/prompt-cache.ts'
import { assemble } from './assemble.ts'
import { anthropicTextEvents, closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(async () => {
  await closeMockServers()
  vi.unstubAllEnvs()
})

const TOOL = { name: 'read', description: 'Read a file.', parameters: { type: 'object', properties: { cache_control: { type: 'object' } } } }

/** The request body one route sends for one configured lifetime. */
async function requestBody(
  provider: string, model: string, profile: Omit<PiAi.PiAiProviderProfile, 'cacheRetention'>, cacheRetention: PiAi.PiAiProviderProfile['cacheRetention'],
): Promise<Record<string, unknown>> {
  const events = profile.api === 'anthropic-messages' || provider === 'anthropic' ? anthropicTextEvents : textEvents
  const server = await mockServer([{ events }])
  vi.stubEnv('PI_CACHE_KEY', 'fixture-key')
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PiAi, {
    providers: { [provider]: { ...profile, apiKeyEnv: 'PI_CACHE_KEY', baseURL: server.url, ...cacheRetention === undefined ? {} : { cacheRetention } } },
  })
  await assemble(ctx, {
    provider, model, system: 'Be brief.', tools: [TOOL], sessionId: brandString<SessionId>('cache-session'),
    messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
  })
  return server.requests[0] as Record<string, unknown>
}

/** Every distinct `cache_control` value outside tool schemas. */
function markers(body: Record<string, unknown>): unknown[] {
  const messages = (body['messages'] as { content: unknown }[]).flatMap(message => Array.isArray(message.content) ? message.content as unknown[] : [])
  const blocks = [...body['system'] as unknown[] ?? [], ...body['tools'] as unknown[], ...messages] as { cache_control?: unknown }[]
  const found = blocks.flatMap(block => block.cache_control === undefined ? [] : [JSON.stringify(block.cache_control)])
  return [...new Set(found)].map((text): unknown => JSON.parse(text))
}

function catalogModel(provider: string, id: string): Model<Api> {
  const model = catalogModels(provider).get(id)
  if (model === undefined) throw new Error(`the installed catalog has no ${provider}/${id}`)
  return model
}

it.each([
  [undefined, [{ type: 'ephemeral' }]],
  ['none', []],
  ['short', [{ type: 'ephemeral' }]],
  ['long', [{ type: 'ephemeral', ttl: '1h' }]],
  ['45m', [{ type: 'ephemeral', ttl: '45m' }]],
] as const)('sends cacheRetention %s to Claude as cache_control %j', async (configured, expected) => {
  const body = await requestBody('anthropic', 'claude-opus-5', {}, configured)
  expect(markers(body)).toEqual(expected)
  expect(JSON.stringify(body['tools'])).toContain('"cache_control":{"type":"object"}')
})

it.each([
  [undefined, {}],
  ['none', { prompt_cache_options: { mode: 'explicit' } }],
  ['long', { prompt_cache_options: { ttl: '12h' } }],
  ['2h', { prompt_cache_options: { ttl: '2h' } }],
] as const)('sends cacheRetention %s to a current OpenAI model as %j', async (configured, expected) => {
  const body = await requestBody('openai', 'gpt-5.6-sol', {}, configured)
  expect({ prompt_cache_options: body['prompt_cache_options'], prompt_cache_retention: body['prompt_cache_retention'] }).toEqual(expected)
})

it('leaves an OpenAI model with one lifetime at that lifetime when a custom one is configured', async () => {
  const body = await requestBody('openai', 'gpt-5.1', {}, '2h')
  expect(body).not.toHaveProperty('prompt_cache_retention')
  expect(body).not.toHaveProperty('prompt_cache_options')
})

it('sends a gateway the fields its model takes', async () => {
  const gateway = { api: 'openai-responses', models: [{ id: 'openai/gpt-5.6-sol' }, { id: 'house-model' }] }
  expect(await requestBody('relay', 'openai/gpt-5.6-sol', gateway, 'long')).toMatchObject({ prompt_cache_options: { ttl: '12h' } })
  expect(await requestBody('relay', 'openai/gpt-5.6-sol', gateway, 'none')).toMatchObject({ prompt_cache_options: { mode: 'explicit' } })
  expect(await requestBody('relay', 'house-model', gateway, '90m')).toMatchObject({ prompt_cache_retention: '90m' })
  const claude = await requestBody('relay', 'house-claude', { api: 'anthropic-messages', models: [{ id: 'house-claude' }] }, '2d')
  expect(markers(claude)).toEqual([{ type: 'ephemeral', ttl: '2d' }])
})

it('writes a Bedrock cache point lifetime and ignores payloads without cache fields', () => {
  const bedrock = { system: [{ text: 'a' }, { cachePoint: { type: 'default', ttl: '1h' } }], messages: [{ role: 'user', content: [{ cachePoint: { type: 'default', ttl: '1h' } }] }] }
  writeCacheLifetime(bedrock, '5m')
  expect(bedrock.system[1]).toEqual({ cachePoint: { type: 'default', ttl: '5m' } })
  expect(bedrock.messages[0]?.content).toEqual([{ cachePoint: { type: 'default', ttl: '5m' } }])
  const plain = { contents: [{ parts: [{ text: 'hi' }] }], messages: 'none', system: null }
  writeCacheLifetime(plain, '5m')
  expect(plain).toEqual({ contents: [{ parts: [{ text: 'hi' }] }], messages: 'none', system: null })
  expect(() => { writeCacheLifetime('text', '5m') }).not.toThrow()
})

it.each(['1.5h', '0m', '-5m', '5', '5 m', 'forever'])('rejects cacheRetention %s when configuration loads', (value) => {
  expect(() => PiAi.Config({ providers: { anthropic: { cacheRetention: value as '5m' } } })).toThrow()
})

it.each([
  ['anthropic', 'claude-opus-5', { family: 'claude', standard: { duration: '5m', writeCost: 1.25 }, extended: { duration: '1h', writeCost: 2 }, custom: true, optional: true }],
  ['openai', 'gpt-5.6-sol', { family: 'gpt', standard: { duration: '30m', writeCost: 1.25 }, extended: { duration: '12h', writeCost: 2.5 }, custom: true, optional: true }],
  ['openai', 'gpt-5.1', { family: 'gpt-fixed', standard: { duration: '24h' }, custom: false, optional: false }],
  ['deepseek', 'deepseek-flash', { family: 'other', custom: false, optional: false }],
] as const)('describes the prompt cache of %s/%s', (provider, model, expected) => {
  expect(modelPromptCache(catalogModel(provider, model))).toEqual(expected)
})

it('keeps the default of a model that takes no custom lifetime', () => {
  const radius = [...catalogModels('radius').values()].find(model => model.promptCache !== undefined)
  if (radius === undefined) throw new Error('the installed catalog has no Radius model with a prompt cache')
  expect(modelPromptCache(radius)).toMatchObject({ family: 'claude', custom: false, optional: true })
  expect(promptCacheRequest('45m', radius)).toEqual({})
  expect(promptCacheRequest('long', radius)).toEqual({ cacheRetention: 'long', lifetime: '1h' })
  expect(promptCacheRequest('long', catalogModel('deepseek', 'deepseek-flash'))).toEqual({ cacheRetention: 'long' })
})

it('groups every catalog route by lifetime, models with a choice first', () => {
  const groups = new Map(catalogProviderIds().map(id => [id, promptCacheGroups(catalogModels(id).values())]))
  const summary = (provider: string): string[] => (groups.get(provider) ?? []).map((group: LlmPromptCacheGroup) =>
    [group.family, group.standard?.duration, group.extended?.duration].join(' ').trim())
  expect(summary('anthropic')).toEqual(['claude 5m 1h'])
  expect(summary('openai')).toEqual(['gpt 30m 12h', 'gpt-fixed 24h'])
  expect(summary('openrouter')).toEqual(['claude 5m 1h', 'other'])
  expect(summary('amazon-bedrock')).toEqual(['claude 5m 1h', 'other'])
  expect(summary('google')).toEqual(['other'])
  expect(summary('fireworks')).toEqual(['other'])
  for (const [id, group] of groups) {
    expect(group.reduce((total, entry) => total + entry.models, 0), id).toBe(catalogModels(id).size)
  }
})

it('describes the prompt cache of a gateway by its protocol and its model names', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const route = (api: string, ids: string[], compat?: PiAi.PiAiCompatProfile): PiAi.PiAiProviderProfile =>
    ({ api, baseURL: 'http://127.0.0.1:9/v1', models: ids.map(id => ({ id })), ...compat === undefined ? {} : { compat } })
  await ctx.plugin(PiAi, {
    providers: {
      'relay-anthropic': route('anthropic-messages', ['claude-opus-5', 'house']),
      'relay-chat': route('openai-completions', ['gpt-5.6-sol', 'gpt-5.1', 'house']),
      'relay-responses': route('openai-responses', ['gpt-5.6-sol', 'gpt-5.1', 'house']),
      'relay-plain': route('openai-completions', ['house'], { supportsLongCacheRetention: false }),
      'relay-marked': route('openai-completions', ['house-claude'], { cacheControlFormat: 'anthropic', supportsLongCacheRetention: false }),
    },
  })
  const groups = Object.fromEntries(ctx.llm.listConfigurableProviders().map(entry => [entry.provider, entry.promptCache]))
  const other = { family: 'other', models: 1, extended: { duration: '24h' }, custom: true, optional: false }
  expect(groups['relay-anthropic']?.map(group => [group.family, group.extended?.duration])).toEqual([['claude', '1h'], ['other', '1h']])
  expect(groups['relay-chat']).toEqual([
    other,
    { family: 'gpt-fixed', models: 1, standard: { duration: '30m', writeCost: 1.25 }, custom: false, optional: false },
    { family: 'gpt-fixed', models: 1, standard: { duration: '24h' }, custom: false, optional: false },
  ])
  expect(groups['relay-responses']?.map(group => group.family)).toEqual(['gpt', 'other', 'gpt-fixed'])
  expect(groups['relay-plain']).toEqual([{ family: 'other', models: 1, custom: false, optional: false }])
  expect(groups['relay-marked']).toEqual([{ family: 'claude', models: 1, standard: { duration: '5m', writeCost: 1.25 }, custom: false, optional: true }])
  expect(ctx.llm.listConfigurableProviders().find(entry => entry.provider === 'amazon-bedrock')?.catalogName).toBe('Amazon Bedrock')
})

it('states the lifetime that a preference gives each model', () => {
  const adaptive = [...catalogModels('anthropic').values()].find(({ compat }) => (compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking === true)
  if (adaptive === undefined) throw new Error('the catalog lists no Claude model with adaptive thinking')
  expect(promptCacheInfo(undefined, adaptive)).toEqual({ kind: 'timed', duration: '5m', writeCost: 1.25 })
  expect(promptCacheInfo('long', adaptive)).toEqual({ kind: 'timed', duration: '1h', writeCost: 2 })
  expect(promptCacheInfo('45m', adaptive)).toEqual({ kind: 'timed', duration: '45m', writeCost: 2 })
  expect(promptCacheInfo('none', adaptive)).toEqual({ kind: 'off' })
  // The budget of its reasoning follows the output cap, so a shorter repeat misses the cache.
  expect(promptCacheInfo('short', { ...adaptive, compat: {} })).toMatchObject({ reasoningBudget: true })
  const [vendorManaged] = catalogModels('deepseek').values()
  expect(promptCacheInfo(undefined, vendorManaged!)).toBeUndefined()
})
