// @vitest-environment jsdom
/** The user's own figures: when the page asks for them, what it shows, and the size it stages. */

import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionInsights, InsightSizes, ModelInsight } from '@deepseek-ai/dsh-compaction-insights/types'
import { partFigure, scoreLevel, scoreTip, updatedText } from '../src/client/settings/usage/score.ts'
import { UsageReader } from '../src/client/settings/usage/usage-reader.ts'
import { t } from './settings-harness.client.ts'
import { renderPage } from './settings-page-harness.client.tsx'

afterEach(cleanup)

const SIZES: InsightSizes = {
  compared: [
    { tokens: 100_000, cost: 0.65, summaries: 9 },
    { tokens: 140_000, cost: 0.7, summaries: 5 },
    { tokens: 256_000, cost: 1, summaries: 2 },
    { tokens: 380_000, cost: 2.6, summaries: 1 },
  ],
  currentTokens: 256_000,
  roomyTokens: 140_000,
  betterTokens: 140_000,
}

const USED: ModelInsight = {
  provider: 'openai', model: 'gpt-5.6', sessions: 12, requests: 840, contextWindow: 1_000_000,
  cachedShare: 0.62, startTokens: 24_000, growthTokens: 3_400,
  compactions: { count: 7, beforeTokens: 251_000, afterTokens: 41_000, waitMs: 18_400 },
  score: {
    total: 54,
    parts: [
      { kind: 'cache', points: 9, max: 35 }, { kind: 'start', points: 25, max: 25 },
      { kind: 'pace', points: 20, max: 20 }, { kind: 'size', points: 0, max: 20 },
    ],
  },
  sizes: SIZES,
}

const FEW: ModelInsight = {
  provider: 'local/ollama', model: 'qwen3:8b', sessions: 1, requests: 12, contextWindow: 32_000, growthTokens: 900, compactions: { count: 0 },
}

function insights(models: readonly ModelInsight[], more: Partial<CompactionInsights> = {}): CompactionInsights {
  return { computedAt: Date.now(), historyDays: 30, minRequests: 50, sessions: 13, unreadSessions: 0, models, ...more }
}

const ok = (value: CompactionInsights): object => ({ ok: true, value })
const failure = { ok: false, error: new RemoteError('compaction-control/models-unavailable', 'down', { provider: 'openai' }) }

/** Serve the figures and render the page. */
async function show(models: readonly ModelInsight[], options: Parameters<typeof renderPage>[0] = {}) {
  const read = vi.fn(() => Promise.resolve(ok(insights(models))))
  const refresh = vi.fn(() => Promise.resolve(ok(insights(models))))
  const page = renderPage({ ...options, usage: { read, refresh } })
  const card = await screen.findByRole('group', { name: t('usage.score') })
  await waitFor(() => { expect(within(card).getByRole('status').textContent).toBe('Updated just now') })
  return { ...page, read, refresh, card: within(card) }
}

