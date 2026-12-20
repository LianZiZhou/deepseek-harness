import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import { KitSeatController, KitSectionController, documentOf } from '../src/client/kit-store.ts'

const SESSION = SessionId('task')
const WORKSPACE = 'w1' as never

const CODING: ScenarioKitRow = {
  kit: 'coding',
  document: { name: 'Coding', agentPreset: 'standard', skills: { mode: 'only', items: ['git'] } },
  expansion: { chain: ['coding'], agentPreset: 'standard', promptTemplates: [], skills: { mode: 'only', items: ['git'] } },
  missing: [],
  source: 'user',
}

/** The Remote double, with every call recorded. */
function bench(options: { unavailable?: boolean; refuse?: boolean } = {}) {
  const ctx = new Context()
  const calls: string[] = []
  const fail = (code: string, message: string) => ({ ok: false as const, error: new RemoteError(code as never, message, {} as never) })
  const ok = <V>(value: V) => Promise.resolve({ ok: true as const, value })
  const scenarioKits = {
    sessionState: (session: string) => {
      calls.push(`state:${session}`)
      return ok({ kit: null, expansion: null, workspaceId: WORKSPACE })
    },
    list: (request: { workspaceId?: string }) => {
      calls.push(`list:${request.workspaceId ?? ''}`)
      return Promise.resolve(options.unavailable === true
        ? fail('gateway/invocation-unavailable', 'no store')
        : { ok: true as const, value: { kits: [CODING], workspaceId: WORKSPACE, projectDefault: { kit: 'coding', layer: 'shared' }, revision: 3, writable: true, maxKits: 64 } })
    },
    apply: (_session: string, kit: string | null) => {
      calls.push(`apply:${String(kit)}`)
      return options.refuse === true ? Promise.resolve(fail('scenario-kit/missing-referent', 'missing Skill "git"')) : ok({ kit, expansion: null, agentPreset: 'none' })
    },
    setProjectDefault: (request: { kit: string | null; layer: string }) => {
      calls.push(`default:${String(request.kit)}:${request.layer}`)
      return ok(undefined)
    },
    save: (kit: string, document: unknown, revision: number) => {
      calls.push(`save:${kit}:${String(revision)}:${JSON.stringify(document)}`)
      return options.refuse === true ? Promise.resolve(fail('scenario-kit/invalid', 'bad kit')) : ok(CODING)
    },
    deleteKit: (kit: string) => {
      calls.push(`delete:${kit}`)
      return ok(undefined)
    },
    exportYaml: (kits: readonly string[]) => ok(`kits: ${kits.join(',')}`),
    importYaml: (request: { yaml: string; replace: boolean }) => {
      calls.push(`import:${String(request.replace)}`)
      return ok({ imported: ['office'], skipped: [], missing: [{ kit: 'office', referents: [{ kind: 'skill', name: 'office' }] }] })
    },
  }
  const agentPresets = { list: () => ok({ presets: [{ id: 'standard', name: 'Standard' }] }) }
  const promptPresets = { list: () => ok({ presets: [{ promptPreset: 'terse', name: 'Terse' }] }) }
  const remote = new TestRemote(ctx, {})
  Object.assign(remote, { scenarioKits, agentPresets })
  ctx.provide('remote.promptPresets', promptPresets as never)
  return { ctx, calls }
}

describe('the kit picker controller', () => {
  it('reads the roster for the Session Workspace with its project default', async () => {
    const { ctx, calls } = bench()
    const seat = new KitSeatController(ctx, () => SESSION)
    await seat.load()
    expect(calls).toEqual(['state:task', 'list:w1'])
    expect(seat.store.getSnapshot()).toMatchObject({
      status: 'ready', workspaceId: 'w1', projectDefault: { kit: 'coding', layer: 'shared' },
    })
    expect(seat.store.getSnapshot().rows.map(row => row.kit)).toEqual(['coding'])
  })

  it('renders nothing when the deployment composes no kit store', async () => {
    const { ctx } = bench({ unavailable: true })
    const seat = new KitSeatController(ctx, () => SESSION)
    await seat.load()
    expect(seat.store.getSnapshot()).toMatchObject({ status: 'unavailable', rows: [] })
  })

  it('does not read without a bound Session', async () => {
    const { ctx, calls } = bench()
    await new KitSeatController(ctx, () => undefined).load()
    expect(calls).toEqual([])
  })

  it('applies and clears a kit, and keeps a refusal for the banner', async () => {
    const { ctx, calls } = bench()
    const seat = new KitSeatController(ctx, () => SESSION)
    await seat.select('coding')
    await seat.select(null)
    expect(calls).toEqual(['apply:coding', 'apply:null'])
    expect(seat.store.getSnapshot().error).toBeNull()

    const refused = bench({ refuse: true })
    const refusedSeat = new KitSeatController(refused.ctx, () => SESSION)
    await refusedSeat.select('coding')
    expect(refusedSeat.store.getSnapshot()).toMatchObject({ busy: false, error: 'missing Skill "git"' })
    refusedSeat.clearError()
    expect(refusedSeat.store.getSnapshot().error).toBeNull()
  })

  it('writes the project default to the chosen layer once the Workspace is known', async () => {
    const { ctx, calls } = bench()
    const seat = new KitSeatController(ctx, () => SESSION)
    await seat.setDefault('coding', 'private')
    expect(calls).toEqual([])
    await seat.load()
    await seat.setDefault('coding', 'private')
    await seat.setDefault(null, 'shared')
    expect(calls.filter(call => call.startsWith('default:'))).toEqual(['default:coding:private', 'default:null:shared'])
  })
})

