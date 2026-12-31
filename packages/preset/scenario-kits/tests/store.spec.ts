import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import { promptTemplatesProjectionDefinition } from '@deepseek-ai/dsh-prompt-presets'
import { expandKit } from '../src/expand.ts'
import { kitsViolation } from '../src/schema.ts'
import { exportKits } from '../src/yaml.ts'
import type { ScenarioKit } from '../src/index.ts'
import { cleanup, harness, startTurn } from './harness.ts'

afterEach(cleanup)

async function refusal(call: Promise<unknown>): Promise<unknown> {
  return remoteErrorOf(await call.catch((error: unknown) => error))
}

const TEMPLATE: PromptPreset = { name: 'Template', rules: [{ kind: 'append', text: 'Be brief.' }] }

const CODING: ScenarioKit = { name: 'Coding', icon: 'code', agentPreset: 'standard', promptTemplates: ['house-style'], skills: { mode: 'add', items: ['git'] } }
const FRONTEND: ScenarioKit = {
  name: 'Coding · Frontend',
  extends: 'coding',
  promptTemplates: ['frontend-notes', 'house-style'],
  skills: { mode: 'only', items: ['react'] },
  mcp: { mode: 'only', items: ['browser'] },
}

const SUPPLIED = {
  agentPresets: ['standard', 'chat'],
  promptTemplates: { 'house-style': TEMPLATE, 'frontend-notes': TEMPLATE },
  skills: ['git', 'react', 'office'],
  mcp: ['browser', 'github'],
}

describe('kit expansion', () => {
  it('merges a kit with its ancestors: nearest preset and list mode, ancestors first for templates and items', () => {
    expect(expandKit({ coding: CODING, frontend: FRONTEND }, 'frontend')).toEqual({
      chain: ['frontend', 'coding'],
      agentPreset: 'standard',
      promptTemplates: ['house-style', 'frontend-notes'],
      skills: { mode: 'only', items: ['git', 'react'] },
      mcp: { mode: 'only', items: ['browser'] },
    })
    expect(expandKit({ coding: CODING }, 'absent')).toBeUndefined()
  })

  it('rejects an unknown parent, a loop, a repeated item, and a bad id', () => {
    const limits = { maxKits: 8, maxItems: 4, maxStartTextLength: 8 }
    expect(kitsViolation({ frontend: FRONTEND }, limits)).toEqual({ kit: 'frontend', reason: 'kit not stored: frontend > coding' })
    expect(kitsViolation({ a: { name: 'A', extends: 'b' }, b: { name: 'B', extends: 'a' } }, limits)?.reason).toBe('kit cycle: a > b > a')
    expect(kitsViolation({ a: { name: 'A', skills: { mode: 'add', items: ['x', 'x'] } } }, limits)?.reason).toBe('skills lists "x" twice')
    expect(kitsViolation({ 'Bad Id': { name: 'A' } }, limits)?.reason).toMatch(/must match/)
    expect(kitsViolation({ a: { name: 'A', mcp: { mode: 'add', items: ['1', '2', '3', '4', '5'] } } }, limits)?.reason).toBe('mcp holds more than 4 entries')
  })
})

