/** 套件给出的权限、模型、推理强度和起始文本：展开、校验、检查和应用。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { expandKit } from '../src/expand.ts'
import { kitsViolation } from '../src/schema.ts'
import { exportKits, parseKits } from '../src/yaml.ts'
import type { ScenarioKit, ScenarioKitStartText } from '../src/index.ts'
import { cleanup, harness, startTurn, type Supplied } from './harness.ts'

afterEach(cleanup)

const FULL: ScenarioKit = {
  name: 'Full',
  agentPreset: 'plan',
  permission: 'auto',
  model: { provider: 'acme', model: 'large' },
  reasoningEffort: 'high',
  startText: { mode: 'append', text: 'Check the tests.' },
}

const SUPPLIED: Supplied = { agentPresets: ['standard', 'plan'], permissions: ['ask', 'auto', 'refused'], models: { 'acme/large': ['low', 'high'], 'test/test-model': ['low'] } }

const text = (mode: ScenarioKitStartText['mode'], value: string): ScenarioKitStartText => ({ mode, text: value })

describe('expansion of session fields', () => {
  it('takes each single value from the last kit that names it', () => {
    const kits: Record<string, ScenarioKit> = {
      base: { name: 'Base', permission: 'ask', model: { provider: 'acme', model: 'small' }, reasoningEffort: 'low' },
      middle: { name: 'Middle', includes: ['base'], permission: 'auto' },
      leaf: { name: 'Leaf', includes: ['middle'], reasoningEffort: 'high' },
    }
    expect(expandKit(kits, 'leaf')).toEqual({
      chain: ['leaf', 'middle', 'base'], permission: 'auto', model: { provider: 'acme', model: 'small' }, reasoningEffort: 'high', promptTemplates: [],
    })
  })

  it('drops an inherited reasoning effort when a later kit names a model without one', () => {
    const kits: Record<string, ScenarioKit> = {
      base: { name: 'Base', model: { provider: 'acme', model: 'small' }, reasoningEffort: 'low' },
      leaf: { name: 'Leaf', includes: ['base'], model: { provider: 'acme', model: 'large' } },
    }
    expect(expandKit(kits, 'leaf')).toEqual({ chain: ['leaf', 'base'], model: { provider: 'acme', model: 'large' }, promptTemplates: [] })
  })

  it.each([
    ['appends in dependency order', [text('append', 'a'), text('append', 'b')], text('append', 'a\nb')],
    ['keeps replace when a dependency replaced', [text('replace', 'a'), text('append', 'b')], text('replace', 'a\nb')],
    ['drops earlier text at a later replace', [text('append', 'a'), text('replace', 'b')], text('replace', 'b')],
    ['skips empty text', [text('replace', ''), text('append', 'b')], text('replace', 'b')],
  ])('%s', (_name, [first, second], expected) => {
    const kits = { base: { name: 'Base', startText: first }, leaf: { name: 'Leaf', includes: ['base'], startText: second } } as Record<string, ScenarioKit>
    expect(expandKit(kits, 'leaf')?.startText).toEqual(expected)
  })
})

describe('stored documents', () => {
  it('keeps the fields through a YAML exchange and fills the default start-text mode', () => {
    expect(parseKits(exportKits({ full: FULL }))).toMatchObject([{ kit: 'full', ok: true, document: FULL }])
    expect(parseKits('kits:\n  a:\n    name: A\n    startText: { text: hi }\n')).toMatchObject([{ ok: true, document: { startText: { mode: 'replace', text: 'hi' } } }])
    expect(parseKits('kits:\n  a:\n    name: A\n    model: { provider: acme }\n')).toMatchObject([{ ok: false }])
  })

  it('refuses empty names and a start text over the limit', () => {
    const limits = { maxKits: 8, maxItems: 8, maxStartTextLength: 4 }
    const reason = (document: Partial<ScenarioKit>): string | undefined => kitsViolation({ a: { name: 'A', ...document } }, limits)?.reason
    expect(reason({ permission: ' ' })).toBe('permission is empty')
    expect(reason({ model: { provider: '', model: 'large' } })).toBe('model.provider is empty')
    expect(reason({ model: { provider: 'acme', model: '' } })).toBe('model.model is empty')
    expect(reason({ reasoningEffort: '' })).toBe('reasoningEffort is empty')
    expect(reason({ startText: text('replace', '12345') })).toBe('startText holds more than 4 characters')
    expect(reason({ startText: text('replace', '1234') })).toBeUndefined()
  })
})

describe('checking referents', () => {
  it('reports an unknown permission as missing and refuses to apply the kit', async () => {
    const bench = await harness({ kits: { full: FULL } }, { ...SUPPLIED, permissions: ['ask'] })
    const missing = [{ kind: 'permission', name: 'auto' }]
    expect((await bench.store.get('full')).missing).toEqual(missing)
    const agent = bench.agent()
    const refusal = remoteErrorOf(await bench.store.apply(agent, 'full').catch((error: unknown) => error))
    expect(refusal).toMatchObject({ code: 'scenario-kit/missing-referent', details: { missing } })
    expect(agent.model.current()).toEqual({ provider: 'test', model: 'test-model' })
  })

  it('reports a model outside the catalog without blocking the rest of the kit', async () => {
    const bench = await harness({ kits: { full: FULL } }, { ...SUPPLIED, models: {} })
    expect(await bench.store.get('full')).toMatchObject({ missing: [], unavailable: [{ kind: 'model', name: 'acme/large' }] })
    const agent = bench.agent()
    expect(await bench.store.apply(agent, 'full')).toMatchObject({ agentPreset: 'applied', permission: 'applied', model: 'unavailable', reasoningEffort: 'unavailable' })
    expect(agent.model.current()).toEqual({ provider: 'test', model: 'test-model' })
  })

  it('does not call a model unavailable while its catalog has not answered', async () => {
    const bench = await harness({ kits: { full: FULL }, catalogWaitMs: 1 }, { ...SUPPLIED, models: 'pending' })
    expect((await bench.store.get('full')).unavailable).toBeUndefined()
    const agent = bench.agent()
    expect(await bench.store.apply(agent, 'full')).toMatchObject({ model: 'applied', reasoningEffort: 'applied' })
    expect(agent.model.current()).toEqual({ provider: 'acme', model: 'large', reasoningEffort: 'high' })
  })
})

describe('applying session fields', () => {
  it('writes every field of a blank Session over an earlier choice and reports an equal value as unchanged', async () => {
    const bench = await harness({ kits: { full: FULL } }, SUPPLIED)
    const agent = bench.agent()
    agent.model.select({ provider: 'acme', model: 'small' })
    const fields = { agentPreset: 'applied', permission: 'applied', model: 'applied', reasoningEffort: 'applied' }
    expect(await bench.store.apply(agent, 'full')).toMatchObject(fields)
    expect(bench.permissions.get(String(agent.session.id))).toBe('auto')
    expect(agent.model.current()).toEqual({ provider: 'acme', model: 'large', reasoningEffort: 'high' })
    expect(await bench.store.apply(agent, 'full')).toMatchObject({ agentPreset: 'unchanged', permission: 'unchanged', model: 'unchanged', reasoningEffort: 'unchanged' })
    expect(await bench.store.apply(agent, null)).toMatchObject({ agentPreset: 'none', permission: 'none', model: 'none', reasoningEffort: 'none' })
    expect(agent.model.current()).toEqual({ provider: 'acme', model: 'large', reasoningEffort: 'high' })
  })

  it('leaves the permission, model, and effort of a started Session alone', async () => {
    const bench = await harness({ kits: { full: FULL } }, SUPPLIED)
    const agent = bench.agent()
    startTurn(agent.session)
    bench.locked.add(String(agent.session.id))
    expect(await bench.store.apply(agent, 'full')).toMatchObject({ agentPreset: 'locked', permission: 'locked', model: 'locked', reasoningEffort: 'locked' })
    expect(bench.permissions.size).toBe(0)
    expect(agent.model.current()).toEqual({ provider: 'test', model: 'test-model' })
  })

  it('gives an effort without a model to the model the Session has, and skips one that model does not offer', async () => {
    const bench = await harness({ kits: { low: { name: 'Low', reasoningEffort: 'low' }, high: { name: 'High', reasoningEffort: 'high' } } }, SUPPLIED)
    const agent = bench.agent()
    expect(await bench.store.apply(agent, 'low')).toMatchObject({ model: 'none', reasoningEffort: 'applied' })
    expect(await bench.store.apply(agent, 'high')).toMatchObject({ model: 'none', reasoningEffort: 'unavailable' })
    expect(agent.model.current()).toEqual({ provider: 'test', model: 'test-model', reasoningEffort: 'low' })
  })

  it('keeps applying the rest of a kit when the permission preset refuses to be selected', async () => {
    const bench = await harness({ kits: { full: { ...FULL, permission: 'refused' } } }, SUPPLIED)
    const agent = bench.agent()
    expect(await bench.store.apply(agent, 'full')).toMatchObject({ permission: 'unavailable', model: 'applied' })
  })
})

describe('a default kit from the project file', () => {
  it('never gives a permission, while the same kit chosen on this machine does', async () => {
    const bench = await harness({ kits: { full: FULL } }, SUPPLIED)
    await mkdir(join(bench.project, '.dsh'), { recursive: true })
    await writeFile(join(bench.project, '.dsh', 'scenario-kit.json'), '{"version":1,"default":"full"}')
    const shared = bench.agent()
    bench.ctx.emit('agent/created', { agent: shared, source: 'startup' })
    await vi.waitFor(() => { expect(shared.model.current()).toMatchObject({ model: 'large' }) })
    expect(bench.permissions.has(String(shared.session.id))).toBe(false)
    expect((await bench.store.sessionState(shared)).expansion?.permission).toBeUndefined()

    await bench.store.setProjectDefault({ workspaceId: bench.workspace.id, kit: 'full', layer: 'private' })
    const own = bench.agent()
    bench.ctx.emit('agent/created', { agent: own, source: 'startup' })
    await vi.waitFor(() => { expect(bench.permissions.get(String(own.session.id))).toBe('auto') })
  })
})
