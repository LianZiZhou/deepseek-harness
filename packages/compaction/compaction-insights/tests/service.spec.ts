/**
 * The service as the shipped bundle composes it: real Session logs on disk, the stored Session states beside them, and
 * the real Loader. A restart is a new Context over the same directories.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { CompactAt, CompactionBalance } from '@deepseek-ai/dsh-compaction'
import LlmRuntime, { LlmAdapter, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, type SessionHeader } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
// Type-only: the persistence service's Context merge.
import type {} from '@deepseek-ai/dsh-session-persistence'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionProjectionCache from '@deepseek-ai/dsh-session-projection-cache'
import SqliteSessionQueryEngine from '@deepseek-ai/dsh-session-query-sqlite'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import CompactionInsightsService, { type Config } from '@deepseek-ai/dsh-compaction-insights'
import { requestHistoryDefinition } from '../src/history.ts'
import { header, Log, ROUTE } from './log.ts'

const DAY = 24 * 60 * 60_000
const NOW = Date.UTC(2026, 0, 31)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW }) })
afterEach(() => { vi.useRealTimers() })

/** Knows a model with a window of a million tokens, one too small for a shipped size, and one of unknown size. */
class ThreeModelAdapter extends LlmAdapter {
  override resolveModel(provider: string, id: string): Promise<LlmResolvedModelInfo> {
    const contextWindow = { [ROUTE.model]: 1_000_000, small: 64_000 }[id]
    if (id === 'no-window') return Promise.resolve({ provider, id, name: id })
    if (contextWindow === undefined) return Promise.reject(new Error(`unknown model ${id}`))
    return Promise.resolve({ provider, id, name: id, context: { contextWindow }, defaultMaxTokens: 32_000 })
  }

  async * stream(): AsyncIterable<StreamChunk> { throw new Error('unexpected request') }
}

/** Stands in for the preferences service with one global size. */
class PreferencesStub extends Service {
  constructor(ctx: Context) { super(ctx, 'compactionControl') }

  compactAt(): CompactAt { return { kind: 'percent', percent: 40 } }

  balance(): CompactionBalance { return { keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true } }
}

async function directory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-compaction-insights-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Boot the service over a directory; `stop` ends it as a restart does. */
async function boot(root: string, config: Partial<Config> = {}, options: { preferences?: boolean } = {}) {
  await writeFile(join(root, 'cordis.yml'), `
- name: '@deepseek-ai/dsh-typert-registry'
- name: '@deepseek-ai/dsh-llm'
- name: '@deepseek-ai/dsh-session-store'
- name: '@deepseek-ai/dsh-session-persistence-jsonl'
  config: { root: ${JSON.stringify(join(root, 'sessions'))}, compression: none }
- name: '@deepseek-ai/dsh-session-data-persisted'
- name: '@deepseek-ai/dsh-session-query-sqlite'
  config: { path: ':memory:', openAt: never }
- name: '@deepseek-ai/dsh-session-projection'
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config: { root: ${JSON.stringify(join(root, 'storages'))} }
- name: '@deepseek-ai/dsh-storage-domain'
  config: { backend: json }
- name: '@deepseek-ai/dsh-session-projection-cache'
  config: { writeEveryEvents: 200, writeIntervalMs: 5000 }
${options.preferences === true ? '- name: test-preferences' : ''}
- id: compaction-insights
  name: '@deepseek-ai/dsh-compaction-insights'
  config: ${JSON.stringify(config)}
`)
  const ctx = new Context()
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@deepseek-ai/dsh-llm', LlmRuntime],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlSessionPersistence],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionDataService],
    ['@deepseek-ai/dsh-session-query-sqlite', SqliteSessionQueryEngine],
    ['@deepseek-ai/dsh-session-projection', SessionProjectionRegistry],
    ['@deepseek-ai/dsh-storage', Storage],
    ['@deepseek-ai/dsh-storage-json', StorageJson],
    ['@deepseek-ai/dsh-storage-domain', StorageDomain],
    ['@deepseek-ai/dsh-session-projection-cache', SessionProjectionCache],
    ['@deepseek-ai/dsh-compaction-insights', CompactionInsightsService],
    ['test-preferences', PreferencesStub],
  ])
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = { version: 'v2', import: (specifier: string) => Promise.resolve(modules.get(specifier)) } as never
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(root, 'cordis.yml')).href } })
  await ctx.loader.await()
  ctx.llm.registerAdapter([ROUTE.provider], new ThreeModelAdapter())
  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    await ctx.fiber.dispose()
  }
  onTestFinished(stop)
  return { ctx, insights: ctx.get('compactionInsights') as CompactionInsightsService, stop }
}

