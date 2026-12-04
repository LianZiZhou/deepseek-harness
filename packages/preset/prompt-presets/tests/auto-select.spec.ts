import { afterEach, describe, expect, it, vi } from 'vitest'
import { autoSelectedPreset, modelPatternMatches, modelRouteMatches } from '@deepseek-ai/dsh-prompt-presets'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import type { Session } from '@deepseek-ai/dsh-session'
import { cleanup, harness } from './harness.ts'

afterEach(cleanup)

const PRESETS: Record<string, PromptPreset> = {
  reasoner: {
    name: 'Reasoner',
    rules: [{ kind: 'append', text: 'THINK.' }],
    autoSelect: { models: ['deepseek-reasoner*'], scopes: ['main'] },
  },
  worker: {
    name: 'Worker',
    rules: [{ kind: 'append', text: 'WORK.' }],
    autoSelect: { models: ['deepseek-*'], scopes: ['subagent'] },
  },
  everywhere: {
    name: 'Everywhere',
    rules: [{ kind: 'append', text: 'CHAT.' }],
    autoSelect: { models: ['*chat*'], scopes: ['main', 'subagent'] },
  },
  manual: { name: 'Manual', rules: [{ kind: 'append', text: 'BY HAND.' }] },
  pinned: { name: 'Pinned', rules: [{ kind: 'append', text: 'PINNED.' }] },
}

/** Let the deferred model-change append run. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

/** Commit a model switch the way an agent's model handle records it. */
function switchModel(session: Session, model: string): void {
  session.append('model/selection', { provider: 'test', model })
}

describe('model patterns', () => {
  it('match the whole id, ignore case, and treat only `*` as a wildcard', () => {
    expect(modelPatternMatches('deepseek-chat', 'DeepSeek-Chat')).toBe(true)
    expect(modelPatternMatches('deepseek', 'deepseek-chat')).toBe(false)
    expect(modelPatternMatches('deepseek-*', 'deepseek-chat')).toBe(true)
    expect(modelPatternMatches('*-chat', 'deepseek-chat')).toBe(true)
    expect(modelPatternMatches('d*k-*t', 'deepseek-chat')).toBe(true)
    expect(modelPatternMatches('d*k-*x', 'deepseek-chat')).toBe(false)
    expect(modelPatternMatches('**', '')).toBe(true)
    expect(modelPatternMatches('a.c', 'abc')).toBe(false)
  })

  it('prefer the match with the most literal characters, then the lower id', () => {
    const presets: Record<string, PromptPreset> = {
      b: { name: 'B', rules: [], autoSelect: { models: ['deepseek-*'], scopes: ['main'] } },
      a: { name: 'A', rules: [], autoSelect: { models: ['deepseek-*'], scopes: ['main'] } },
      c: { name: 'C', rules: [], autoSelect: { models: ['x', 'deepseek-chat'], scopes: ['main'] } },
      d: { name: 'D', rules: [], autoSelect: { models: ['*', 'deepseek-*'], scopes: ['main'] } },
    }
    const route = (model: string) => ({ provider: 'test', model })
    expect(autoSelectedPreset(presets, route('deepseek-chat'), 'main')).toBe('c')
    expect(autoSelectedPreset(presets, route('deepseek-coder'), 'main')).toBe('a')
    expect(autoSelectedPreset(presets, route('deepseek-coder'), 'subagent')).toBeUndefined()
  })

  it('match the bare model id or the provider-qualified id', () => {
    const presets: Record<string, PromptPreset> = {
      provider: { name: 'Provider', rules: [], autoSelect: { models: ['magpie/*'], scopes: ['main'] } },
      exact: { name: 'Exact', rules: [], autoSelect: { models: ['magpie/kimi/k3.1-pro'], scopes: ['main'] } },
      family: { name: 'Family', rules: [], autoSelect: { models: ['kimi/*'], scopes: ['main'] } },
    }
    expect(modelRouteMatches('magpie/*', { provider: 'magpie', model: 'kimi/k3.1-pro' })).toBe(true)
    expect(modelRouteMatches('kimi/*', { provider: 'magpie', model: 'kimi/k3.1-pro' })).toBe(true)
    expect(modelRouteMatches('magpie/*', { provider: 'deepseek-account', model: 'deepseek-flash' })).toBe(false)
    expect(autoSelectedPreset(presets, { provider: 'magpie', model: 'kimi/k3.1-pro' }, 'main')).toBe('exact')
    expect(autoSelectedPreset(presets, { provider: 'other', model: 'kimi/k3' }, 'main')).toBe('family')
    expect(autoSelectedPreset(presets, { provider: 'magpie', model: 'deepseek-flash' }, 'main')).toBe('provider')
    expect(autoSelectedPreset(presets, { provider: 'other', model: 'deepseek-flash' }, 'main')).toBeUndefined()
  })
})

