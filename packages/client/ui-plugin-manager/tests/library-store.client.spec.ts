import { Context } from '@deepseek-ai/cordis'
import type {
  CapabilityListValue, CapabilitySkillUpdatesValue, CapabilityUpdateSkillsValue, ConfiguredMcpList, ProjectMcpDefinitionHash,
  CapabilityRestoreSkillsValue, CapabilitySkillSwitchValue, CapabilitySkillTrashValue, ProjectMcpListValue, SkillTrashId,
} from '@deepseek-ai/dsh-api-remotes/client'
import { emptyDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import type { WorkspaceId, WorkspaceSnapshot, WorkspaceSource } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createLibraryPreferences, LibraryController } from '../src/client/library-store.ts'
import { item } from './library-fixture.client.ts'

type Refused = { ok: false; error: { code: string; message: string } }
type Answer<T> = { ok: true; value: T } | Refused

const APP = 'w-app' as WorkspaceId
const workspaces: WorkspaceSource = createSnapshotStore<WorkspaceSnapshot>({
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
})

/** Resolves after every promise reaction queued so far has run. */
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve) })

function bench(listed: CapabilityListValue = { items: [item('skill', 'pdf'), item('mcp', 'github')] }) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const list = vi.fn((_request: unknown): Promise<Answer<CapabilityListValue>> => Promise.resolve({ ok: true, value: listed }))
  const setGlobalEnabled = vi.fn((_request: unknown): Promise<Answer<void>> => Promise.resolve({ ok: true, value: undefined }))
  const setSkillSwitch = vi.fn((_request: unknown): Promise<Answer<CapabilitySkillSwitchValue>> =>
    Promise.resolve({ ok: true, value: { changed: ['pdf'], skipped: [] } }))
  const listSkillTrash = vi.fn((_request: unknown): Promise<Answer<CapabilitySkillTrashValue>> =>
    Promise.resolve({ ok: true, value: { skills: [] } }))
  const restoreSkills = vi.fn((_request: unknown): Promise<Answer<CapabilityRestoreSkillsValue>> =>
    Promise.resolve({ ok: true, value: { restored: ['pdf'], failures: [] } }))
  const setProjectOverride = vi.fn((_request: unknown): Promise<Answer<void>> => Promise.resolve({ ok: true, value: undefined }))
  const removeSkills = vi.fn((_request: unknown): Promise<Answer<{ removed: string[]; failures: { name: string; reason: string }[] }>> =>
    Promise.resolve({ ok: true, value: { removed: ['pdf'], failures: [{ name: 'shipped', reason: 'not-removable' }] } }))
  const configured: ConfiguredMcpList = {
    available: true, revision: 4,
    servers: [{ name: 'github', entry: { transport: 'stdio', command: 'npx' }, enabled: true, inherited: false, removable: true }],
  }
  const configuredMcp = vi.fn((): Promise<Answer<ConfiguredMcpList>> => Promise.resolve({ ok: true, value: configured }))
  const project: ProjectMcpListValue = {
    workspaceId: APP, projectRoot: '/work/app', path: '/work/app/.dsh/mcp.json', importPath: '/work/app/.mcp.json', importable: ['docs'],
    servers: [{ name: 'repo-db', definition: { transport: 'stdio', command: 'node', args: ['db.js'], env: {} }, hash: 'sha256:1' as ProjectMcpDefinitionHash, trust: 'untrusted', mounted: false }],
  }
  const projectMcp = vi.fn((_request: unknown): Promise<Answer<ProjectMcpListValue>> => Promise.resolve({ ok: true, value: project }))
  const ok = (): Promise<Answer<void>> => Promise.resolve({ ok: true, value: undefined })
  const saveMcpServer = vi.fn((_request: unknown) => ok())
  const removeMcpServer = vi.fn((_request: unknown) => ok())
  const trustProjectMcp = vi.fn((_request: unknown) => ok())
  const revokeProjectMcp = vi.fn((_request: unknown) => ok())
  const importProjectMcp = vi.fn((_request: unknown): Promise<Answer<{ imported: string[]; skipped: never[] }>> =>
    Promise.resolve({ ok: true, value: { imported: ['docs'], skipped: [] } }))
  const checkSkillUpdates = vi.fn((_request: unknown): Promise<Answer<CapabilitySkillUpdatesValue>> => Promise.resolve({ ok: true, value: {
    skills: [{ name: 'pdf', state: 'update-available' }, { name: 'notes', state: 'failed', message: 'git ls-remote exited with code 128' }],
  } }))
  const updateSkills = vi.fn((_request: unknown): Promise<Answer<CapabilityUpdateSkillsValue>> =>
    Promise.resolve({ ok: true, value: { updated: ['pdf'], failures: [] } }))
  new TestRemote(ctx, { capabilityLibrary: {
    setSkillSwitch, listSkillTrash, restoreSkills,
    list, setGlobalEnabled, setProjectOverride, removeSkills, configuredMcp, projectMcp, saveMcpServer, removeMcpServer,
    trustProjectMcp, revokeProjectMcp, importProjectMcp, checkSkillUpdates, updateSkills,
  } })
  const controller = new LibraryController(ctx, createLibraryPreferences())
  return {
    controller, face: controller.face(workspaces), list, setGlobalEnabled, setProjectOverride, removeSkills, configuredMcp, projectMcp,
    setSkillSwitch, listSkillTrash, restoreSkills,
    saveMcpServer, removeMcpServer, trustProjectMcp, revokeProjectMcp, importProjectMcp, checkSkillUpdates, updateSkills,
  }
}

