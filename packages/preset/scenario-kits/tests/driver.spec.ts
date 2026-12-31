/** 把默认套件交给另一个插件决定，以及套件记录的来源标记。 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { promptTemplatesProjectionDefinition, type PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import type { DefaultKitDriver, ScenarioKit } from '../src/index.ts'
import { cleanup, harness, startTurn, type Harness, type Supplied } from './harness.ts'

afterEach(cleanup)

const template = (name: string): PromptPreset => ({ name, rules: [{ kind: 'append', text: name }] })
const KITS: Record<string, ScenarioKit> = {
  coding: { name: 'Coding', agentPreset: 'standard', permission: 'auto', promptTemplates: ['style'], skills: { mode: 'only', items: ['git'] } },
  office: { name: 'Office', promptTemplates: ['letter'] },
}
const SUPPLIED: Supplied = {
  agentPresets: ['standard'], permissions: ['ask', 'auto'], skills: ['git'], promptTemplates: { style: template('Style'), letter: template('Letter') },
}

/** 只记录调用的驱动方。 */
function driver(initial: Record<string, string> = {}) {
  const kits = new Map(Object.entries(initial))
  const calls: string[] = []
  const value: DefaultKitDriver = {
    change: async (agent, work) => {
      calls.push('change')
      const result = await work()
      calls.push(`${String(agent.session.id)}:${String(result.kit)}`)
      return result
    },
    workspaceKit: workspaceId => kits.get(workspaceId),
    setWorkspaceKit: (workspaceId, kit) => {
      if (kit === null) kits.delete(workspaceId)
      else kits.set(workspaceId, kit)
      return Promise.resolve()
    },
    forgetKit: (kit) => {
      calls.push(`forget ${kit}`)
      return Promise.resolve()
    },
  }
  return { calls, kits, value }
}

function created(bench: Harness, agent = bench.agent()): Agent {
  bench.ctx.emit('agent/created', { agent, source: 'startup' })
  return agent
}

function records(agent: Agent) {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'scenario-kit/applied' ? [{ kit: event.data.kit, origin: event.data.origin }] : [])
}

const idle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20))

describe('the origin of a recorded kit', () => {
  it('is the project default for a stamped Session and the user for an applied kit', async () => {
    const bench = await harness({ kits: KITS, projectDefaults: { w1: 'coding' } }, SUPPLIED)
    const agent = created(bench)
    await vi.waitFor(() => { expect(records(agent)).toEqual([{ kit: 'coding', origin: 'default' }]) })
    expect(await bench.store.sessionState(agent)).toMatchObject({ kit: 'coding', chosen: false })
    // 同一个会话重新打开时不再应用一次。
    created(bench, agent)
    await idle()
    expect(records(agent)).toHaveLength(1)
    await bench.store.apply(agent, null)
    expect(await bench.store.sessionState(agent)).toMatchObject({ kit: null, chosen: true })
  })

  it('reads a record of an earlier build as the user\'s and removes the template toggles it left at the next switch', async () => {
    const bench = await harness({ kits: KITS }, SUPPLIED)
    const templates = await bench.ctx.sessionProjections.register(promptTemplatesProjectionDefinition)
    const agent = bench.agent()
    const expansion = { chain: ['coding'], promptTemplates: ['style', 'gone'] }
    agent.session.append('scenario-kit/applied', { kit: 'coding', expansion })
    agent.session.append('prompt-preset/active', { active: ['style'], manual: { on: ['style'], off: [], only: false } })
    created(bench, agent)
    expect(await bench.store.sessionState(agent)).toMatchObject({ kit: 'coding', chosen: true })
    await bench.store.apply(agent, 'office')
    expect(templates.stateOf(agent.session)).toEqual({ active: ['letter'], manual: { on: [], off: [], only: false } })
    // 新记录之后手动打开的模板属于用户，再换套件时保留。
    await bench.ctx.promptPresets.toggle(agent, 'letter', 'on')
    await bench.store.apply(agent, 'coding')
    expect(templates.stateOf(agent.session)).toMatchObject({ active: ['letter', 'style'], manual: { on: ['letter'] } })
  })
})