describe('automatic selection when an agent is created', () => {
  it('stamps the preset whose pattern and main scope match a top-level session', async () => {
    const bench = await harness({ presets: PRESETS, default: 'manual' })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    expect(bench.presetOf(agent.session)).toBe('reasoner')
  })

  it('stamps a subagent-scoped preset over the one the parent runs', async () => {
    const bench = await harness({ presets: PRESETS })
    const parent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent: parent, source: 'startup' })
    const child = bench.child(parent, undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent: child, source: 'startup' })

    expect(bench.presetOf(parent.session)).toBe('reasoner')
    expect(bench.presetOf(child.session)).toBe('worker')
  })

  it('applies a preset scoped to every agent to both kinds', async () => {
    const bench = await harness({ presets: PRESETS })
    const parent = bench.agent(undefined, 'deepseek-chat')
    const child = bench.child(parent, undefined, 'some-chat-model')
    await bench.ctx.parallel('agent/created', { agent: parent, source: 'startup' })
    await bench.ctx.parallel('agent/created', { agent: child, source: 'startup' })
    expect(bench.presetOf(parent.session)).toBe('everywhere')
    expect(bench.presetOf(child.session)).toBe('everywhere')
  })

  it('falls back to inheritance and then the default when nothing matches', async () => {
    const bench = await harness({ presets: PRESETS, default: 'manual' })
    const parent = bench.agent(undefined, 'other-model')
    await bench.ctx.parallel('agent/created', { agent: parent, source: 'startup' })
    const unrouted = bench.agent()
    await bench.ctx.parallel('agent/created', { agent: unrouted, source: 'startup' })

    expect(bench.presetOf(parent.session)).toBe('manual')
    expect(bench.presetOf(unrouted.session)).toBe('manual')
  })
})

describe('automatic selection when the model changes', () => {
  it('moves an automatic selection to the preset the new model selects', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })

    switchModel(agent.session, 'deepseek-chat')
    await settle()
    expect(bench.presetOf(agent.session)).toBe('everywhere')
  })

  it('falls back from an automatic preset to the default, or to none', async () => {
    const withDefault = await harness({ presets: PRESETS, default: 'manual' })
    const one = withDefault.agent(undefined, 'deepseek-reasoner')
    await withDefault.ctx.parallel('agent/created', { agent: one, source: 'startup' })
    switchModel(one.session, 'other-model')
    await settle()
    expect(withDefault.presetOf(one.session)).toBe('manual')

    const without = await harness({ presets: PRESETS })
    const two = without.agent(undefined, 'deepseek-reasoner')
    await without.ctx.parallel('agent/created', { agent: two, source: 'startup' })
    switchModel(two.session, 'other-model')
    await settle()
    expect(without.presetOf(two.session)).toBeNull()
  })

  it('replaces the default or no selection, but keeps a preset chosen by hand', async () => {
    const bench = await harness({ presets: PRESETS, default: 'manual' })
    const stamped = bench.agent('stamped', 'other-model')
    await bench.ctx.parallel('agent/created', { agent: stamped, source: 'startup' })
    const off = bench.agent('off', 'other-model')
    const chosen = bench.agent('chosen', 'other-model')
    await bench.store.select(chosen, 'pinned')

    for (const agent of [stamped, off, chosen]) switchModel(agent.session, 'deepseek-reasoner')
    await settle()

    expect(bench.presetOf(stamped.session)).toBe('reasoner')
    expect(bench.presetOf(off.session)).toBe('reasoner')
    expect(bench.presetOf(chosen.session)).toBe('pinned')
  })

  it('records nothing when the selection would not change', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    const before = Number(agent.session.seq)

    switchModel(agent.session, 'deepseek-reasoner-v2')
    await settle()
    expect(Number(agent.session.seq)).toBe(before + 1)
  })

  it('logs a failed re-selection and keeps the session running', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'other-model')
    const warn = vi.spyOn(bench.ctx.logger, 'warn').mockImplementation(() => {})
    switchModel(agent.session, 'deepseek-reasoner')
    vi.spyOn(agent.session, 'append').mockImplementation(() => { throw new Error('log is sealed') })
    await settle()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not follow the model change: log is sealed'))
  })
})

describe('storing an automatic selection', () => {
  it('round-trips through the roster', async () => {
    const bench = await harness()
    const autoSelect = { models: ['deepseek-*'], scopes: ['main', 'subagent'] as const }
    const row = await bench.store.create('auto', { name: 'Auto', rules: [], autoSelect })
    expect(row.autoSelect).toEqual(autoSelect)
    expect(bench.store.list().presets.find(entry => entry.promptPreset === 'auto')?.autoSelect).toEqual(autoSelect)

    const cleared = await bench.store.update('auto', { name: 'Auto', rules: [] })
    expect(cleared.autoSelect).toBeUndefined()
  })

  it.each([
    [{ models: [], scopes: ['main'] }, 'at least one model pattern'],
    [{ models: [' '], scopes: ['main'] }, 'cannot be empty'],
    [{ models: ['x'.repeat(9)], scopes: ['main'] }, 'over the 8-character limit'],
    [{ models: ['x'], scopes: [] }, 'at least one agent scope'],
    [{ models: ['x'], scopes: ['main', 'main'] }, 'is repeated'],
  ] as const)('refuses %j', async (autoSelect, reason) => {
    const bench = await harness({ maxPatternLength: 8 })
    const refused = bench.store.create('auto', { name: 'Auto', rules: [], autoSelect })
    await expect(refused).rejects.toMatchObject({ code: 'prompt-preset/invalid' })
    await expect(refused).rejects.toThrow(reason)
  })
})