it('reads the listing once with seven days of call counts, for the chosen project', async () => {
  const { face, list } = bench({ workspaceId: APP, projectRoot: '/work/app', items: [item('skill', 'pdf')] })
  face.ensure()
  face.ensure()
  await settled()
  expect(list).toHaveBeenCalledTimes(1)
  expect(list).toHaveBeenLastCalledWith({ days: 7 })
  face.setProject(APP)
  await settled()
  expect(list).toHaveBeenLastCalledWith({ workspaceId: APP, days: 7 })
  expect(face.hooks.library.getSnapshot()).toMatchObject({ status: 'ready', workspaceId: APP, projectRoot: '/work/app' })
})

it('sends switches and overrides with the chosen layer and apply-now choice, then reads again', async () => {
  const { face, list, setSkillSwitch, setProjectOverride } = bench()
  face.setGlobal([{ kind: 'skill', name: 'pdf' }], false)
  await settled()
  expect(setSkillSwitch).toHaveBeenCalledWith({ names: ['pdf'], directories: {}, change: { layer: 'global', enabled: false }, applyNow: false })
  expect(list).toHaveBeenCalledTimes(1)

  face.setOverride([{ kind: 'mcp', name: 'github' }], 'off')
  expect(setProjectOverride).not.toHaveBeenCalled()
  face.setProject(APP)
  face.setLayer('shared')
  face.setApplyNow(true)
  face.setOverride([{ kind: 'mcp', name: 'github' }], 'off')
  await settled()
  expect(setProjectOverride).toHaveBeenCalledWith({ workspaceId: APP, items: [{ kind: 'mcp', name: 'github' }], value: 'off', layer: 'shared', applyNow: true })
  expect(face.hooks.library.getSnapshot().busy).toBe(false)
})

it('keeps the listing and reports the Host message when a write is refused', async () => {
  const { face, setGlobalEnabled } = bench()
  face.ensure()
  await settled()
  setGlobalEnabled.mockResolvedValueOnce({ ok: false, error: { code: 'capability-library/invalid-name', message: 'bad name' } })
  face.setGlobal([{ kind: 'mcp', name: 'github' }], false)
  await settled()
  expect(face.hooks.library.getSnapshot()).toMatchObject({ status: 'ready', failure: 'bad name' })
  face.dismissFailure()
  expect(face.hooks.library.getSnapshot().failure).toBeNull()
})