describe('ordered kit references', () => {
  const base = { ...CODING, agentPreset: 'chat' }
  const client = { ...FRONTEND, extends: 'base', agentPreset: 'standard' }
  const server: ScenarioKit = {
    name: 'Server', includes: ['base'], agentPreset: 'chat', promptTemplates: ['house-style'],
    skills: { mode: 'only', items: ['git', 'office'] }, mcp: { mode: 'only', items: ['browser', 'github'] },
  }
  const full = { name: 'Full', extends: 'client', includes: ['server'] }
  const kits = { base, client, server, full }
  const limits = { maxKits: 8, maxItems: 8, maxStartTextLength: 8 }

  it('reports the failing path across both reference fields and rejects direct repeats', () => {
    const check = (document: ScenarioKit) => kitsViolation({ ...kits, full: document }, limits)?.reason
    expect(check({ ...full, includes: ['client'] })).toContain('full > client')
    expect(check({ name: 'Full', includes: ['server', 'server'] })).toContain('full > server')
    expect(check({ ...full, includes: ['full'] })).toContain('full > full')
    expect(check({ ...full, includes: ['constructor'] })).toContain('full > constructor')
    const cycle = { a: { name: 'A', includes: ['b'] }, b: { name: 'B', extends: 'c' }, c: { name: 'C', includes: ['a'] } }
    expect(kitsViolation(cycle, limits)?.reason).toContain('a > b > c > a')
    expect(expandKit(cycle, 'a')).toBeUndefined()
  })

  it('previews exactly the deduplicated resources applied and preserves the recorded order after an edit', async () => {
    const bench = await harness({ kits: { base, client, server } }, SUPPLIED)
    const preview = await bench.store.preview('full', full, {})
    expect(preview).toEqual({
      expansion: { chain: ['full', 'server', 'client', 'base'], agentPreset: 'chat', promptTemplates: ['house-style', 'frontend-notes'],
        skills: { mode: 'only', items: ['git', 'react', 'office'] }, mcp: { mode: 'only', items: ['browser', 'github'] } },
      missing: [],
    })
    expect(await refusal(bench.store.get('full'))).toMatchObject({ code: 'scenario-kit/not-found' })
    await bench.store.save('full', full)
    const agent = bench.agent()
    expect((await bench.store.apply(agent, 'full')).expansion).toEqual(preview.expansion)
    const reordered = { name: 'Full', includes: ['server', 'client'] }
    const row = await bench.store.save('full', reordered)
    expect(row.expansion).toMatchObject({ chain: ['full', 'client', 'server', 'base'], agentPreset: 'standard', skills: { items: ['git', 'office', 'react'] } })
    expect((await bench.store.sessionState(agent)).expansion).toEqual(preview.expansion)
    expect((await bench.store.preview('full', { ...reordered, agentPreset: 'chat' }, {})).expansion.agentPreset).toBe('chat')
  })

  it.each(['skills', 'mcp'] as const)('requires a %s mode when siblings disagree, including through an inherited branch', async (field) => {
    const other = { ...server, [field]: { mode: 'add', items: [] } }
    const parents = { base, client, server: other, nested: { name: 'Nested', includes: ['server'] } }
    const conflict = { ...full, includes: ['nested'] }
    const bench = await harness({ kits: parents }, SUPPLIED)
    const rejected = { code: 'scenario-kit/invalid', details: { reason: `full: choose ${field}.mode explicitly (client: only, nested: add)` } }
    expect(await refusal(bench.store.preview('full', conflict, {}))).toMatchObject(rejected)
    expect(await refusal(bench.store.save('full', conflict))).toMatchObject(rejected)
    expect(expandKit({ ...parents, full: conflict }, 'full')).toBeUndefined()
    for (const mode of ['only', 'add'] as const) {
      const result = await bench.store.save('full', { ...conflict, [field]: { mode, items: [] } })
      expect(result.expansion[field]?.mode).toBe(mode)
    }
  })

  it('refuses an unresolved mode before appending any event even after an external settings edit', async () => {
    const bench = await harness({ kits }, SUPPLIED)
    await bench.ctx.settings.mutate('scenario-kits', [{ op: 'set', path: ['kits', 'server', 'skills', 'mode'], value: 'add' }])
    const agent = bench.agent()
    expect(await refusal(bench.store.apply(agent, 'full'))).toMatchObject({ code: 'scenario-kit/invalid' })
    expect(agent.session.snapshotEvents().some(event => event.type === 'scenario-kit/applied')).toBe(false)
    expect(bench.library.refreshes).toEqual([])
  })

  it('distinguishes missing, switched off and untrusted resources on the expanded project kit', async () => {
    const disabled = [{ kind: 'skill' as const, name: 'git' }]
    const resources = { ...SUPPLIED, skills: ['office', 'react'], mcp: [], untrusted: ['browser'], disabled }
    const bench = await harness({ kits }, resources)
    const expected = { missing: [{ kind: 'mcp', name: 'github' }], untrusted: ['browser'], disabled }
    expect(await bench.store.preview('full', full, { workspaceId: bench.workspace.id })).toMatchObject(expected)
    const target = await harness({}, resources)
    const imported = await target.store.importYaml({ yaml: exportKits(kits), workspaceId: target.workspace.id })
    expect(imported.missing.find(row => row.kit === 'full')?.referents).toEqual(expected.missing)
    const roster = await bench.store.list({ workspaceId: bench.workspace.id })
    expect(roster.kits.find(row => row.kit === 'full')).toMatchObject(expected)
    expect((await bench.store.get('full')).untrusted).toBeUndefined()
  })

  it('keeps a complete graph when a concurrent edit adds a reference to a kit being deleted', async () => {
    const bench = await harness({}, SUPPLIED)
    await bench.store.save('base', base)
    const results = await Promise.allSettled([bench.store.save('client', client), bench.store.deleteKit('base')])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rows = (await bench.store.list({})).kits
    expect(rows.map(row => row.kit)).toEqual(rows.length === 0 ? [] : ['base', 'client'])
  })

  it('preserves old and mixed documents across export, rejects invalid replacements and reports every direct dependent', async () => {
    const bench = await harness({}, SUPPLIED)
    await bench.store.importYaml({ yaml: exportKits(kits) })
    const before = await bench.store.get('full')
    const yaml = bench.store.exportYaml(['full'])
    const target = await harness({}, SUPPLIED)
    expect((await target.store.importYaml({ yaml })).skipped).toEqual([])
    expect(await target.store.get('full')).toEqual(before)
    expect(await refusal(target.store.deleteKit('base'))).toMatchObject({ code: 'scenario-kit/in-use', details: { children: ['server', 'client'] } })
    const invalid = { ...full, includes: ['client'] }
    const report = await target.store.importYaml({ yaml: exportKits({ full: invalid, base: { name: 'Overwritten' } }), replace: true })
    expect(report.skipped[0]?.reason).toContain('full > client')
    expect(report.imported).toEqual([])
    expect((await target.store.get('base')).document.name).toBe(base.name)
    expect(await target.store.get('full')).toEqual(before)
    const replacement = { ...server, skills: { mode: 'add' as const, items: [] } }
    const incompatible = await target.store.importYaml({ yaml: exportKits({ server: replacement }), replace: true })
    expect(incompatible.imported).toEqual([])
    expect(await target.store.get('full')).toEqual(before)
  })
})