describe('default kits driven by another plugin', () => {
  it('stops the project default and the templates while held, and resumes both afterwards', async () => {
    const bench = await harness({ kits: KITS, projectDefaults: { w1: 'coding' } }, SUPPLIED)
    const kits = bench.store.driveDefaults(driver().value)
    expect(() => bench.store.driveDefaults(driver().value)).toThrow(/already drives/)
    const held = created(bench)
    await idle()
    expect(records(held)).toEqual([])

    await kits.recordDefault(held, 'coding', { withoutPermission: false })
    expect(bench.presetSelections.size).toBe(0)
    expect(bench.permissions.size).toBe(0)
    expect(held.session.snapshotEvents().some(event => event.type === 'prompt-preset/active')).toBe(false)
    expect(bench.library.layerOf(held.session)).toEqual({ skills: { mode: 'only', items: ['git'], keep: [] } })

    kits.dispose()
    kits.dispose()
    const free = created(bench)
    await vi.waitFor(() => { expect(records(free)).toEqual([{ kit: 'coding', origin: 'default' }]) })
    await vi.waitFor(() => { expect(bench.presetSelections.get(String(free.session.id))).toBe('standard') })
    await bench.store.apply(free, 'coding')
    expect(free.session.snapshotEvents().filter(event => event.type === 'prompt-preset/active').at(-1)?.data.active).toEqual(['style'])
  })

  it('records a default only for a blank Session whose user picked no kit, and only when it changes', async () => {
    const bench = await harness({ kits: KITS }, SUPPLIED)
    const kits = bench.store.driveDefaults(driver().value)
    const agent = bench.agent()
    expect(await kits.recordDefault(agent, null, { withoutPermission: false })).toBe(false)
    expect(records(agent)).toEqual([])
    expect(await kits.recordDefault(agent, 'coding', { withoutPermission: true })).toBe(true)
    expect(await kits.recordDefault(agent, 'coding', { withoutPermission: true })).toBe(false)
    expect(records(agent)).toHaveLength(1)
    expect(kits.recordOf(agent.session)).toMatchObject({ kit: 'coding', chosen: false })
    expect(kits.recordOf(agent.session).expansion?.permission).toBeUndefined()
    await kits.recordDefault(agent, 'coding', { withoutPermission: false })
    expect(kits.recordOf(agent.session).expansion?.permission).toBe('auto')

    startTurn(agent.session)
    await kits.recordDefault(agent, null, { withoutPermission: false })
    expect(kits.recordOf(agent.session).kit).toBe('coding')

    // 旧版记录的套件已经用手动开关打开了自己的模板，驱动方不能再添加一次。
    const older = bench.agent()
    older.session.append('scenario-kit/applied', { kit: 'coding', expansion: { chain: ['coding'], promptTemplates: ['style'] } })
    expect(kits.recordOf(older.session)).toMatchObject({ kit: 'coding', chosen: true, expansion: { promptTemplates: [] } })

    const picked = bench.agent()
    await bench.store.apply(picked, null)
    await kits.recordDefault(picked, 'coding', { withoutPermission: false })
    expect(records(picked)).toEqual([{ kit: null, origin: 'user' }])
  })

  it('runs a choice of the user inside the driver', async () => {
    const bench = await harness({ kits: KITS }, SUPPLIED)
    const double = driver()
    bench.store.driveDefaults(double.value)
    const agent = bench.agent('picked')
    expect(await bench.store.apply(agent, 'coding')).toMatchObject({ kit: 'coding', agentPreset: 'applied', permission: 'applied' })
    expect(double.calls).toEqual(['change', 'picked:coding'])
    expect(records(agent)).toEqual([{ kit: 'coding', origin: 'user' }])
  })

  it('reads and writes the private default through the driver, which ranks above the project file', async () => {
    const bench = await harness({ kits: KITS, projectDefaults: { w2: 'coding' } }, SUPPLIED)
    const { id: workspaceId } = bench.workspace
    await bench.store.setProjectDefault({ workspaceId, kit: 'coding', layer: 'private' })
    const double = driver({ w1: 'office' })
    const kits = bench.store.driveDefaults(double.value)
    const projectDefault = async () => (await bench.store.list({ workspaceId })).projectDefault
    await mkdir(join(bench.project, '.dsh'), { recursive: true })
    await writeFile(join(bench.project, '.dsh', 'scenario-kit.json'), '{"version":1,"default":"coding"}')
    expect(await projectDefault()).toEqual({ kit: 'office', layer: 'private' })
    expect(await kits.sharedDefault(workspaceId)).toBe('coding')
    double.kits.set('w1', '')
    expect(await projectDefault()).toBeUndefined()
    await bench.store.setProjectDefault({ workspaceId, kit: null, layer: 'private' })
    expect(await projectDefault()).toEqual({ kit: 'coding', layer: 'shared' })
    await bench.store.setProjectDefault({ workspaceId, kit: 'coding', layer: 'private' })
    expect([...double.kits]).toEqual([['w1', 'coding']])

    expect(kits.privateDefaults()).toEqual({ w1: 'coding', w2: 'coding' })
    await kits.clearPrivateDefaults()
    // 部署提供的默认值不能从用户的设置里清除。
    expect(kits.privateDefaults()).toEqual({ w2: 'coding' })
    const { revision } = await bench.store.list({})
    await kits.clearPrivateDefaults()
    expect((await bench.store.list({})).revision).toBe(revision)
    await bench.store.save('extra', { name: 'Extra' })
    await bench.store.deleteKit('extra')
    expect(double.calls).toEqual(['forget extra'])
  })

  it('expands every kit with a draft in place, and checks an expansion', async () => {
    const bench = await harness({ kits: { ...KITS, child: { name: 'Child', includes: ['coding'] } } }, SUPPLIED)
    const kits = bench.store.driveDefaults(driver().value)
    expect(Object.keys(kits.expansions())).toEqual(['coding', 'office', 'child'])
    const drafted = kits.expansions({ kit: 'coding', document: { name: 'Coding', permission: 'gone', mcp: { mode: 'add', items: ['tool'] } } })
    expect(drafted.child).toEqual({ chain: ['child', 'coding'], permission: 'gone', promptTemplates: [], mcp: { mode: 'add', items: ['tool'] } })
    expect(() => kits.expansions({ kit: 'coding', document: { name: 'Coding', includes: ['child'] } })).toThrow(/scenario kit "coding" is unusable/)
    const child = drafted.child!
    const missing = [{ kind: 'permission', name: 'gone' }, { kind: 'mcp', name: 'tool' }]
    expect(await kits.blocking(child, bench.workspace.id)).toEqual(missing)
    expect(await kits.inspect(child, undefined)).toMatchObject({ expansion: child, missing })
    expect(kits.capabilityLayer(child)).toEqual({ mcp: { mode: 'add', items: ['tool'], keep: [] } })
  })
})