describe('the Scenario kits page controller', () => {
  it('reads kits with the presets and templates the editor offers', async () => {
    const { ctx } = bench()
    const section = new KitSectionController(ctx)
    await section.load()
    expect(section.store.getSnapshot()).toMatchObject({
      status: 'ready', revision: 3, writable: true,
      agentPresets: [{ id: 'standard', name: 'Standard' }],
      promptTemplates: [{ id: 'terse', name: 'Terse' }],
    })
  })

  it('hides the page without a kit store', async () => {
    const { ctx } = bench({ unavailable: true })
    const section = new KitSectionController(ctx)
    await section.load()
    expect(section.store.getSnapshot().status).toBe('unavailable')
  })

  it('blocks a draft with a bad or taken id or no name, then saves with the read revision', async () => {
    const { ctx, calls } = bench()
    const section = new KitSectionController(ctx)
    await section.load()
    section.beginCreate()
    section.patch({ id: 'Bad id' })
    expect(section.blocker()).toBe('field.idInvalid')
    section.patch({ id: 'coding' })
    expect(section.blocker()).toBe('field.idTaken')
    section.patch({ id: 'frontend' })
    expect(section.blocker()).toBe('field.name')
    section.patch({ name: 'Frontend', extends: 'coding', skills: { mode: 'add', text: 'react\n\nreact\n vite ' } })
    expect(section.blocker()).toBeUndefined()
    await section.save()
    expect(calls).toContain('save:frontend:3:{"name":"Frontend","extends":"coding","skills":{"mode":"add","items":["react","vite"]}}')
    expect(section.store.getSnapshot().draft).toBeNull()
  })

  it('keeps the draft open with the refusal when the Host rejects it', async () => {
    const { ctx } = bench({ refuse: true })
    const section = new KitSectionController(ctx)
    await section.load()
    section.edit('coding')
    expect(section.store.getSnapshot().draft).toMatchObject({
      id: 'coding', creating: false, agentPreset: 'standard', skills: { mode: 'only', text: 'git' },
    })
    await section.save()
    expect(section.store.getSnapshot()).toMatchObject({ draftError: 'bad kit', saving: false })
    section.cancel()
    expect(section.store.getSnapshot().draft).toBeNull()
  })

  it('deletes after confirmation and imports with a missing-referent report', async () => {
    const { ctx, calls } = bench()
    const section = new KitSectionController(ctx)
    await section.load()
    section.confirmDelete('coding')
    await section.remove()
    expect(calls).toContain('delete:coding')
    expect(section.store.getSnapshot().pendingDelete).toBeNull()

    section.beginImport()
    section.patchImport({ yaml: 'kits: {}', replace: true })
    await section.runImport()
    expect(calls).toContain('import:true')
    expect(section.store.getSnapshot().importer?.report?.missing).toEqual([{ kit: 'office', referents: [{ kind: 'skill', name: 'office' }] }])
    section.closeImport()
    expect(section.store.getSnapshot().importer).toBeNull()
    expect(await section.exportYaml(['coding'])).toBe('kits: coding')
  })

  it('leaves blank optional fields out of the stored document', () => {
    expect(documentOf({
      id: 'x', creating: true, name: ' Office ', description: ' ', icon: '', extends: '', agentPreset: '',
      promptTemplates: [], skills: { mode: 'unset', text: 'ignored' }, mcp: { mode: 'only', text: '' },
    })).toEqual({ name: 'Office', mcp: { mode: 'only', items: [] } })
  })
})
