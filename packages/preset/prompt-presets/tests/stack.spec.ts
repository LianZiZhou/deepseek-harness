/**
 * Several templates applying to one session: the recorded stack, its
 * resolution from the model, the roster, the catalog, and hand-made toggles,
 * and how a stack record from an earlier build is read.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { assembleContextFor, type Agent } from '@deepseek-ai/dsh-agent'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import type { Session } from '@deepseek-ai/dsh-session'
import type ModelCatalog from '@deepseek-ai/dsh-model-catalog-models-dev'
import type { ModelCatalogEntry, ModelCatalogStatus } from '@deepseek-ai/dsh-model-catalog-models-dev'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import { cleanup, harness, type Harness } from './harness.ts'

afterEach(cleanup)

const IDENTITY = 'You are an AI agent powered by DeepSeek Harness.'
const SIGNAL = new AbortController().signal

const PRESETS: Record<string, PromptPreset> = {
  tone: { name: 'Tone', order: 1, rules: [{ kind: 'append', text: 'BE KIND.' }], match: [{ model: 'deepseek-*' }] },
  depth: { name: 'Depth', order: 0, rules: [{ kind: 'append', text: 'THINK.' }], autoSelect: { models: ['deepseek-reasoner*'], scopes: ['main'] } },
  manual: { name: 'Manual', order: 2, rules: [{ kind: 'append', text: 'BY HAND.' }] },
  solo: { name: 'Solo', order: 3, exclusive: true, rules: [{ kind: 'replace', text: 'ALONE.' }], match: [{ model: 'solo-*' }] },
}

/** Let deferred stack appends run. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve))
}

/** The rendered prompt one agent's next step would commit. */
async function promptFor(bench: Harness, agent: Agent): Promise<string> {
  return renderPrompt(await bench.ctx.systemPrompt.assemble(assembleContextFor(agent)))
}

/** The names of the sections templates created in one agent's assembly. */
async function presetSections(bench: Harness, agent: Agent): Promise<string[]> {
  const assembly = await bench.ctx.systemPrompt.assemble(assembleContextFor(agent))
  return assembly.sections.map(section => section.name).filter(name => name.startsWith('prompt-preset:'))
}

/** The stack a session records. */
function stackOf(session: Session) {
  return session.snapshotEvents().filter(event => event.type === 'prompt-preset/active').at(-1)?.data
}

/** Commit a model switch the way an agent's model handle records it. */
function switchModel(session: Session, model: string): void {
  session.append('model/selection', { provider: 'test', model })
}

describe('a stack of matching templates', () => {
  it('records every matching template in global order and applies them in that order', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })

    expect(stackOf(agent.session)).toEqual({ active: ['depth', 'tone'], manual: { on: [], off: [], only: false } })
    expect(bench.presetOf(agent.session)).toBe('depth')
    expect(await promptFor(bench, agent)).toBe(`${IDENTITY}\n\nTHINK.\n\nBE KIND.`)
  })

  it('qualifies generated section names by template when several apply, and keeps them for one', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    const names = await presetSections(bench, agent)
    expect(names).toEqual(['prompt-preset:depth:append-0', 'prompt-preset:tone:append-0'])

    const single = bench.agent(undefined, 'deepseek-chat')
    await bench.ctx.parallel('agent/created', { agent: single, source: 'startup' })
    expect(await presetSections(bench, single)).toEqual(['prompt-preset:append-0'])
  })

  it('runs an exclusive match alone', async () => {
    const bench = await harness({ presets: { ...PRESETS, everywhere: { name: 'All', rules: [], match: [{}] } } })
    const agent = bench.agent(undefined, 'solo-1')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    expect(stackOf(agent.session)?.active).toEqual(['solo'])
    expect(await promptFor(bench, agent)).toBe('ALONE.')
  })

  it('re-resolves on a model change and records nothing when the stack is unchanged', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    switchModel(agent.session, 'deepseek-chat')
    await settle()
    expect(stackOf(agent.session)?.active).toEqual(['tone'])

    const before = Number(agent.session.seq)
    switchModel(agent.session, 'deepseek-coder')
    await settle()
    expect(Number(agent.session.seq)).toBe(before + 1)
  })

  it('warns once with the template that failed, and continues with the rest', async () => {
    const bench = await harness({ presets: {
      a: { name: 'A', rules: [{ kind: 'remove', sections: ['gone'] }], match: [{}] },
      b: { name: 'B', rules: [{ kind: 'append', text: 'B.' }], match: [{}] },
    } })
    const warn = vi.spyOn(bench.ctx.logger, 'warn').mockImplementation(() => {})
    const agent = bench.agent(undefined, 'any')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    expect(await promptFor(bench, agent)).toBe(`${IDENTITY}\n\nB.`)
    await promptFor(bench, agent)
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith('prompt preset "a" rule 0 section "gone": unknown-section')
  })
})