describe('the kit roster', () => {
  it('fails loud at load when a stored kit is unusable', async () => {
    expect((await harness({ kits: { frontend: FRONTEND } })).started).toBe(false)
    expect((await harness({ kits: { coding: CODING }, projectDefaults: { w1: 'absent' } })).started).toBe(false)
    expect((await harness({ kits: { coding: CODING } })).started).toBe(true)
  })

  it('lists deployment and user kits with expansions and flags the referents this deployment lacks', async () => {
    const bench = await harness({ kits: { coding: CODING } }, { ...SUPPLIED, skills: ['git'], mcp: [] })
    await bench.store.save('frontend', FRONTEND)
    const roster = await bench.store.list({})
    expect(roster.kits.map(row => [row.kit, row.source])).toEqual([['coding', 'deployment'], ['frontend', 'user']])
    expect(roster.kits[0]?.missing).toEqual([])
    expect(roster.kits[1]?.missing).toEqual([{ kind: 'skill', name: 'react' }, { kind: 'mcp', name: 'browser' }])
    expect(roster.writable).toBe(true)
    expect(readFileSync(bench.patchPath, 'utf8')).toContain('frontend')
  })

  it('refuses an invalid document, deleting a deployment kit, and deleting a kit another extends', async () => {
    const bench = await harness({ kits: { coding: CODING } }, SUPPLIED)
    expect(await refusal(bench.store.save('loop', { name: 'Loop', extends: 'loop' }))).toMatchObject({ code: 'scenario-kit/invalid', details: { reason: 'kit cycle: loop > loop' } })
    expect(await refusal(bench.store.save('orphan', { name: 'Orphan', extends: 'absent' }))).toMatchObject({ code: 'scenario-kit/invalid' })
    expect(await refusal(bench.store.deleteKit('coding'))).toMatchObject({ code: 'scenario-kit/read-only' })
    await bench.store.save('base', { name: 'Base' })
    await bench.store.save('child', { name: 'Child', extends: 'base' })
    expect(await refusal(bench.store.deleteKit('base'))).toMatchObject({ code: 'scenario-kit/in-use', details: { children: ['child'] } })
    await bench.store.deleteKit('child')
    expect((await bench.store.list({})).kits.map(row => row.kit)).toEqual(['base', 'coding'])
  })

  it('refuses every write without a settings service', async () => {
    const bench = await harness({}, SUPPLIED, { settings: false })
    expect((await bench.store.list({})).writable).toBe(false)
    expect(await refusal(bench.store.save('coding', CODING))).toMatchObject({ code: 'scenario-kit/read-only' })
  })
})

