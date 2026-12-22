import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import { KitSeatController, KitPageController, documentOf } from '../src/client/kit-store.ts'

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
function bench(options: { unavailable?: boolean; refuse?: boolean; conflict?: boolean } = {}) {
  let kits: readonly ScenarioKitRow[] = [CODING]
  let revision = 3
  const change = (next: readonly ScenarioKitRow[], at: number): void => {
    kits = next
    revision = at
  }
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
        : { ok: true as const, value: { kits, workspaceId: WORKSPACE, projectDefault: { kit: 'coding', layer: 'shared' }, revision, writable: true, maxKits: 64 } })
    },
    apply: (_session: string, kit: string | null) => {
      calls.push(`apply:${String(kit)}`)
      return options.refuse === true ? Promise.resolve(fail('scenario-kit/missing-referent', 'missing Skill "git"')) : ok({ kit, expansion: null, agentPreset: 'none' })
    },
    setProjectDefault: (request: { kit: string | null; layer: string }) => {
      calls.push(`default:${String(request.kit)}:${request.layer}`)
      return ok(undefined)
    },
    preview: (kit: string, _document: unknown, scope: { workspaceId?: string }) => {
      calls.push(`preview:${kit}:${scope.workspaceId ?? ''}`)
      return options.refuse === true ? Promise.resolve(fail('scenario-kit/invalid', 'choose skills.mode')) : ok(CODING)
    },
    save: (kit: string, document: unknown, revision: number) => {
      calls.push(`save:${kit}:${String(revision)}:${JSON.stringify(document)}`)
      if (options.conflict === true) return Promise.resolve(fail('scenario-kit/conflict', 'moved'))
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
  return { ctx, calls, remote, change, options }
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
  it('offers discovered resources for the selected project without losing saved names', async () => {
    const { ctx, remote } = bench()
    ctx.provide('librarySelection', { workspaceId: WORKSPACE })
    const requests: object[] = []
    remote.provideNamespaces({ capabilityLibrary: { list: (request: object) => {
      requests.push(request)
      return Promise.resolve({ ok: true, value: { items: [
        { kind: 'skill', name: 'review', description: 'Read drafts', present: true, effective: false },
        { kind: 'skill', name: 'obsolete', present: false },
        { kind: 'mcp', name: 'reports', present: true },
      ] } })
    } } })
    const page = new KitPageController(ctx)
    await page.load()
    expect(requests).toEqual([])
    await page.edit('coding')
    expect(requests).toEqual([{ workspaceId: WORKSPACE }])
    expect(page.store.getSnapshot()).toMatchObject({
      resources: { status: 'ready', skills: [{ name: 'review', description: 'Read drafts' }], mcp: [{ name: 'reports' }] },
      draft: { skills: { mode: 'only', items: ['git'] } },
    })
  })

  it('ignores a late resource list from a closed editor', async () => {
    const { ctx, remote } = bench()
    const delayed = Promise.withResolvers<object>()
    let first = true
    remote.provideNamespaces({ capabilityLibrary: { list: () => {
      if (!first) return Promise.resolve({ ok: false, error: { message: 'Permission denied' } })
      first = false
      return delayed.promise
    } } })
    const page = new KitPageController(ctx)
    await page.load()
    const pending = page.beginCreate()
    page.close()
    await page.beginCreate()
    page.patch({ name: 'New kit' })
    delayed.resolve({ ok: true, value: { items: [] } })
    await pending
    expect(page.store.getSnapshot()).toMatchObject({
      resources: { status: 'error', message: 'Permission denied' }, draft: { name: 'New kit' },
    })
  })

  it('previews a draft using the project selected in the library', async () => {
    const { ctx, calls } = bench()
    ctx.provide('librarySelection', { workspaceId: WORKSPACE })
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    // The stored kit's own expansion shows until the first edit.
    expect(page.store.getSnapshot().preview).toMatchObject({ status: 'ready', value: { expansion: CODING.expansion } })
    page.patch({ description: 'Writes code' })
    await vi.waitFor(() => { expect(calls).toEqual(['list:w1', 'preview:coding:w1']) })
  })

  it('reads kits with the presets and templates the editor offers', async () => {
    const { ctx } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    expect(page.store.getSnapshot()).toMatchObject({
      status: 'ready', revision: 3, writable: true,
      agentPresets: [{ id: 'standard', name: 'Standard' }],
      promptTemplates: [{ id: 'terse', name: 'Terse' }],
    })
  })

  it('hides the page without a kit store', async () => {
    const { ctx } = bench({ unavailable: true })
    const page = new KitPageController(ctx)
    await page.load()
    expect(page.store.getSnapshot().status).toBe('unavailable')
  })

  it('blocks a draft with a bad or taken id or no name, then saves with the read revision', async () => {
    const { ctx, calls } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    await page.beginCreate()
    page.patch({ id: 'Bad id' })
    expect(page.blocker()).toBe('field.idInvalid')
    page.patch({ id: 'coding' })
    expect(page.blocker()).toBe('field.idTaken')
    page.patch({ id: 'frontend' })
    expect(page.blocker()).toBe('field.nameRequired')
    page.patch({ name: 'Frontend', includes: ['coding'], skills: { mode: 'add', items: ['react', 'vite'] } })
    expect(page.blocker()).toBeUndefined()
    await page.save()
    expect(calls).toContain('save:frontend:3:{"name":"Frontend","includes":["coding"],"skills":{"mode":"add","items":["react","vite"]}}')
    // The new kit's page stays open, and its id is fixed from here on.
    expect(page.store.getSnapshot()).toMatchObject({
      draft: { id: 'frontend', creating: false, dirty: false }, notice: { kind: 'created', name: 'Frontend' },
    })
    page.dismissNotice()
    expect(page.store.getSnapshot().notice).toBeNull()
  })

  it('edits mixed references in one ordered list', async () => {
    const { ctx, calls } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    const row = { ...CODING, document: { ...CODING.document, extends: 'base', includes: ['extra'] } }
    page.store.set({ ...page.store.getSnapshot(), rows: [row] })
    await page.edit('coding')
    expect(page.store.getSnapshot().draft?.includes).toEqual(['base', 'extra'])
    page.patch({ includes: ['extra', 'base'] })
    await vi.waitFor(() => { expect(calls).toContain('preview:coding:') })
    await vi.waitFor(() => { expect(page.store.getSnapshot().preview).toMatchObject({ status: 'ready', value: { expansion: CODING.expansion } }) })
    await page.save()
    expect(calls.find(call => call.startsWith('save:'))).toContain('"includes":["extra","base"]')
    expect(calls.join(' ')).not.toContain('extends')
  })

  it('keeps the draft open with the refusal when the Host rejects it', async () => {
    const { ctx } = bench({ refuse: true })
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    expect(page.store.getSnapshot().draft).toMatchObject({
      id: 'coding', creating: false, agentPreset: 'standard', skills: { mode: 'only', items: ['git'] },
    })
    await page.save()
    expect(page.store.getSnapshot()).toMatchObject({ saveError: 'bad kit', saving: false, notice: null })
    page.patch({ name: 'Code' })
    expect(page.store.getSnapshot().saveError).toBeNull()
    await vi.waitFor(() => {
      expect(page.store.getSnapshot().preview).toEqual({ status: 'error', value: null, error: 'choose skills.mode' })
    })
  })

  it('asks before leaving a changed draft, and closes an unchanged one at once', async () => {
    const { ctx } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    page.close()
    expect(page.store.getSnapshot()).toMatchObject({ draft: null, pendingClose: null })

    await page.edit('coding')
    page.patch({ name: 'Code' })
    page.close()
    expect(page.store.getSnapshot()).toMatchObject({ draft: { name: 'Code' }, pendingClose: 'list' })
    page.cancelClose()
    expect(page.store.getSnapshot()).toMatchObject({ draft: { name: 'Code' }, pendingClose: null })
    page.close()
    page.confirmClose()
    expect(page.store.getSnapshot()).toMatchObject({ draft: null, pendingClose: null })
    page.close()
    expect(page.store.getSnapshot().pendingClose).toBeNull()
  })

  it('discards edits back to the stored kit, and gives up a new one', async () => {
    const { ctx } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    page.discard()
    await page.edit('coding')
    page.patch({ name: 'Code', agentPreset: '' })
    page.discard()
    expect(page.store.getSnapshot()).toMatchObject({ draft: { name: 'Code' }, pendingClose: 'stored' })
    page.confirmClose()
    expect(page.store.getSnapshot()).toMatchObject({
      draft: { id: 'coding', name: 'Coding', agentPreset: 'standard', dirty: false }, pendingClose: null,
    })

    await page.beginCreate()
    page.patch({ id: 'frontend' })
    page.discard()
    page.confirmClose()
    expect(page.store.getSnapshot().draft).toBeNull()
    // A new kit that nobody has typed into has nothing to ask about.
    await page.beginCreate()
    page.discard()
    expect(page.store.getSnapshot()).toMatchObject({ draft: null, pendingClose: null })
    page.dispose()
  })

  it('follows a roster that changes under a kit without edits', async () => {
    const { ctx, change } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    change([{ ...CODING, document: { ...CODING.document, name: 'Theirs' } }], 4)
    await page.load()
    expect(page.store.getSnapshot().draft).toMatchObject({ name: 'Theirs', revision: 4 })
    change([], 5)
    await page.load()
    expect(page.store.getSnapshot().draft).toBeNull()
  })

  it('saves edits over changes to other kits, and not over a change to this one', async () => {
    const { ctx, calls, change, options } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    page.patch({ name: 'Mine' })
    change([CODING, { ...CODING, kit: 'web' }], 4)
    await page.load()
    expect(page.store.getSnapshot().draft).toMatchObject({ name: 'Mine', revision: 4 })
    options.conflict = true
    change([{ ...CODING, document: { ...CODING.document, name: 'Theirs' } }], 5)
    await page.save()
    expect(calls.filter(call => call.startsWith('save:'))).toEqual([expect.stringContaining('save:coding:4:')])
    expect(page.store.getSnapshot()).toMatchObject({ saveConflict: true, draft: { name: 'Mine', revision: 4 } })
    page.discard()
    page.confirmClose()
    expect(page.store.getSnapshot()).toMatchObject({ saveConflict: false, draft: { name: 'Theirs', revision: 5 } })

    page.patch({ name: 'Mine' })
    change([], 6)
    await page.load()
    expect(page.store.getSnapshot().draft).toMatchObject({ name: 'Mine' })
    page.discard()
    page.confirmClose()
    expect(page.store.getSnapshot().draft).toBeNull()
    page.dispose()
  })

  it('previews a kit without an id or a name under one that no stored kit has', async () => {
    const { ctx, calls } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    page.store.set({ ...page.store.getSnapshot(), rows: [CODING, { ...CODING, kit: 'new-kit' }] })
    await page.beginCreate()
    await vi.waitFor(() => { expect(calls).toContain('preview:new-kit-2:') })
    page.dispose()
  })

  it('drops a preview answer that a newer edit has overtaken', async () => {
    const { ctx, remote } = bench()
    const answers: Array<(value: object) => void> = []
    const scenarioKits = Reflect.get(remote, 'scenarioKits') as object
    Object.assign(scenarioKits, { preview: () => new Promise((resolve) => { answers.push(resolve) }) })
    const page = new KitPageController(ctx)
    await page.load()
    await page.beginCreate()
    await vi.waitFor(() => { expect(answers).toHaveLength(1) })
    page.patch({ name: 'Office' })
    await vi.waitFor(() => { expect(answers).toHaveLength(2) })
    answers[1]!({ ok: true, value: CODING })
    await vi.waitFor(() => { expect(page.store.getSnapshot().preview.status).toBe('ready') })
    answers[0]!({ ok: false, error: { message: 'too late' } })
    await Promise.resolve()
    expect(page.store.getSnapshot().preview).toMatchObject({ status: 'ready', error: null })
  })

  it('reads again after an outside change once the page has been shown, and keeps the draft', async () => {
    const { ctx, calls } = bench()
    const page = new KitPageController(ctx)
    await page.reload()
    expect(calls).toEqual([])
    await page.load()
    await page.reload()
    expect(calls).toEqual(['list:', 'list:'])
    await page.edit('coding')
    page.patch({ name: 'Code' })
    await page.reload()
    expect(page.store.getSnapshot().draft).toMatchObject({ name: 'Code', dirty: true })
    await vi.waitFor(() => { expect(calls).toContain('preview:coding:') })
  })

  it('keeps the failure of a roster read, and refuses edits while read-only', async () => {
    const { ctx, remote } = bench()
    const scenarioKits = Reflect.get(remote, 'scenarioKits') as object
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    page.store.set({ ...page.store.getSnapshot(), writable: false })
    page.patch({ name: 'Code' })
    expect(page.store.getSnapshot().draft).toMatchObject({ name: 'Coding', dirty: false })
    Object.assign(scenarioKits, { list: () => Promise.resolve({ ok: false, error: { code: 'internal', message: 'offline' } }) })
    await page.load()
    expect(page.store.getSnapshot()).toMatchObject({ status: 'error', error: 'offline' })
  })

  it('deletes after confirmation and imports with a missing-referent report', async () => {
    const { ctx, calls } = bench()
    const page = new KitPageController(ctx)
    await page.load()
    page.confirmDelete('coding')
    await page.remove()
    expect(calls).toContain('delete:coding')
    expect(page.store.getSnapshot()).toMatchObject({ pendingDelete: null, notice: { kind: 'deleted', name: 'Coding' } })

    page.beginImport()
    page.patchImport({ yaml: 'kits: {}', replace: true })
    await page.runImport()
    expect(calls).toContain('import:true')
    expect(page.store.getSnapshot().importer?.report?.missing).toEqual([{ kit: 'office', referents: [{ kind: 'skill', name: 'office' }] }])
    page.closeImport()
    expect(page.store.getSnapshot().importer).toBeNull()
    expect(await page.exportYaml(['coding'])).toBe('kits: coding')
  })

  it('closes the page of a deleted kit, and reports a refused delete or export', async () => {
    const { ctx, remote } = bench()
    const scenarioKits = Reflect.get(remote, 'scenarioKits') as object
    const page = new KitPageController(ctx)
    await page.load()
    await page.edit('coding')
    page.confirmDelete('coding')
    await page.remove()
    expect(page.store.getSnapshot().draft).toBeNull()

    const refusal = () => Promise.resolve({ ok: false, error: { message: 'in use' } })
    Object.assign(scenarioKits, { deleteKit: refusal, exportYaml: refusal })
    page.dismissNotice()
    page.confirmDelete('coding')
    await page.remove()
    expect(page.store.getSnapshot()).toMatchObject({ error: 'in use', notice: null })
    expect(await page.exportYaml([])).toBeUndefined()
  })

  it('leaves blank optional fields out of the stored document', () => {
    expect(documentOf({
      id: 'x', creating: true, dirty: true, revision: 1, name: ' Office ', description: ' ', icon: '', includes: [], agentPreset: '',
      promptTemplates: [], skills: { mode: 'unset', items: ['ignored'] }, mcp: { mode: 'only', items: [] },
    })).toEqual({ name: 'Office', mcp: { mode: 'only', items: [] } })
  })
})