it('drops removed Skills from the selection and keeps the names left in place', async () => {
  const { face, removeSkills } = bench()
  face.setSelecting('skill', true)
  face.setSelected('skill', ['skill:pdf', 'skill:shipped'])
  face.setSelected('mcp', ['mcp:github'])
  face.removeSkills(['pdf', 'shipped'])
  await settled()
  expect(removeSkills).toHaveBeenCalledWith({ names: ['pdf', 'shipped'], directories: {} })
  expect(face.hooks.selection.getSnapshot().selected).toEqual(['skill:shipped', 'mcp:github'])
  expect(face.hooks.library.getSnapshot().report).toEqual({ changed: 1, skipped: [{ name: 'shipped', reason: 'not-removable' }] })
  face.setSelecting('skill', false)
  expect(face.hooks.selection.getSnapshot().selected).toEqual(['mcp:github'])
})

it('lists without a project when the remembered project no longer exists', async () => {
  const { face, list } = bench()
  list.mockResolvedValueOnce({ ok: false, error: { code: 'capability-library/unknown-workspace', message: 'gone' } })
  face.setProject(APP)
  await settled()
  expect(list).toHaveBeenLastCalledWith({ days: 7 })
  expect(face.hooks.preferences.getSnapshot().workspaceId).toBeNull()
  expect(face.hooks.library.getSnapshot().status).toBe('ready')
})

it('publishes one fold change per batch and preserves other views and selected skills', () => {
  const { face } = bench()
  const ids = ['source:npm:a', 'source:npm:b']
  face.toggleGroup('mcp', 'source:npm:a')
  face.toggleGroup('skill', 'project:provided')
  face.toggleGroup('skill', 'source:npm:hidden')
  face.setSelected('skill', ['skill:pdf'])
  const { preferences } = face.hooks
  const before = preferences.getSnapshot().collapsed
  const changed = vi.fn()
  const unsubscribe = preferences.subscribe(changed)
  face.setGroupsCollapsed('skill', ids, true)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(preferences.getSnapshot().collapsed).toEqual([...before, ...ids.map(id => `skill|${id}`)])
  face.setGroupsCollapsed('skill', ids, false)
  expect(changed).toHaveBeenCalledTimes(2)
  expect(preferences.getSnapshot().collapsed).toEqual(before)
  expect(face.hooks.selection.getSnapshot().selected).toEqual(['skill:pdf'])
  unsubscribe()
})

it('renames and folds groups in the preferences', () => {
  const { face } = bench()
  face.renameGroup('source:npm:pkg', '  Tools ')
  face.toggleGroup('skill', 'source:npm:pkg')
  expect(face.hooks.preferences.getSnapshot()).toMatchObject({ groupNames: { 'source:npm:pkg': 'Tools' }, collapsed: ['skill|source:npm:pkg'] })
  face.renameGroup('source:npm:pkg', '')
  face.toggleGroup('skill', 'source:npm:pkg')
  expect(face.hooks.preferences.getSnapshot()).toMatchObject({ groupNames: {}, collapsed: [] })
})

it('reads configured and project MCP servers and writes them with the listed revision and project', async () => {
  const rig = bench({ workspaceId: APP, items: [] })
  const { face, projectMcp, saveMcpServer, removeMcpServer, trustProjectMcp, revokeProjectMcp, importProjectMcp } = rig
  face.setProject(APP)
  await settled()
  expect(projectMcp).toHaveBeenLastCalledWith({ workspaceId: APP })
  expect(face.hooks.library.getSnapshot()).toMatchObject({ configured: { available: true, revision: 4 }, projectMcp: { importable: ['docs'] } })
  const draft = { ...emptyDraft(), name: 'docs', url: 'https://docs.example.com/mcp' }
  await expect(face.saveServer(draft, 'add')).resolves.toBe(true)
  expect(saveMcpServer).toHaveBeenCalledWith({ draft, revision: 4, mode: 'add' })
  face.removeServer('github')
  face.trustProjectServers([{ name: 'repo-db', hash: 'sha256:1' as ProjectMcpDefinitionHash }])
  face.revokeProjectServers(['repo-db'])
  face.importProjectServers()
  await settled()
  expect(removeMcpServer).toHaveBeenCalledWith({ name: 'github', revision: 4 })
  expect(trustProjectMcp).toHaveBeenCalledWith({ workspaceId: APP, servers: [{ name: 'repo-db', hash: 'sha256:1' }] })
  expect(revokeProjectMcp).toHaveBeenCalledWith({ workspaceId: APP, names: ['repo-db'] })
  expect(importProjectMcp).toHaveBeenCalledWith({ workspaceId: APP })
})

