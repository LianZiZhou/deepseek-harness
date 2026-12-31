/** 新会话默认值作为模板来源：合并、等待、重新解析，以及哪些会话不使用来源。 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PromptPreset, PromptTemplateDefaults, PromptTemplateToggles, TemplateStackRequest } from '@deepseek-ai/dsh-prompt-presets'
import { explainTemplateStack } from '@deepseek-ai/dsh-prompt-presets'
import { cleanup, harness, type Harness } from './harness.ts'

afterEach(cleanup)

const PRESETS: Record<string, PromptPreset> = {
  matched: { name: 'Matched', order: 1, rules: [], match: [{ model: 'deepseek-*' }] },
  added: { name: 'Added', order: 0, rules: [] },
  fallback: { name: 'Fallback', order: 2, rules: [] },
  alone: { name: 'Alone', order: 3, exclusive: true, rules: [] },
  parked: { name: 'Parked', enabled: false, rules: [] },
}

const AUTOMATIC: PromptTemplateToggles = { on: [], off: [], only: false }

function explain(options: Partial<TemplateStackRequest> & { model?: string }) {
  const { model = 'deepseek-chat', ...rest } = options
  return explainTemplateStack({
    presets: PRESETS, defaultTemplate: 'fallback', manual: AUTOMATIC, scope: 'main', route: { provider: 'test', model }, facts: undefined, ...rest,
  })
}

describe('the reasons of a resolved stack', () => {
  it('adds templates to the matched ones in the global order', () => {
    expect(explain({ defaults: { mode: 'append', templates: ['added', 'matched'] } })).toEqual({
      active: [{ promptPreset: 'added', reasons: ['added'] }, { promptPreset: 'matched', reasons: ['added', 'match'] }],
      dropped: [], unusable: [],
    })
  })

  it('keeps the deployment default beside added templates but not beside toggled ones', () => {
    expect(explain({ model: 'qwen', defaults: { mode: 'append', templates: ['added'] } }).active)
      .toEqual([{ promptPreset: 'added', reasons: ['added'] }, { promptPreset: 'fallback', reasons: ['default'] }])
    expect(explain({ model: 'qwen', manual: { on: ['added'], off: [], only: false } }).active)
      .toEqual([{ promptPreset: 'added', reasons: ['toggled'] }])
  })

  it('names the templates a replacement drops', () => {
    expect(explain({ defaults: { mode: 'replace', templates: ['added'] } })).toEqual({
      active: [{ promptPreset: 'added', reasons: ['added'] }],
      dropped: [{ promptPreset: 'matched', reasons: ['match'], cause: 'replaced' }], unusable: [],
    })
    expect(explain({ model: 'qwen', defaults: { mode: 'replace', templates: [] } })).toMatchObject({
      active: [], dropped: [{ promptPreset: 'fallback', cause: 'replaced' }],
    })
    // 替换的层自己也选了匹配的模板时，它仍然运行。
    expect(explain({ defaults: { mode: 'replace', templates: ['matched'] } }))
      .toMatchObject({ active: [{ promptPreset: 'matched', reasons: ['added'] }], dropped: [] })
  })

  it('ranks hand-made toggles above the source', () => {
    const manual = { on: ['fallback'], off: ['added'], only: false }
    expect(explain({ defaults: { mode: 'replace', templates: ['added'] }, manual })).toEqual({
      active: [{ promptPreset: 'fallback', reasons: ['toggled'] }],
      dropped: [
        { promptPreset: 'matched', reasons: ['match'], cause: 'replaced' },
        { promptPreset: 'added', reasons: ['added'], cause: 'off' },
      ],
      unusable: [],
    })
    expect(explain({ defaults: { mode: 'append', templates: ['added'] }, manual: { on: ['fallback'], off: [], only: true } }))
      .toEqual({ active: [{ promptPreset: 'fallback', reasons: ['toggled'] }], dropped: [], unusable: [] })
  })

  it('runs an exclusive template alone and lists unusable ones', () => {
    expect(explain({ defaults: { mode: 'append', templates: ['alone', 'parked', 'absent'] } })).toEqual({
      active: [{ promptPreset: 'alone', reasons: ['added'] }],
      dropped: [{ promptPreset: 'matched', reasons: ['match'], cause: 'exclusive' }],
      unusable: ['parked', 'absent'],
    })
  })
})

describe('a registered source', () => {
  function activeOf(agent: Agent): readonly string[] | undefined {
    return agent.session.snapshotEvents().filter(event => event.type === 'prompt-preset/active').at(-1)?.data.active
  }

  async function created(bench: Harness, agent: Agent): Promise<Agent> {
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    return agent
  }

  it('merges in registration order and rewrites no session when it goes', async () => {
    const bench = await harness({ presets: PRESETS })
    const removeFirst = bench.store.registerDefaultsSource(() => ({ mode: 'replace', templates: ['added'] }))
    bench.store.registerDefaultsSource(() => ({ mode: 'append', templates: ['fallback'] }))
    bench.store.registerDefaultsSource(() => undefined)
    const agent = await created(bench, bench.agent(undefined, 'deepseek-chat'))
    expect(activeOf(agent)).toEqual(['added', 'fallback'])

    const before = Number(agent.session.seq)
    removeFirst()
    await new Promise(resolve => setImmediate(resolve))
    expect(Number(agent.session.seq)).toBe(before)
    await bench.store.refreshSession(agent.session)
    expect(activeOf(agent)).toEqual(['matched', 'fallback'])
  })

  it('is read again when the model changes', async () => {
    const bench = await harness({ presets: PRESETS })
    bench.store.registerDefaultsSource((_session, route) => route?.model === 'qwen' ? { mode: 'append', templates: ['added'] } : undefined)
    const agent = await created(bench, bench.agent(undefined, 'deepseek-chat'))
    expect(activeOf(agent)).toEqual(['matched'])
    agent.session.append('model/selection', { provider: 'test', model: 'qwen' })
    await new Promise(resolve => setImmediate(resolve))
    expect(activeOf(agent)).toEqual(['added'])
  })

  it('leaves the stack alone while pending, except for hand-made changes', async () => {
    const bench = await harness({ presets: PRESETS })
    let given: PromptTemplateDefaults | 'pending' = 'pending'
    bench.store.registerDefaultsSource(() => given)
    const agent = await created(bench, bench.agent(undefined, 'deepseek-chat'))
    expect(activeOf(agent)).toBeUndefined()
    await bench.store.refreshSession(agent.session)
    expect(activeOf(agent)).toBeUndefined()
    expect((await bench.store.toggle(agent, 'fallback', 'on')).active).toEqual(['matched', 'fallback'])
    given = { mode: 'append', templates: ['added'] }
    await bench.store.refreshSession(agent.session)
    expect(activeOf(agent)).toEqual(['added', 'matched', 'fallback'])
  })

  it('is not read for subagents or for a session without a live Agent', async () => {
    const bench = await harness({ presets: PRESETS })
    bench.store.registerDefaultsSource(() => ({ mode: 'append', templates: ['added'] }))
    const parent = await created(bench, bench.agent(undefined, 'qwen'))
    const child = await created(bench, bench.child(parent, undefined, 'qwen'))
    expect(activeOf(child)).toEqual(['added'])
    expect(child.session.snapshotEvents().find(event => event.type === 'prompt-preset/active')?.data)
      .toMatchObject({ manual: { on: ['added'], off: [], only: false } })
    const matching = await created(bench, bench.child(parent, undefined, 'deepseek-chat'))
    expect(activeOf(matching)).toEqual(['matched'])

    const detached = bench.agent(undefined, 'deepseek-chat')
    await bench.store.refreshSession(detached.session)
    expect(activeOf(detached)).toBeUndefined()
  })

  it('explains an imaginary new session with drafts', async () => {
    const bench = await harness({ presets: PRESETS, default: 'fallback' })
    const route = { provider: 'test', model: 'qwen' }
    expect(bench.store.explainNewSession({ route }).active).toEqual([{ promptPreset: 'fallback', reasons: ['default'] }])
    const drafts = { draft: { name: 'Draft', rules: [], match: [{ model: 'qwen' }] } }
    expect(bench.store.explainNewSession({ route, drafts, defaults: { mode: 'append', templates: ['added'] } }).active)
      .toEqual([{ promptPreset: 'added', reasons: ['added'] }, { promptPreset: 'draft', reasons: ['match'] }])
  })
})
