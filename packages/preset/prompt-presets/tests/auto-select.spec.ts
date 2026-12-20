import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  modelPatternMatches,
  modelRouteMatches,
  parseVersionRequirement,
  resolveTemplateStack,
  templateSelectors,
  versionMatches,
} from '@deepseek-ai/dsh-prompt-presets'
import type { PromptPreset, TemplateStackRequest } from '@deepseek-ai/dsh-prompt-presets'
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

  it('match the bare model id or the provider-qualified id', () => {
    expect(modelRouteMatches('magpie/*', { provider: 'magpie', model: 'kimi/k3.1-pro' })).toBe(true)
    expect(modelRouteMatches('kimi/*', { provider: 'magpie', model: 'kimi/k3.1-pro' })).toBe(true)
    expect(modelRouteMatches('magpie/*', { provider: 'deepseek-account', model: 'deepseek-flash' })).toBe(false)
    expect(modelRouteMatches('magpie/kimi/k3.1-pro', { provider: 'magpie', model: 'kimi/k3.1-pro' })).toBe(true)
  })
})

describe('the template stack', () => {
  const route = (model: string) => ({ provider: 'test', model })
  const stack = (
    presets: Record<string, PromptPreset>,
    model: string | undefined,
    options: Partial<Pick<TemplateStackRequest, 'defaultTemplate' | 'manual' | 'scope' | 'facts'>> = {},
  ) => resolveTemplateStack({
    presets,
    defaultTemplate: options.defaultTemplate ?? '',
    manual: options.manual ?? { on: [], off: [], only: false },
    scope: options.scope ?? 'main',
    route: model === undefined ? undefined : route(model),
    facts: options.facts,
  })

  it('stacks every matching template in global order, then by id', () => {
    const presets: Record<string, PromptPreset> = {
      b: { name: 'B', rules: [], autoSelect: { models: ['deepseek-*'], scopes: ['main'] } },
      a: { name: 'A', rules: [], autoSelect: { models: ['deepseek-*'], scopes: ['main'] } },
      first: { name: 'First', rules: [], order: -1, match: [{ model: 'deepseek-chat' }] },
      other: { name: 'Other', rules: [], match: [{ model: 'qwen-*' }] },
    }
    expect(stack(presets, 'deepseek-chat')).toEqual(['first', 'a', 'b'])
    expect(stack(presets, 'deepseek-coder')).toEqual(['a', 'b'])
    expect(stack(presets, 'deepseek-coder', { scope: 'subagent' })).toEqual([])
    expect(stack(presets, undefined)).toEqual([])
  })

  it('runs the first exclusive match alone', () => {
    const presets: Record<string, PromptPreset> = {
      shared: { name: 'Shared', rules: [], match: [{}] },
      solo: { name: 'Solo', rules: [], order: 5, exclusive: true, match: [{ model: 'deepseek-*' }] },
      later: { name: 'Later', rules: [], order: 9, exclusive: true, match: [{}] },
    }
    expect(stack(presets, 'deepseek-chat')).toEqual(['solo'])
    expect(stack(presets, 'qwen')).toEqual(['later'])
  })

  it('leaves out disabled templates, even when turned on by hand', () => {
    const presets: Record<string, PromptPreset> = {
      off: { name: 'Off', rules: [], enabled: false, match: [{}] },
      on: { name: 'On', rules: [], match: [{}] },
    }
    expect(stack(presets, 'any')).toEqual(['on'])
    expect(stack(presets, 'any', { manual: { on: ['off'], off: [], only: true } })).toEqual([])
  })

  it('adds and removes templates by hand, and runs only the hand-picked ones with only', () => {
    const presets: Record<string, PromptPreset> = {
      auto: { name: 'Auto', rules: [], match: [{ model: 'deepseek-*' }] },
      extra: { name: 'Extra', rules: [] },
      dflt: { name: 'Default', rules: [] },
    }
    expect(stack(presets, 'deepseek-chat', { manual: { on: ['extra'], off: [], only: false } })).toEqual(['auto', 'extra'])
    expect(stack(presets, 'deepseek-chat', { manual: { on: [], off: ['auto'], only: false } })).toEqual([])
    expect(stack(presets, 'deepseek-chat', { manual: { on: ['extra'], off: [], only: true } })).toEqual(['extra'])
    expect(stack(presets, 'deepseek-chat', { manual: { on: ['gone'], off: [], only: true } })).toEqual([])
  })

  it('falls back to the default only when nothing else applies and it is not turned off', () => {
    const presets: Record<string, PromptPreset> = {
      auto: { name: 'Auto', rules: [], match: [{ model: 'deepseek-*' }] },
      dflt: { name: 'Default', rules: [] },
    }
    expect(stack(presets, 'qwen', { defaultTemplate: 'dflt' })).toEqual(['dflt'])
    expect(stack(presets, 'deepseek-chat', { defaultTemplate: 'dflt' })).toEqual(['auto'])
    expect(stack(presets, 'qwen', { defaultTemplate: 'dflt', manual: { on: [], off: ['dflt'], only: false } })).toEqual([])
    expect(stack(presets, 'qwen', { defaultTemplate: 'dflt', manual: { on: [], off: [], only: true } })).toEqual([])
  })

  it('matches vendor, family, and version against catalog facts, and nothing without them', () => {
    const sonnet = { vendor: 'anthropic', familyPath: ['claude', 'claude-sonnet'], version: '5.5' }
    const presets: Record<string, PromptPreset> = {
      vendor: { name: 'Vendor', rules: [], match: [{ vendor: 'Anthropic' }] },
      family: { name: 'Family', rules: [], match: [{ family: 'claude' }] },
      haiku: { name: 'Haiku', rules: [], match: [{ family: 'claude-haiku' }] },
      five: { name: 'Five', rules: [], match: [{ family: 'claude', version: '5' }] },
      range: { name: 'Range', rules: [], match: [{ version: '>=5.1 <6' }] },
      six: { name: 'Six', rules: [], match: [{ version: '6' }] },
    }
    expect(stack(presets, 'claude-sonnet-5-5', { facts: sonnet })).toEqual(['family', 'five', 'range', 'vendor'])
    expect(stack(presets, 'claude-sonnet-5-5')).toEqual([])
  })

  it('reads autoSelect patterns as model selectors scoped as autoSelect is', () => {
    const preset: PromptPreset = {
      name: 'P', rules: [], autoSelect: { models: ['a*', 'b*'], scopes: ['subagent'] }, match: [{ vendor: 'x' }],
    }
    expect(templateSelectors(preset)).toEqual([
      { vendor: 'x' }, { model: 'a*', scopes: ['subagent'] }, { model: 'b*', scopes: ['subagent'] },
    ])
  })
})

describe('version requirements', () => {
  it.each([
    ['5', '5', true], ['5', '5.5', true], ['5', '50', false], ['5.5', '5.5.1', true], ['5.5', '5.4', false],
    ['>=5 <6', '5.9', true], ['>=5 <6', '6', false], ['>5', '5', false], ['>5', '5.0.1', true], ['<=4.1', '4.1', true],
    ['=4', '4.2', true], ['5', 'v5', false],
  ] as const)('%s against %s is %s', (requirement, version, expected) => {
    expect(versionMatches(requirement, version)).toBe(expected)
  })

  it('refuses text that is not a requirement', () => {
    expect(parseVersionRequirement('')).toBeUndefined()
    expect(parseVersionRequirement('~5')).toBeUndefined()
    expect(parseVersionRequirement('>= 5')).toBeUndefined()
    expect(versionMatches('five', '5')).toBe(false)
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