it('reports a refused server save without closing the form', async () => {
  const { face, saveMcpServer } = bench()
  face.ensure()
  await settled()
  saveMcpServer.mockResolvedValueOnce({ ok: false, error: { code: 'capability-library/mcp-conflict', message: 'read them again' } } as never)
  await expect(face.saveServer({ ...emptyDraft(), name: 'docs', url: 'https://docs.example.com/mcp' }, 'add')).resolves.toBe(false)
  expect(face.hooks.library.getSnapshot().failure).toBe('read them again')
})

it('keeps the latest update check per Skill and marks a Skill current after updating it', async () => {
  const { face, list, checkSkillUpdates, updateSkills } = bench()
  face.ensure()
  await settled()
  face.checkUpdates()
  expect(face.hooks.library.getSnapshot().checkingUpdates).toBe(true)
  await settled()
  expect(checkSkillUpdates).toHaveBeenCalledWith({ directories: {} })
  expect(face.hooks.library.getSnapshot()).toMatchObject({
    checkingUpdates: false,
    updates: { pdf: { state: 'update-available' }, notes: { state: 'failed', message: 'git ls-remote exited with code 128' } },
  })
  const reads = list.mock.calls.length
  face.updateSkills(['pdf'])
  await settled()
  expect(updateSkills).toHaveBeenCalledWith({ names: ['pdf'], directories: {} })
  expect(face.hooks.library.getSnapshot().updates.pdf).toEqual({ name: 'pdf', state: 'up-to-date' })
  expect(list.mock.calls.length).toBe(reads + 1)
})

it('binds skill actions to the reviewed directories and returns partial results per name', async () => {
  const pdf = item('skill', 'pdf', { skill: { origin: 'project-dsh', directory: '/app/pdf', conflicts: [] } })
  const notes = item('skill', 'notes', { skill: { origin: 'user-agents', directory: '/home/notes', conflicts: ['/app/notes'] } })
  const { face, setSkillSwitch, checkSkillUpdates, updateSkills } = bench({ workspaceId: APP, items: [pdf, notes] })
  face.setProject(APP)
  await settled()
  face.setLayer('shared')
  const result = { changed: ['pdf'], skipped: [{ name: 'notes', reason: 'conflict' }] } as const
  setSkillSwitch.mockResolvedValueOnce({ ok: true, value: result })
  face.setOverride([pdf, notes], 'off')
  await settled()
  const scope = { names: ['pdf', 'notes'], directories: { pdf: '/app/pdf', notes: '/home/notes' }, workspaceId: APP }
  expect(setSkillSwitch).toHaveBeenCalledWith({ ...scope, change: { layer: 'shared', value: 'off' }, applyNow: false })
  expect(face.hooks.library.getSnapshot().report).toEqual({ changed: 1, skipped: result.skipped })
  face.checkUpdates(scope.names)
  await settled()
  expect(checkSkillUpdates).toHaveBeenCalledWith(scope)
  updateSkills.mockResolvedValueOnce({ ok: true, value: { updated: [], failures: [{ name: 'pdf', state: 'local-changes' }] } })
  face.updateSkills(scope.names)
  await settled()
  expect(updateSkills).toHaveBeenCalledWith({ workspaceId: APP, names: ['pdf'], directories: { pdf: '/app/pdf' } })
  expect(face.hooks.library.getSnapshot().report).toEqual({ changed: 0, skipped: [{ name: 'pdf', reason: 'local-changes' }] })
})