describe('project defaults', () => {
  it('stores a private default by Workspace and a shared one in the project, and the private one wins', async () => {
    const bench = await harness({ kits: { coding: CODING, office: { name: 'Office' } } }, SUPPLIED)
    await bench.store.setProjectDefault({ workspaceId: bench.workspace.id, kit: 'office', layer: 'shared' })
    const path = join(bench.project, '.dsh', 'scenario-kit.json')
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, default: 'office' })
    expect((await bench.store.list({ workspaceId: bench.workspace.id })).projectDefault).toEqual({ kit: 'office', layer: 'shared' })
    await bench.store.setProjectDefault({ workspaceId: bench.workspace.id, kit: 'coding', layer: 'private' })
    expect((await bench.store.list({ workspaceId: bench.workspace.id })).projectDefault).toEqual({ kit: 'coding', layer: 'private' })
    await bench.store.setProjectDefault({ workspaceId: bench.workspace.id, kit: null, layer: 'private' })
    await bench.store.setProjectDefault({ workspaceId: bench.workspace.id, kit: null, layer: 'shared' })
    expect((await bench.store.list({ workspaceId: bench.workspace.id })).projectDefault).toBeUndefined()
  })

  it('refuses an invalid shared default file with its path', async () => {
    const bench = await harness({ kits: { coding: CODING } }, SUPPLIED)
    await mkdir(join(bench.project, '.dsh'), { recursive: true })
    const path = join(bench.project, '.dsh', 'scenario-kit.json')
    await writeFile(path, '{"version":2}')
    expect(await refusal(bench.store.list({ workspaceId: bench.workspace.id }))).toMatchObject({ code: 'scenario-kit/invalid-shared-default', details: { path } })
  })

  it('applies the project default to a new blank top-level Session, but not to a subagent child', async () => {
    const bench = await harness({ kits: { coding: CODING }, projectDefaults: { w1: 'coding' } }, SUPPLIED)
    const agent = bench.agent()
    bench.ctx.emit('agent/created', { agent, source: 'startup' })
    await vi.waitFor(() => { expect(bench.presetSelections.get(String(agent.session.id))).toBe('standard') })
    expect(await bench.store.sessionState(agent)).toMatchObject({ kit: 'coding', chosen: false })

    const child = bench.agent(undefined, { origin: 'subagent', parentSession: agent.session.id, delegationDepth: 1 })
    bench.ctx.emit('agent/created', { agent: child, source: 'startup' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect((await bench.store.sessionState(child)).kit).toBeNull()
    // The child shares its parent's lists through the capability library.
    expect(bench.library.layerOf(child.session)).toEqual({ skills: { mode: 'add', items: ['git'], keep: [] } })
  })
})