/** Store the log of a Session that is not open. */
async function store(ctx: Context, stored: SessionHeader, log: Log): Promise<void> {
  const handle = await ctx.sessionPersistence.create(stored, { inheritedEventCount: SessionLogOffset(0) })
  await handle.append(log.events)
  await handle.flush()
  await handle.close()
}

/** One turn of `count` requests that ends `age` before now. */
function requests(count: number, options: { growth?: number; route?: typeof ROUTE; age?: number } = {}): Log {
  const { growth = 4_000, route = ROUTE, age = 0 } = options
  return turn(count, (log, step) => log.answer(20_000 + (step - 1) * growth, { route, cached: 0 }), age)
}

function turn(count: number, answer: (log: Log, step: number) => void, age = 0): Log {
  const log = new Log(NOW - age - count * 1_000).push({ type: 'turn/start', data: { turn: 1 } }, 0)
  for (let step = 1; step <= count; step += 1) {
    log.push({ type: 'step/start', data: { turn: 1, step } }, 0)
    answer(log, step)
    log.push({ type: 'step/end', data: { turn: 1, step } }, 0)
  }
  return log.push({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }, 0)
}

/** Record requests in a Session that is open. */
async function record(ctx: Context, stored: SessionHeader, log: Log) {
  const data = await ctx.sessionData.create(stored)
  const session = Session.fromData(data, { mode: 'create', projections: [] })
  ctx.effect(function* () {
    yield ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    yield () => data.close()
  })
  for (const { type, data: payload, surfaceOp } of log.events) {
    session.append(type as 'assistant/message', payload as never, surfaceOp === undefined ? undefined as never : { surfaceOp })
  }
  return session
}