describe('hand-made toggles', () => {
  it('adds and removes templates on top of the model match, and hands them back with auto', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })

    expect((await bench.store.toggle(agent, 'manual', 'on')).active).toEqual(['depth', 'tone', 'manual'])
    expect((await bench.store.toggle(agent, 'tone', 'off')).active).toEqual(['depth', 'manual'])
    // A model change keeps the toggles.
    switchModel(agent.session, 'deepseek-chat')
    await settle()
    expect(stackOf(agent.session)).toEqual({ active: ['manual'], manual: { on: ['manual'], off: ['tone'], only: false } })
    expect((await bench.store.toggle(agent, 'tone', 'auto')).active).toEqual(['depth', 'tone', 'manual'])
    expect(await bench.store.resetToggles(agent)).toEqual({ active: ['depth', 'tone'], manual: { on: [], off: [], only: false } })
  })

  it('pins one template with select until the model is handed the choice again', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    await expect(bench.store.select(agent, 'manual')).resolves.toBe('manual')
    switchModel(agent.session, 'deepseek-chat')
    await settle()
    expect(stackOf(agent.session)?.active).toEqual(['manual'])
    await expect(bench.store.select(agent, null)).resolves.toBeNull()
    expect(await promptFor(bench, agent)).toBe(IDENTITY)
  })

  it('refuses to turn on a disabled or unknown template', async () => {
    const bench = await harness({ presets: { ...PRESETS, parked: { name: 'Parked', enabled: false, rules: [] } } })
    const agent = bench.agent()
    await expect(bench.store.toggle(agent, 'parked', 'on')).rejects.toMatchObject({ code: 'prompt-preset/invalid' })
    await expect(bench.store.select(agent, 'parked')).rejects.toMatchObject({ code: 'prompt-preset/invalid' })
    await expect(bench.store.toggle(agent, 'absent', 'off')).rejects.toMatchObject({ code: 'prompt-preset/not-found' })
    await expect(bench.store.toggle(agent, 'parked', 'off')).resolves.toMatchObject({ active: [] })
  })

  it('accepts several toggles and auto through the command', async () => {
    const bench = await harness({ presets: PRESETS }, [], { commands: true })
    const agent = bench.agent(undefined, 'deepseek-chat')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    const run = async (line: string) => (await bench.ctx.commands.execute(agent, line, [], SIGNAL))?.result

    expect(await run('/prompt-preset +manual -tone')).toEqual({ kind: 'success', text: 'active manual, from the next step' })
    expect(await run('/prompt-preset')).toEqual({
      kind: 'success',
      text: 'active manual (by hand +manual -tone), default off (available: tone, depth, manual, solo)',
    })
    expect(await run('/prompt-preset +absent')).toEqual({
      kind: 'error', text: 'unknown preset "absent" (available: tone, depth, manual, solo)',
    })
    expect(await run('/prompt-preset auto')).toEqual({
      kind: 'success', text: 'active tone, chosen by the model, from the next step',
    })
    expect((await run('/prompt-preset manual'))?.kind).toBe('success')
    const report = await run('/prompt-preset')
    expect(report?.kind === 'success' ? report.text : '').toContain('active manual (by hand only +manual)')
  })
})