describe('applying a kit', () => {
  it('records the kit and its expansion, composes a blank Session, adds templates, and refreshes its capability set', async () => {
    const bench = await harness({ kits: { coding: CODING, frontend: FRONTEND }, alwaysOn: { skills: ['office'] } }, SUPPLIED)
    const agent = bench.agent()
    bench.ctx.emit('agent/created', { agent, source: 'startup' })
    const result = await bench.store.apply(agent, 'frontend')
    expect(result).toMatchObject({ kit: 'frontend', agentPreset: 'applied', expansion: { chain: ['frontend', 'coding'] } })
    expect(bench.presetSelections.get(String(agent.session.id))).toBe('standard')
    const templates = await bench.ctx.sessionProjections.register(promptTemplatesProjectionDefinition)
    const stack = (active: string[]) => ({ active, manual: { on: [], off: [], only: false } })
    expect(templates.stateOf(agent.session)).toEqual(stack(['frontend-notes', 'house-style']))
    expect(bench.library.layerOf(agent.session)).toEqual({
      skills: { mode: 'only', items: ['git', 'react'], keep: ['office'] },
      mcp: { mode: 'only', items: ['browser'], keep: [] },
    })
    // A blank Session's model has seen nothing yet, so it is told nothing.
    expect(bench.library.refreshes.at(-1)).toMatchObject({ session: agent.session, notify: [] })

    await bench.store.apply(agent, 'coding')
    expect(templates.stateOf(agent.session)).toEqual(stack(['house-style']))
    await bench.store.apply(agent, null)
    expect(templates.stateOf(agent.session)).toEqual(stack([]))
    expect(bench.library.layerOf(agent.session)).toBeUndefined()
    expect(agent.session.snapshotEvents().flatMap(event => event.type === 'scenario-kit/applied' ? [event.data.kit] : [])).toEqual(['frontend', 'coding', null])
  })

  it('keeps the Agent preset of a started Session and tells its model which listed items changed', async () => {
    const bench = await harness({ kits: { coding: CODING } }, SUPPLIED)
    const agent = bench.agent()
    startTurn(agent.session)
    bench.locked.add(String(agent.session.id))
    expect((await bench.store.apply(agent, 'coding')).agentPreset).toBe('locked')
    expect(bench.library.refreshes.at(-1)?.notify).toEqual([{ kind: 'skill', name: 'git' }])
  })

  it('runs a saved kit that names the removed cordis preset as standard, unless the deployment declares cordis', async () => {
    const kits = { coding: CODING, creator: { ...CODING, agentPreset: 'cordis' } }
    const bench = await harness({ kits }, SUPPLIED)
    const agent = bench.agent()
    expect((await bench.store.apply(agent, 'coding')).agentPreset).toBe('applied')
    expect((await bench.store.apply(agent, 'creator')).agentPreset).toBe('unchanged')

    const declared = await harness({ kits }, { ...SUPPLIED, agentPresets: ['standard', 'cordis'] })
    const other = declared.agent()
    await declared.store.apply(other, 'coding')
    expect((await declared.store.apply(other, 'creator')).agentPreset).toBe('applied')
  })

  it('refuses a kit whose referents are missing before recording anything', async () => {
    const bench = await harness({ kits: { coding: CODING } }, { ...SUPPLIED, agentPresets: [] })
    const agent = bench.agent()
    expect(await refusal(bench.store.apply(agent, 'coding'))).toMatchObject({
      code: 'scenario-kit/missing-referent', details: { kit: 'coding', missing: [{ kind: 'agent-preset', name: 'standard' }] },
    })
    expect(agent.session.snapshotEvents().some(event => event.type === 'scenario-kit/applied')).toBe(false)
  })
})

describe('disposal', () => {
  it('removes its capability-library Session layer when its entry unloads', async () => {
    const bench = await harness({ kits: { coding: CODING } }, SUPPLIED)
    expect(bench.library.providers.size).toBe(1)
    const entry = [...bench.ctx.loader.entries()].find(row => row.options.id === 'scenario-kits')
    await entry?.fiber?.dispose()
    expect(bench.library.providers.size).toBe(0)
  })
})

describe('YAML exchange', () => {
  it('exports a kit with its ancestors and imports it into another deployment with a missing-referent report', async () => {
    const source = await harness({ kits: { coding: CODING, frontend: FRONTEND } }, SUPPLIED)
    const yaml = source.store.exportYaml(['frontend'])
    expect(yaml).toBe(exportKits({ frontend: FRONTEND, coding: CODING }))

    const target = await harness({}, { ...SUPPLIED, mcp: [] })
    const report = await target.store.importYaml({ yaml: `${yaml}  broken:\n    extends: nowhere\n` })
    expect(report.imported).toEqual(['frontend', 'coding'])
    expect(report.skipped.map(entry => entry.kit)).toEqual(['broken'])
    expect(report.skipped[0]?.reason).toMatch(/name/)
    expect(report.missing).toEqual([{ kit: 'frontend', referents: [{ kind: 'mcp', name: 'browser' }] }])

    const again = await target.store.importYaml({ yaml })
    expect(again.skipped.map(entry => entry.reason)).toEqual(['a kit with this id is stored', 'a kit with this id is stored'])
    expect(await refusal(target.store.importYaml({ yaml: 'just text' }))).toMatchObject({ code: 'scenario-kit/invalid-import' })
  })
})