describe('compaction insights in the shipped composition', () => {
  it('keeps 49 requests to one model and a single request to another below the rating threshold', async () => {
    const { ctx, insights } = await boot(await directory())
    const other = { ...ROUTE, model: 'small' }
    const log = turn(50, (log, step) => {
      if (step <= 49) log.answer(20_000, { cached: 18_600 })
      else log.answer(30_000, { route: other, cached: 0 })
    })
    await store(ctx, header('mixed', { createdAt: NOW }), log)
    const { sessions, models } = await insights.refresh()
    expect(sessions).toBe(1)
    expect(models).toMatchObject([
      { ...ROUTE, sessions: 1, requests: 49, cachedShare: 0.93 },
      { ...other, sessions: 1, requests: 1, cachedShare: 0 },
    ])
    for (const model of models) {
      expect(model.score).toBeUndefined()
      expect(model.sizes).toBeUndefined()
    }
  })

  it('counts a returning model once per Session with only comparable growth and reported cache input', async () => {
    const root = await directory()
    const before = await boot(root)
    const other = { ...ROUTE, model: 'small' }
    const log = turn(4, (log, step) => {
      if (step === 1) log.answer(10_000)
      if (step === 2) log.answer(12_000, { cached: 10_000 })
      if (step === 3) log.answer(30_000, { route: other })
      if (step === 4) log.answer(50_000, { cached: 0 })
    })
    const session = await record(before.ctx, header('returning', { createdAt: NOW }), log)
    const live = await before.insights.refresh()
    expect(live.sessions).toBe(1)
    expect(live.models).toMatchObject([
      { ...ROUTE, sessions: 1, requests: 3, cachedShare: 10_000 / 62_000, growthTokens: 2_000 },
      { ...other, sessions: 1, requests: 1, startTokens: 30_000 },
    ])
    expect(live.models[1]?.cachedShare).toBeUndefined()
    await before.ctx.sessionProjectionCache.write(session)
    await before.stop()
    const after = await boot(root)
    expect(await after.insights.read()).toEqual(live)
  })

  it('selects each route by its own latest request instead of the last request of the Session', async () => {
    const { ctx, insights } = await boot(await directory(), { historyDays: 1 })
    const other = { ...ROUTE, model: 'small' }
    const log = turn(2, (log, step) => log.answer(10_000, { route: step === 1 ? ROUTE : other }))
    await store(ctx, header('dated', { createdAt: NOW - 2_000 }), log)
    expect((await insights.refresh()).models).toHaveLength(2)
    vi.setSystemTime(NOW + DAY)
    expect(await insights.refresh()).toMatchObject({ sessions: 1, models: [{ ...other, requests: 1 }] })
  })

  it('rebuilds version-one checkpoints from the log instead of using their totals', async () => {
    const root = await directory()
    const before = await boot(root)
    const stored = header('legacy', { createdAt: NOW })
    const entry = [...before.ctx.loader.entries()].find(({ options }) => options.id === 'compaction-insights')
    await entry?.fiber?.dispose()
    // 即使旧值能通过新结构的校验，旧版计数口径也不能复用。
    await before.ctx.sessionProjections.register({ ...requestHistoryDefinition, stateVersion: 1, apply: state => state })
    const other = { ...ROUTE, model: 'small' }
    const log = turn(3, (log, step) => log.answer(10_000, { route: step === 2 ? other : ROUTE }))
    const session = await record(before.ctx, stored, log)
    await before.ctx.sessionProjectionCache.write(session)
    await before.stop()

    const after = await boot(root)
    const rows = after.ctx.sessionProjectionCache.checkpointRowsForHeader(stored)
    expect(rows?.[requestHistoryDefinition.key]?.ver).toBe(1)
    expect(await after.insights.read()).toMatchObject({ sessions: 0, unreadSessions: 1, models: [] })
    expect(await after.insights.refresh()).toMatchObject({
      sessions: 1, unreadSessions: 0, models: [{ ...ROUTE, requests: 2 }, { ...other, requests: 1 }],
    })
  })

  it('reads older logs only on refresh, newest first and no more than configured', async () => {
    const { ctx, insights } = await boot(await directory(), { backfillSessions: 2 })
    for (const [id, age] of [['oldest', 3], ['middle', 2], ['newest', 1]] as const) {
      await store(ctx, header(id, { createdAt: NOW - age * DAY }), requests(30, { route: { ...ROUTE, model: id } }))
    }
    expect(await insights.read()).toEqual({ computedAt: NOW, historyDays: 30, minRequests: 50, sessions: 0, unreadSessions: 3, models: [] })
    const first = await insights.refresh()
    expect(first).toMatchObject({ sessions: 2, unreadSessions: 1 })
    expect(first.models.map(({ model }) => model).toSorted()).toEqual(['middle', 'newest'])
    expect(await insights.read()).toBe(first)
    expect(await insights.refresh()).toMatchObject({ sessions: 3, unreadSessions: 0 })
  })

  it('counts an open Session at once and keeps its counts over a restart without reading its log', async () => {
    const root = await directory()
    const before = await boot(root)
    const session = await record(before.ctx, header('open', { createdAt: NOW }), requests(60))
    const live = await before.insights.refresh()
    expect(live.models).toHaveLength(1)
    expect(live.models[0]).toMatchObject({
      ...ROUTE, sessions: 1, requests: 60, startTokens: 20_000, growthTokens: 4_000, contextWindow: 1_000_000,
    })
    expect(live.models[0]?.score?.parts.map(part => part.kind)).toEqual(['cache', 'start', 'pace', 'size'])
    // The cache stores a state shortly after each turn; wait for that write instead of the clock.
    await before.ctx.sessionProjectionCache.write(session)
    await before.stop()

    const after = await boot(root)
    const observe = vi.spyOn(after.ctx.sessionQuery, 'observeSession')
    expect(await after.insights.refresh()).toEqual(live)
    expect(observe).not.toHaveBeenCalled()
  })

  it('leaves out Sessions of subagents, side conversations, and another period', async () => {
    const { ctx, insights } = await boot(await directory(), { historyDays: 7 })
    await store(ctx, header('child', { createdAt: NOW, origin: 'subagent' }), requests(5))
    await store(ctx, header('side', { createdAt: NOW, origin: 'side' }), requests(5))
    await store(ctx, header('old', { createdAt: NOW - 8 * DAY }), requests(5, { age: 8 * DAY }))
    await store(ctx, header('empty', { createdAt: NOW }), new Log(NOW))
    await record(ctx, header('open', { createdAt: NOW - 9 * DAY }), requests(5))
    expect(await insights.refresh()).toMatchObject({ sessions: 1, unreadSessions: 0, models: [{ requests: 5 }] })
  })

  it('sorts models by requests and describes one that no adapter knows', async () => {
    const { ctx, insights } = await boot(await directory(), { minRequests: 10 })
    const gone = { provider: 'removed', model: 'gone' }
    await store(ctx, header('a', { createdAt: NOW }), requests(12))
    await store(ctx, header('b', { createdAt: NOW }), requests(20, { route: gone }))
    await store(ctx, header('c', { createdAt: NOW }), requests(15, { route: gone }))
    const { models } = await insights.refresh()
    expect(models.map(({ model, sessions, requests: count }) => [model, sessions, count])).toEqual([['gone', 2, 35], [ROUTE.model, 1, 12]])
    expect(models[0]?.contextWindow).toBeUndefined()
    expect(models[0]?.score).toBeUndefined()
    expect(models[1]?.sizes?.currentTokens).toBe(256_000)
  })

  it('takes the largest size as the one in use where the model has no shipped one, and needs a window to compare', async () => {
    const { ctx, insights } = await boot(await directory(), { minRequests: 20 })
    for (const model of ['small', 'no-window']) {
      await store(ctx, header(model, { createdAt: NOW }), requests(30, { growth: 200, route: { ...ROUTE, model } }))
    }
    const models = new Map((await insights.refresh()).models.map(insight => [insight.model, insight]))
    const { sizes } = models.get('small')!
    expect(sizes?.currentTokens).toBe(sizes?.compared.at(-1)?.tokens)
    expect(models.get('no-window')).toMatchObject({ requests: 30 })
    expect(models.get('no-window')).not.toHaveProperty('contextWindow')
  })

  it('leaves out Sessions without a request and forgets those that were deleted', async () => {
    const root = await directory()
    const { ctx, insights } = await boot(root)
    await store(ctx, header('empty', { createdAt: NOW }), requests(0))
    await store(ctx, header('deleted', { createdAt: NOW }), requests(5))
    expect(await insights.refresh()).toMatchObject({ sessions: 1, unreadSessions: 0 })
    await rm(join(root, 'sessions'), { recursive: true })
    expect(await insights.refresh()).toMatchObject({ sessions: 0, unreadSessions: 0, models: [] })
  })

  it('compares the size that the user chose', async () => {
    const root = await directory()
    const { ctx, insights } = await boot(root, { minRequests: 10 }, { preferences: true })
    await store(ctx, header('a', { createdAt: NOW }), requests(200))
    const [model] = (await insights.refresh()).models
    expect(model?.sizes?.currentTokens).toBe(400_000)
    expect(model?.sizes?.betterTokens).toBeLessThanOrEqual(256_000)
  })

  it('skips a damaged log and does not read it again', async () => {
    const { ctx, insights } = await boot(await directory())
    for (const [age, id] of ['newer', 'damaged', 'older'].entries()) {
      await store(ctx, header(id, { createdAt: NOW - age * 1_000 }), requests(5))
    }
    const { sessionQuery } = ctx
    const observe = sessionQuery.observeSession.bind(sessionQuery)
    const spy = vi.spyOn(sessionQuery, 'observeSession').mockImplementation((id, options) =>
      id === 'damaged' ? Promise.reject(new Error('damaged')) : observe(id, options))
    expect(await insights.refresh()).toMatchObject({ sessions: 2, unreadSessions: 0 })
    expect(spy.mock.calls.map(([id]) => id)).toEqual(['newer', 'damaged', 'older'])
    await insights.refresh()
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it('refreshes by the clock and shares a running calculation', async () => {
    const { ctx, insights } = await boot(await directory(), { refreshMinutes: 10 })
    await store(ctx, header('a', { createdAt: NOW }), requests(5))
    expect((await insights.read()).sessions).toBe(0)
    vi.advanceTimersByTime(10 * 60_000)
    const running = insights.refresh()
    expect(insights.refresh()).toBe(running)
    expect((await running).sessions).toBe(1)
    expect((await insights.read()).computedAt).toBe(NOW + 10 * 60_000)
  })

  it('reports a failed background refresh and keeps the last figures', async () => {
    const { ctx, insights } = await boot(await directory(), { refreshMinutes: 10 })
    const last = await insights.read()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const list = vi.spyOn(ctx.sessionQuery, 'listSessions').mockRejectedValue(new Error('no listing'))
    vi.advanceTimersByTime(10 * 60_000)
    await vi.waitFor(() => { expect(list).toHaveBeenCalled() })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalled() })
    expect(await insights.read()).toBe(last)
  })

  it('reports nothing when the plugin ends during a background refresh', async () => {
    const { ctx, stop } = await boot(await directory(), { refreshMinutes: 10 })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const listing = Promise.withResolvers<never>()
    const list = vi.spyOn(ctx.sessionQuery, 'listSessions').mockReturnValue(listing.promise)
    vi.advanceTimersByTime(10 * 60_000)
    await vi.waitFor(() => { expect(list).toHaveBeenCalled() })
    const stopped = stop()
    listing.reject(new Error('closed'))
    await stopped
    await Promise.resolve()
    expect(warn).not.toHaveBeenCalled()
  })

  it('stops its timer, its calculation, and its Session state with the plugin', async () => {
    const { ctx, insights } = await boot(await directory())
    await store(ctx, header('a', { createdAt: NOW }), requests(5))
    const running = expect(insights.refresh()).rejects.toThrow()
    const entry = [...ctx.loader.entries()].find(({ options }) => options.id === 'compaction-insights')
    await entry?.fiber?.dispose()
    await running
    expect(vi.getTimerCount()).toBe(0)
    expect(ctx.get('compactionInsights')).toBeUndefined()
    // The key is free again, also for another version of the state.
    await expect(ctx.sessionProjections.register({ ...requestHistoryDefinition, stateVersion: 1 })).resolves.toBeDefined()
  })
})