describe('roster and catalog changes', () => {
  it('re-resolves live sessions when a template is disabled or reordered', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })

    await bench.store.reorder(['tone', 'depth'])
    await settle()
    expect(stackOf(agent.session)?.active).toEqual(['tone', 'depth'])
    expect(bench.store.list().presets.map(row => [row.promptPreset, row.order]))
      .toEqual([['tone', 0], ['depth', 1], ['manual', 2], ['solo', 3]])

    await bench.store.update('tone', { ...PRESETS.tone!, enabled: false })
    await settle()
    expect(stackOf(agent.session)?.active).toEqual(['depth'])
    expect(bench.store.list().presets.find(row => row.promptPreset === 'tone')?.enabled).toBe(false)
  })

  it('refuses a reorder naming an unknown or repeated id', async () => {
    const bench = await harness({ presets: PRESETS })
    await expect(bench.store.reorder(['tone', 'absent'])).rejects.toMatchObject({ code: 'prompt-preset/not-found' })
    await expect(bench.store.reorder(['tone', 'tone'])).rejects.toMatchObject({ code: 'prompt-preset/invalid' })
  })

  it('matches catalog selectors through a mounted model catalog and follows its updates', async () => {
    const presets: Record<string, PromptPreset> = {
      claude: { name: 'Claude', rules: [{ kind: 'append', text: 'CLAUDE.' }], match: [{ family: 'claude', version: '>=5' }] },
    }
    const bench = await harness({ presets })
    const known: { entry?: ModelCatalogEntry } = {}
    const lookup = vi.fn(() => known.entry === undefined ? null : { entry: known.entry, matchedBy: 'normalized-id' as const })
    bench.ctx.provide('modelCatalog', { lookup } as Pick<ModelCatalog, 'lookup'> as ModelCatalog)
    const agent = bench.agent(undefined, 'claude-sonnet-5-5')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    expect(stackOf(agent.session)).toBeUndefined()

    known.entry = { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', vendor: 'anthropic', familyPath: ['claude', 'claude-sonnet'], version: '5.5' }
    bench.ctx.emit('model-catalog/updated', {} as ModelCatalogStatus)
    await settle()
    expect(lookup).toHaveBeenCalledWith({ provider: 'test', model: 'claude-sonnet-5-5' })
    expect(stackOf(agent.session)?.active).toEqual(['claude'])
  })

  it('matches no catalog selector without a model catalog and warns once', async () => {
    const bench = await harness({ presets: { v: { name: 'V', rules: [], match: [{ vendor: 'anthropic' }] } } })
    const warn = vi.spyOn(bench.ctx.logger, 'warn').mockImplementation(() => {})
    for (const model of ['claude-a', 'claude-b']) {
      const agent = bench.agent(undefined, model)
      await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
      expect(stackOf(agent.session)).toBeUndefined()
    }
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('mounts no model catalog'))
  })
})

describe('a session recorded by an earlier build', () => {
  /** Record the single-preset selection an earlier build wrote. */
  function legacy(bench: Harness, id: string | null, model: string): Agent {
    const agent = bench.agent(undefined, model)
    agent.session.append('prompt-preset/selected', { promptPreset: id })
    return agent
  }

  it('runs the one preset it recorded', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = legacy(bench, 'manual', 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    expect(await promptFor(bench, agent)).toBe(`${IDENTITY}\n\nBY HAND.`)
    expect(stackOf(agent.session)).toBeUndefined()
  })

  it('keeps a preset chosen by hand and re-resolves one the model chose on a model change', async () => {
    const bench = await harness({ presets: PRESETS })
    const byHand = legacy(bench, 'manual', 'other')
    const byModel = legacy(bench, 'depth', 'deepseek-reasoner')
    for (const agent of [byHand, byModel]) switchModel(agent.session, 'deepseek-chat')
    await settle()
    // Unchanged, so nothing is recorded: the earlier record still stands.
    expect(stackOf(byHand.session)).toBeUndefined()
    expect(bench.presetOf(byHand.session)).toBe('manual')
    // A later hand-made change records the toggles it was read as.
    expect(await bench.store.toggle(byHand, 'tone', 'on')).toEqual({ active: ['tone', 'manual'], manual: { on: ['manual', 'tone'], off: [], only: true } })
    expect(stackOf(byModel.session)).toEqual({ active: ['tone'], manual: { on: [], off: [], only: false } })
  })
})