it('drops selection, trash and late checks on a project change even for the same name', async () => {
  const { face, list, listSkillTrash, checkSkillUpdates, restoreSkills } = bench({ workspaceId: APP, items: [item('skill', 'pdf')] })
  const id = 'old-pdf' as SkillTrashId
  const record = { id, name: 'pdf', directory: '/app/pdf', removedAt: 1 }
  listSkillTrash.mockResolvedValueOnce({ ok: true, value: { skills: [record] } })
  face.setProject(APP)
  await settled()
  face.setSelected('skill', ['skill:pdf'])
  const pending = Promise.withResolvers<Answer<CapabilitySkillUpdatesValue>>()
  checkSkillUpdates.mockReturnValueOnce(pending.promise)
  face.checkUpdates()
  const other = 'w-other' as WorkspaceId
  list.mockResolvedValueOnce({ ok: true, value: { workspaceId: other, items: [item('skill', 'pdf')] } })
  face.setProject(other)
  expect(face.hooks.selection.getSnapshot().selected).toEqual([])
  expect(face.hooks.library.getSnapshot().items).toEqual([])
  await settled()
  pending.resolve({ ok: true, value: { skills: [{ name: 'pdf', state: 'update-available' }] } })
  await settled()
  expect(face.hooks.library.getSnapshot()).toMatchObject({ workspaceId: other, updates: {}, checkingUpdates: false })
  face.restoreSkill(id)
  expect(restoreSkills).not.toHaveBeenCalled()
})

it('forgets checked updates and selection when a different source wins the same name', async () => {
  const skill = (directory: string) => item('skill', 'pdf', { skill: { origin: 'custom', directory, conflicts: [] } })
  const { face, list, updateSkills, checkSkillUpdates } = bench({ items: [skill('/home/first')] })
  checkSkillUpdates.mockResolvedValueOnce({ ok: true, value: { skills: [{ name: 'pdf', state: 'update-available' }] } })
  face.ensure()
  await settled()
  face.setSelected('skill', ['skill:pdf'])
  face.checkUpdates()
  await settled()
  expect(face.hooks.library.getSnapshot().updates.pdf?.state).toBe('update-available')
  list.mockResolvedValueOnce({ ok: true, value: { items: [skill('/home/other')] } })
  face.reload()
  await settled()
  expect(face.hooks.selection.getSnapshot().selected).toEqual([])
  expect(face.hooks.library.getSnapshot().updates).toEqual({})
  face.updateSkills(['pdf'])
  expect(updateSkills).not.toHaveBeenCalled()
})

it('ignores an old write after switching away and back to the same project', async () => {
  const { face, setSkillSwitch, list } = bench({ workspaceId: APP, items: [item('skill', 'pdf')] })
  face.setProject(APP)
  await settled()
  const pending = Promise.withResolvers<Answer<CapabilitySkillSwitchValue>>()
  setSkillSwitch.mockReturnValueOnce(pending.promise)
  face.setGlobal([{ kind: 'skill', name: 'pdf' }], false)
  const other = 'w-other' as WorkspaceId
  list.mockResolvedValueOnce({ ok: true, value: { workspaceId: other, items: [item('skill', 'pdf')] } })
  face.setProject(other)
  await settled()
  face.setProject(APP)
  await settled()
  pending.resolve({ ok: true, value: { changed: ['pdf'], skipped: [] } })
  await settled()
  expect(face.hooks.library.getSnapshot()).toMatchObject({ workspaceId: APP, busy: false, report: undefined })
})

it('restores by record id and reports a conflict without losing the record', async () => {
  const { face, listSkillTrash, restoreSkills } = bench({ workspaceId: APP, items: [] })
  const id = 'old-pdf' as SkillTrashId
  const record = { id, name: 'pdf', directory: '/app/pdf', removedAt: 1 }
  listSkillTrash.mockResolvedValue({ ok: true, value: { skills: [record] } })
  restoreSkills.mockResolvedValueOnce({ ok: true, value: { restored: [], failures: [{ id, reason: 'conflict' }] } })
  face.setProject(APP)
  await settled()
  face.restoreSkill(id)
  await settled()
  expect(restoreSkills).toHaveBeenCalledWith({ workspaceId: APP, ids: [id] })
  expect(face.hooks.library.getSnapshot()).toMatchObject({
    report: { changed: 0, skipped: [{ name: 'pdf', reason: 'conflict' }] }, trash: { value: { skills: [record] } },
  })
})