describe('UsageReader', () => {
  function reader(read: () => Promise<object>, refresh: () => Promise<object> = read) {
    const ctx = new Context()
    void new TestRemote(ctx, { compactionInsights: { read, refresh } })
    return new UsageReader(ctx)
  }

  it('shows the figures at once and lets the Host count older Sessions once', async () => {
    const first = insights([], { unreadSessions: 3 })
    const second = insights([USED], { unreadSessions: 1 })
    const refresh = vi.fn(() => Promise.resolve(ok(second)))
    const usage = reader(() => Promise.resolve(ok(first)), refresh)
    const seen: (CompactionInsights | undefined)[] = []
    usage.store.subscribe(() => { seen.push(usage.store.getSnapshot().insights) })
    usage.ensure()
    expect(usage.store.getSnapshot()).toEqual({ busy: true, failed: false })
    await vi.waitFor(() => { expect(usage.store.getSnapshot()).toEqual({ busy: false, failed: false, insights: second }) })
    expect(seen).toContain(first)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('keeps the last figures after a failure', async () => {
    const figures = insights([USED])
    const refresh = vi.fn(() => Promise.resolve(failure as object))
    const usage = reader(() => Promise.resolve(ok(figures)), refresh)
    usage.invalidate()
    expect(refresh).not.toHaveBeenCalled()
    usage.ensure()
    await vi.waitFor(() => { expect(usage.store.getSnapshot().insights).toBe(figures) })
    usage.invalidate()
    await vi.waitFor(() => { expect(usage.store.getSnapshot()).toEqual({ busy: false, failed: true, insights: figures }) })
  })

  it('drops the answer of a request that a later one or the end of the page replaced', async () => {
    const slow = Promise.withResolvers<object>()
    const figures = insights([USED])
    const usage = reader(() => slow.promise, () => Promise.resolve(ok(figures)))
    usage.ensure()
    usage.update()
    await vi.waitFor(() => { expect(usage.store.getSnapshot().insights).toBe(figures) })
    slow.resolve(ok(insights([])))
    await slow.promise
    expect(usage.store.getSnapshot().insights).toBe(figures)
    usage.update()
    usage.dispose()
    await Promise.resolve()
    expect(usage.store.getSnapshot().busy).toBe(true)
  })

  it('asks for nothing on a Host that does not compute them', () => {
    const ctx = new Context()
    void new TestRemote(ctx, {})
    const usage = new UsageReader(ctx)
    usage.ensure()
    expect(usage.store.getSnapshot()).toEqual({ busy: false, failed: false })
  })
})

describe('score words', () => {
  it('names three levels', () => {
    expect([80, 79, 60, 59].map(total => scoreLevel(t, total))).toEqual(['Good', 'Fair', 'Fair', 'Low'])
  })

  it('advises on the lowest part, but not on the size, which has a button', () => {
    const part = (kind: 'cache' | 'start' | 'pace' | 'size', points: number) => ({ kind, points, max: 20 })
    expect(scoreTip(t, [part('cache', 11), part('pace', 4), part('size', 0)])).toMatch(/^The context grows fast/)
    expect(scoreTip(t, [part('start', 11)])).toMatch(/^The first request is large/)
    expect(scoreTip(t, [part('cache', 12), part('size', 0)])).toBeUndefined()
  })

  it('states the figure behind each part', () => {
    const figure = (insight: ModelInsight) => (['cache', 'start', 'pace', 'size'] as const).map(kind => partFigure(t, kind, insight))
    expect(figure(USED)).toEqual([
      '62% of the input came from the cache', 'About 24K in the first request', 'About 3K more with each request', t('usage.size.figure', { size: '140K' }),
    ])
    expect(partFigure(t, 'size', FEW)).toBe(t('usage.fine'))
    expect((['cache', 'start'] as const).map(kind => partFigure(t, kind, FEW))).toEqual([
      '0% of the input came from the cache', 'About 0 in the first request',
    ])
  })

  it('says when the figures were computed', () => {
    const minute = 60_000
    expect([0, 5, 130, 40 * 24 * 60].map(age => updatedText(t, 0, age * minute))).toEqual([
      'Updated just now', 'Updated 5 min ago', 'Updated 2 h ago', 'Updated 40 d ago',
    ])
  })
})

describe('usage section', () => {
  it('shows nothing on a Host that does not compute the figures', () => {
    renderPage()
    expect(screen.queryByText(t('usage.heading'))).toBeNull()
  })

  it('shows the score, its parts, and what compactions did', async () => {
    const { card } = await show([USED])
    expect(screen.getByText(/conversations of the last 30 days/)).toBeTruthy()
    expect(card.getByText('54')).toBeTruthy()
    expect(card.getByText(t('usage.level.low'))).toBeTruthy()
    expect(card.getAllByRole('meter').map(meter => [meter.getAttribute('aria-label'), meter.getAttribute('aria-valuenow')])).toEqual([
      ['Cache hits', '9'], ['Starting size', '25'], ['Growth', '20'], [t('usage.size'), '0'],
    ])
    expect(card.getByText(t('usage.cache.tip'))).toBeTruthy()
    expect(card.getByText('From 12 conversations')).toBeTruthy()
    expect(card.getByText('From 251K to 41K in 18 s on average')).toBeTruthy()
    expect(card.getByText('GPT-5.6')).toBeTruthy()
    expect(card.queryByRole('button', { name: /Model shown/ })).toBeNull()
  })

  it('stages the better size for this model alone', async () => {
    const { card, form } = await show([USED])
    const better = card.getByText(/^With a threshold of 140K, /).textContent
    expect(better).toContain('the estimated cost is about 30% lower. Summaries in these conversations: 5 instead of ')
    expect(card.getByText(t('usage.best', { size: '140K' }))).toBeTruthy()
    expect(card.getByText(t('usage.curve.room', { size: '140K', count: 20 }))).toBeTruthy()
    const use = card.getByRole('button', { name: t('advice.useFor', { size: '140K', name: 'GPT-5.6' }) })
    use.focus()
    fireEvent.click(use)
    expect(use.textContent).toBe(t('advice.used', { size: '140K' }))
    expect(use.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(use)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(form.value().providers).toEqual({ openai: { models: { 'gpt-5.6': '140k' } } })
  })

  it('spells a size that is not a round number in full', async () => {
    const compared = [
      { tokens: 80_000, cost: 0.99, summaries: 4 }, { tokens: 90_154, cost: 0.9, summaries: 3 }, { tokens: 110_000, cost: 1, summaries: 2 },
    ]
    const sizes = { compared, currentTokens: 110_000, roomyTokens: 90_154, betterTokens: 90_154 }
    const { card, form } = await show([{ ...USED, sizes }])
    fireEvent.click(card.getByRole('button', { name: t('advice.useFor', { size: '90K', name: 'GPT-5.6' }) }))
    expect(card.getByText(t('advice.used', { size: '90K' }))).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
    expect(form.value().providers).toEqual({ openai: { models: { 'gpt-5.6': '90154' } } })
  })

  it('reads the nearest size under the pointer', async () => {
    const { card } = await show([USED])
    const plot = card.getByRole('img', { name: t('usage.curve.alt', { from: '100K', to: '380K', size: '256K' }) })
    plot.getBoundingClientRect = () => ({ left: 0, width: 280 }) as DOMRect
    fireEvent.pointerMove(plot, { clientX: 45 })
    expect(card.getByText('Estimated cost: about 30% lower · summaries: 5')).toBeTruthy()
    fireEvent.pointerMove(plot, { clientX: 900 })
    expect(card.getByText('Estimated cost: about 160% higher · summaries: 1')).toBeTruthy()
    fireEvent.pointerLeave(plot)
    expect(card.queryByText(/summaries: 1$/)).toBeNull()
  })

  it('says when the size in use is fine, and draws no line through two sizes', async () => {
    const { betterTokens: _better, ...sizes } = SIZES
    const { card } = await show([{ ...USED, sizes: { ...sizes, compared: SIZES.compared.slice(1, 3) } }])
    expect(card.getByText(t('usage.better.none'))).toBeTruthy()
    expect(card.queryByRole('img')).toBeNull()
    expect(card.queryByRole('button', { name: /^Set to / })).toBeNull()
  })

  it('suggests nothing when every compared size compacts too often', async () => {
    const { betterTokens: _better, roomyTokens: _roomy, ...sizes } = SIZES
    const { card } = await show([{ ...USED, sizes }])
    expect(card.getByText(t('usage.better.crowded', { count: 20 }))).toBeTruthy()
    expect(card.queryByText(/is the smallest that keeps/)).toBeNull()
    expect(card.queryByText(/^Lower cost: /)).toBeNull()
    expect(card.queryByRole('button', { name: /^Set to / })).toBeNull()
    expect(card.getByRole('img', { name: /^Estimated cost for thresholds from 100K to 380K/ })).toBeTruthy()
  })

  it('marks only the size in use when no other is better, and gives no advice on a full score', async () => {
    const { betterTokens: _better, ...sizes } = SIZES
    const parts = USED.score!.parts.map(part => ({ ...part, points: part.max }))
    const { card, view } = await show([{ ...USED, sizes, score: { total: 100, parts } }])
    expect(card.getByText(t('usage.now', { size: '256K' }))).toBeTruthy()
    expect(card.queryByText(/^Lower cost: /)).toBeNull()
    expect([...view.container.querySelectorAll('[data-mark]')].map(mark => mark.getAttribute('data-mark'))).toEqual(['now'])
    expect(card.queryByText(/^The first request is large|grows fast|^Switching models/)).toBeNull()
  })

  it.each([[140_000, 'right'], [256_000, 'left']] as const)('labels the cost of a size of %s on the %s, away from its mark', async (currentTokens, side) => {
    const { betterTokens: _better, ...sizes } = SIZES
    const { card } = await show([{ ...USED, sizes: { ...sizes, currentTokens } }])
    expect(card.getByText(t('usage.curve.reference')).getAttribute('data-side')).toBe(side)
  })

  it('draws no curve without a compared size', async () => {
    const { card } = await show([{ ...USED, sizes: { compared: [], currentTokens: 0, roomyTokens: 0 } }])
    expect(card.queryByRole('img')).toBeNull()
  })

  it('switches between models and says why one has no score', async () => {
    const { contextWindow: _window, ...gone } = { ...FEW, model: 'gone', requests: 900 }
    const { card } = await show([USED, FEW, gone])
    fireEvent.click(card.getByRole('button', { name: 'Model shown: GPT-5.6 · OpenAI' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Qwen3 8B · Ollama' }))
    expect(card.getByText('12 requests so far; a score needs 50')).toBeTruthy()
    expect(card.queryAllByRole('meter')).toHaveLength(0)
    fireEvent.click(card.getByRole('button', { name: 'Model shown: Qwen3 8B · Ollama' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'gone · Ollama' }))
    expect(card.getByText(t('usage.unknown'))).toBeTruthy()
  })

  it.each([
    [{ count: 2, beforeTokens: 90_000, afterTokens: 20_000 }, 'From 90K to 20K on average'],
    [{ count: 2, waitMs: 200 }, '1 s on average'],
  ])('states what compactions recorded: %o', async (compactions, text) => {
    const { card } = await show([{ ...USED, compactions }])
    expect(card.getByText(text)).toBeTruthy()
  })

  it('computes again on request, and says when that failed', async () => {
    const { card, refresh } = await show([])
    expect(card.getByText(t('usage.empty'))).toBeTruthy()
    refresh.mockResolvedValueOnce(failure)
    fireEvent.click(card.getByRole('button', { name: 'Recalculate' }))
    expect(card.getByRole('status').textContent).toBe('Calculating…')
    await waitFor(() => { expect(card.getByRole('status').textContent).toBe(t('usage.failed')) })
  })
})