describe('previewing a stack', () => {
  it('attributes each created section to its template and rule, and warns when a replace clears earlier templates', async () => {
    const bench = await harness({ presets: PRESETS })
    const preview = await bench.store.previewStack(bench.agent(), [
      { promptPreset: 'tone', document: PRESETS.tone! },
      { promptPreset: 'takeover', document: { name: 'Takeover', rules: [{ kind: 'replace', text: 'NEW.' }] } },
    ], SIGNAL)
    expect(preview.prompt).toBe('NEW.')
    expect(preview.sections).toEqual([
      { name: 'prompt-preset:takeover:replace-0', text: 'NEW.', fromRule: 0, fromTemplate: 'takeover' },
    ])
    expect(preview.warnings).toContainEqual({ code: 'earlier-templates-replaced', rule: 0, template: 'takeover' })
    expect(preview.ruleSectionNames).toBeUndefined()
  })

  it('previews the session’s own stack when given none', async () => {
    const bench = await harness({ presets: PRESETS })
    const agent = bench.agent(undefined, 'deepseek-reasoner')
    await bench.ctx.parallel('agent/created', { agent, source: 'startup' })
    const preview = await bench.store.previewStack(agent, null, SIGNAL)
    expect(preview.prompt).toBe(await promptFor(bench, agent))
    expect(preview.sections.flatMap(section => section.fromTemplate ?? [])).toEqual(['depth', 'tone'])
  })
})

describe('storing stack fields', () => {
  it('round-trips enabled, order, exclusive, and match', async () => {
    const bench = await harness()
    const row = await bench.store.create('t', {
      name: 'T', rules: [], enabled: false, order: 4, exclusive: true,
      match: [{ vendor: 'anthropic', family: 'claude-haiku', version: '>=4.5 <5', model: 'claude-*', scopes: ['subagent'] }],
    })
    expect(row).toMatchObject({ enabled: false, order: 4, exclusive: true, match: [{ vendor: 'anthropic', scopes: ['subagent'] }] })
    const plain = await bench.store.update('t', { name: 'T', rules: [] })
    expect(plain).toMatchObject({ enabled: true, order: 0, exclusive: false })
    expect(plain.match).toBeUndefined()
  })

  it.each([
    [{ match: [{ version: 'five' }] }, 'is not a number such as 5'],
    [{ match: [{ vendor: ' ' }] }, 'selector vendor cannot be empty'],
    [{ match: [{ family: '' }] }, 'selector family cannot be empty'],
    [{ match: [{ model: '' }] }, 'a model pattern cannot be empty'],
    [{ match: [{ model: 'x'.repeat(9) }] }, 'over the 8-character limit'],
    [{ match: [{ scopes: ['main', 'main'] }] }, 'is repeated'],
    [{ order: 1.5 }, 'whole number'],
  ] as const)('refuses %j', async (fields, reason) => {
    const bench = await harness({ maxPatternLength: 8 })
    const refused = bench.store.create('t', { name: 'T', rules: [], ...fields })
    await expect(refused).rejects.toMatchObject({ code: 'prompt-preset/invalid' })
    await expect(refused).rejects.toThrow(reason)
  })
})
