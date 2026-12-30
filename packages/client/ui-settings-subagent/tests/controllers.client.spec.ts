import { describe, expect, it, vi } from 'vitest'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { stubConfigForm, type StubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { SubagentLimitsCardController, type SubagentLimitsSettings } from '../src/client/subagent-limits-card-controller.ts'
import { subagentCardFace, subagentCardShell } from '../src/client/subagent-card-controller.ts'
import {
  SubagentModelSelectionCardController,
  subagentModelCandidates,
  type SubagentModelDirectory,
  type SubagentModelSelectionCardFace,
  type SubagentModelSelectionSettings,
} from '../src/client/subagent-model-selection-card-controller.ts'

/** Make the stub behave like a Host that accepts every write. */
function acceptWrites<T>(host: StubConfigForm<T>): void {
  const section = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().value as object })
  const layer = (): Record<string, unknown> => ({ ...host.scope.getSnapshot().user as object })
  host.set.mockImplementation((field: string, value: unknown) => {
    host.publish({ value: { ...section(), [field]: value } as T, user: { ...layer(), [field]: value } })
  })
  host.mutate.mockImplementation((ops: readonly SettingsPathOpView[]) => {
    const value = { ...section() }
    const user = { ...layer() }
    for (const op of ops) {
      const field = op.path[0]!
      if (op.op === 'set') {
        value[field] = op.value
        user[field] = op.value
      } else {
        Reflect.deleteProperty(user, field)
        value[field] = (host.scope.getSnapshot().base as Record<string, unknown> | undefined)?.[field]
      }
    }
    host.publish({ value: value as T, user })
    return Promise.resolve(true)
  })
  host.unset.mockImplementation((field: string) => {
    const user = Object.fromEntries(Object.entries(layer()).filter(([key]) => key !== field))
    const base = host.scope.getSnapshot().base as Record<string, unknown> | undefined
    host.publish({ value: { ...section(), [field]: base?.[field] } as T, user })
  })
}

/** The model catalog shared with the chat model menu; `show` publishes what a refresh would. */
function sharedCatalog(options: Partial<Pick<ModelCatalog, 'groups' | 'failures'>> = {}) {
  const value = (next: typeof options): ModelCatalog => ({
    default: { provider: 'alpha', model: 'fast' }, routableProviders: [], groups: next.groups ?? [], failures: next.failures ?? [],
  })
  const store = createSnapshotStore<ModelCatalogState>({ value: value(options), status: 'ready', error: null })
  let account = 'DeepSeek account'
  const refreshCatalog = vi.fn(() => Promise.resolve())
  const directory: SubagentModelDirectory = {
    catalogState: store,
    refreshCatalog,
    pickerGroups: groups => groups.map(group => group.id === 'deepseek-account' ? { ...group, name: account } : group),
    resolveText: text => typeof text === 'string' ? text : text.en,
  }
  return {
    directory, refreshCatalog,
    show: (next: typeof options) => { store.set({ value: value(next), status: 'ready', error: null }) },
    publish: (state: Partial<ModelCatalogState>) => { store.set({ ...store.getSnapshot(), ...state }) },
    rename: (name: string) => { account = name },
  }
}

const ALPHA = { id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }

/** Tick or clear one row, as the list does. */
function toggle(face: SubagentModelSelectionCardFace, key: string): void {
  const next = new Set(face.hooks.subagentModelSelectionCard.getSnapshot().selectedKeys)
  if (!next.delete(key)) next.add(key)
  face.selectModels(next)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

describe('SubagentModelSelectionCardController', () => {
  it('joins stored routes with the live catalog without dropping unavailable choices', () => {
    const candidates = subagentModelCandidates(
      [{ id: 'alpha', name: 'Alpha API', models: [
        { id: 'fast', name: 'Fast' },
        {
          id: 'deep', name: 'Deep', description: 'Thinks longer', vendor: 'acme', inputModalities: ['text', 'image'],
          reasoning: { efforts: [{ id: 'high', name: 'High' }] }, badge: { text: { en: 'New', zh: '新' }, tone: 'info' },
        },
        { id: 'plain', name: 'Plain', inputModalities: ['text'], reasoning: { efforts: [] } },
      ] }],
      [{ provider: 'legacy', model: 'old' }, { provider: 'alpha', model: 'fast' }],
      text => typeof text === 'string' ? text : text.en,
    )

    const listed = { provider: 'alpha', providerName: 'Alpha API', available: true, reasoning: false, images: false }
    expect(candidates).toEqual([
      { ...listed, key: 'alpha\0fast', model: 'fast', modelName: 'Fast' },
      {
        ...listed, key: 'alpha\0deep', model: 'deep', modelName: 'Deep', reasoning: true, images: true,
        vendor: 'acme', description: 'Thinks longer', badge: { text: 'New', tone: 'info' },
      },
      { ...listed, key: 'alpha\0plain', model: 'plain', modelName: 'Plain' },
      {
        key: 'legacy\0old', provider: 'legacy', model: 'old', providerName: 'legacy',
        modelName: 'old', available: false, reasoning: false, images: false,
      },
    ])
  })

  it('loads adapter models and saves the switch and routes atomically', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    acceptWrites(host)
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 3,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const face = controller.inject()

    expect(face.hooks.subagentModelSelectionCard.getSnapshot().enabled).toBe(false)
    face.toggleEnabled()
    await vi.waitFor(() => {
      expect(face.hooks.subagentModelSelectionCard.getSnapshot().candidates).toHaveLength(1)
    })
    toggle(face, 'alpha\0fast')
    face.save()
    await vi.waitFor(() => {
      expect(host.mutate).toHaveBeenCalledWith([
        { op: 'set', path: ['enabled'], value: true },
        { op: 'set', path: ['allowedModels'], value: [{ provider: 'alpha', model: 'fast' }] },
      ], 3)
    })

    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      enabled: true,
      dirty: false,
      saving: false,
      failed: false,
    })
  })

  it('loads the catalog while disabled and saves or clears the default route', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    acceptWrites(host)
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 2,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    await vi.waitFor(() => { expect(state().defaultCandidates).toHaveLength(1) })
    expect(state()).toMatchObject({ enabled: false, defaultKey: undefined })

    face.selectDefault('missing')
    expect(state().dirty).toBe(false)
    face.selectDefault('alpha\0fast')
    expect(state()).toMatchObject({ dirty: true, invalid: false, defaultKey: 'alpha\0fast' })
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate).toHaveBeenLastCalledWith([
      { op: 'set', path: ['enabled'], value: false },
      { op: 'set', path: ['allowedModels'], value: [] },
      { op: 'set', path: ['defaultModel'], value: { provider: 'alpha', model: 'fast' } },
    ], 2)
    expect(state().defaultKey).toBe('alpha\0fast')

    face.selectDefault(undefined)
    expect(state()).toMatchObject({ dirty: true, defaultKey: undefined })
    face.save()
    await vi.waitFor(() => { expect(state().dirty).toBe(false) })
    expect(host.mutate.mock.lastCall?.[0]).toContainEqual({ op: 'unset', path: ['defaultModel'] })
    expect(state().defaultKey).toBeUndefined()
  })

  it('settles or conflicts a default-route draft when another client changes the default', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const controller = new SubagentModelSelectionCardController(host.scope, sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }, { id: 'deep', name: 'Deep' }] }],
    }).directory)
    host.publish({ status: 'ready', writable: true, revision: 1, value: { enabled: false, allowedModels: [] }, user: {} })
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    face.selectDefault(undefined)
    host.publish({ revision: 1, value: { enabled: false, allowedModels: [] } })
    expect(state().dirty).toBe(false)

    return vi.waitFor(() => { expect(state().defaultCandidates).toHaveLength(2) }).then(() => {
      face.selectDefault('alpha\0fast')
      host.publish({ revision: 2, value: { enabled: false, allowedModels: [], defaultModel: { provider: 'alpha', model: 'fast' } } })
      expect(state()).toMatchObject({ dirty: false, conflicted: false })

      face.selectDefault('alpha\0deep')
      host.publish({ revision: 3, value: { enabled: false, allowedModels: [], defaultModel: { provider: 'alpha', model: 'fast' } } })
      expect(state()).toMatchObject({ dirty: true, conflicted: true })
    })
  })

  it('keeps a stored default route that no adapter advertises selectable', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 1,
      value: { enabled: false, allowedModels: [], defaultModel: { provider: 'legacy', model: 'old' } }, user: {},
    })
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    await vi.waitFor(() => { expect(state().catalogStatus).toBe('ready') })
    expect(state().defaultKey).toBe('legacy\0old')
    expect(state().defaultCandidates.map(({ key, available }) => ({ key, available }))).toEqual([
      { key: 'alpha\0fast', available: true },
      { key: 'legacy\0old', available: false },
    ])

    face.selectDefault('alpha\0fast')
    expect(state().defaultCandidates.map(candidate => candidate.key)).toEqual(['alpha\0fast', 'legacy\0old'])
    face.discard()
    expect(state()).toMatchObject({ dirty: false, defaultKey: 'legacy\0old' })

    host.publish({ writable: false })
    face.selectDefault('alpha\0fast')
    expect(state().dirty).toBe(false)
  })

  it('starts an empty draft when a ready test scope has no decoded value', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const controller = new SubagentModelSelectionCardController(host.scope, sharedCatalog().directory)
    host.publish({ status: 'ready', writable: true, revision: 0, value: undefined })
    const face = controller.inject()

    face.toggleEnabled()

    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      enabled: true, dirty: true, invalid: true,
    })
  })

  it('keeps the Host value and reports a rejected write', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({ status: 'ready', writable: true, value: { enabled: false, allowedModels: [] }, user: {} })
    const face = controller.inject()

    face.toggleEnabled()
    await vi.waitFor(() => {
      expect(face.hooks.subagentModelSelectionCard.getSnapshot().candidates).toHaveLength(1)
    })
    toggle(face, 'alpha\0fast')
    face.save()
    await vi.waitFor(() => {
      expect(face.hooks.subagentModelSelectionCard.getSnapshot().failed).toBe(true)
    })

    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      enabled: true,
      dirty: true,
      saving: false,
    })
  })

  it('loads stored routes, stages removal and disablement, and discards both', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
      failures: [{ id: 'beta', name: 'Beta', message: 'offline' }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 5,
      value: { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] }, user: {},
    })
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    await vi.waitFor(() => { expect(state().catalogStatus).toBe('ready') })
    expect(state().catalogFailures).toEqual([{ id: 'beta', name: 'Beta', message: 'offline' }])

    toggle(face, 'missing')
    expect(state().dirty).toBe(false)
    toggle(face, 'alpha\0fast')
    expect(state()).toMatchObject({ dirty: true, invalid: true })
    face.discard()
    expect(state()).toMatchObject({ dirty: false, invalid: false, enabled: true })

    face.toggleEnabled()
    expect(state()).toMatchObject({ dirty: true, enabled: false })
    face.toggleEnabled()
    expect(state()).toMatchObject({ dirty: false, enabled: true })
  })

  it('retains selected routes when disabling and loads an already-ready enabled card', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    acceptWrites(host)
    host.publish({
      status: 'ready', writable: true, revision: 5,
      value: { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] }, user: {},
    })
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    const face = controller.inject()
    face.toggleEnabled()
    face.save()
    await vi.waitFor(() => {
      expect(host.mutate).toHaveBeenCalledWith([
        { op: 'set', path: ['enabled'], value: false },
        { op: 'set', path: ['allowedModels'], value: [{ provider: 'alpha', model: 'fast' }] },
      ], 5)
    })
    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      enabled: false, dirty: false,
    })
  })

  it('reports a directory error, keeps the last catalog, and retries', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({ groups: [ALPHA] })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({ status: 'ready', writable: true, value: { enabled: true, allowedModels: [] }, user: {} })
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()

    models.publish({ status: 'error', error: 'offline' })
    expect(state()).toMatchObject({ catalogStatus: 'error', catalogLoaded: true, candidates: [{ key: 'alpha\0fast' }] })
    models.publish({ value: null })
    expect(state()).toMatchObject({ catalogStatus: 'error', catalogLoaded: false, candidates: [] })
    face.retryCatalog()
    expect(models.refreshCatalog).toHaveBeenCalledOnce()
  })

  it('rejects a draft after the Host revision changes', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 4,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const face = controller.inject()
    face.toggleEnabled()
    await vi.waitFor(() => {
      expect(face.hooks.subagentModelSelectionCard.getSnapshot().candidates).toHaveLength(1)
    })
    toggle(face, 'alpha\0fast')

    host.publish({
      revision: 5,
      value: { enabled: true, allowedModels: [{ provider: 'other', model: 'new' }] },
    })
    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      conflicted: true, failed: false, dirty: true,
    })
    face.save()
    await Promise.resolve()

    expect(host.mutate).not.toHaveBeenCalled()
    face.discard()
    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      conflicted: false, failed: false, dirty: false, enabled: true,
    })
  })

  it('settles a draft when a newer Host revision already contains it', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    host.publish({
      status: 'ready', writable: true, revision: 4,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const face = controller.inject()
    face.toggleEnabled()
    await vi.waitFor(() => { expect(face.hooks.subagentModelSelectionCard.getSnapshot().candidates).toHaveLength(1) })
    toggle(face, 'alpha\0fast')

    host.publish({
      revision: 5,
      value: { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] },
    })

    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      conflicted: false, dirty: false, enabled: true,
    })
  })

  it('follows the shared catalog and retains unsaved routes that it drops', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    acceptWrites(host)
    host.publish({
      status: 'ready', writable: true, revision: 2,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const models = sharedCatalog({ groups: [ALPHA] })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    const face = controller.inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    face.toggleEnabled()
    toggle(face, 'alpha\0fast')
    const { candidates } = state()

    models.publish({ status: 'loading' })
    expect(state().catalogStatus).toBe('loading')
    expect(state().candidates).toBe(candidates)
    models.show({ groups: [{ id: 'beta', name: 'Beta', models: [{ id: 'new', name: 'New' }] }] })
    expect(state()).toMatchObject({
      catalogStatus: 'ready',
      candidates: [{ key: 'beta\0new', available: true }, { key: 'alpha\0fast', available: false }],
    })
    expect([...state().selectedKeys]).toEqual(['alpha\0fast'])

    face.save()
    await vi.waitFor(() => {
      expect(host.mutate).toHaveBeenCalledWith([
        { op: 'set', path: ['enabled'], value: true },
        { op: 'set', path: ['allowedModels'], value: [{ provider: 'alpha', model: 'fast' }] },
      ], 2)
    })
  })

  it('stages a whole selection at once and ignores keys without a candidate', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({ groups: [{ ...ALPHA, models: [...ALPHA.models, { id: 'deep', name: 'Deep' }] }] })
    const face = new SubagentModelSelectionCardController(host.scope, models.directory).inject()
    const state = () => face.hooks.subagentModelSelectionCard.getSnapshot()
    host.publish({
      status: 'ready', writable: true, revision: 1, user: {},
      value: { enabled: true, allowedModels: [{ provider: 'legacy', model: 'old' }] },
    })

    face.selectModels(new Set(['alpha\0fast', 'alpha\0deep', 'alpha\0gone']))
    expect([...state().selectedKeys]).toEqual(['alpha\0fast', 'alpha\0deep'])
    expect([...state().savedKeys]).toEqual(['legacy\0old'])
    expect(state().candidates.map(({ key }) => key)).toEqual(['alpha\0fast', 'alpha\0deep', 'legacy\0old'])
    expect(state().dirty).toBe(true)
    face.selectModels(new Set(['legacy\0old']))
    expect(state().dirty).toBe(false)
  })

  it('starts a new draft generation when a draft is dropped or the stored routes change', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const face = new SubagentModelSelectionCardController(host.scope, sharedCatalog({ groups: [ALPHA] }).directory).inject()
    const generation = () => face.hooks.subagentModelSelectionCard.getSnapshot().draftGeneration
    host.publish({ status: 'ready', writable: true, revision: 1, value: { enabled: true, allowedModels: [] }, user: {} })
    const first = generation()
    toggle(face, 'alpha\0fast')
    expect(generation()).toBe(first)
    face.discard()
    const second = generation()
    expect(second).not.toBe(first)
    host.publish({ revision: 1, value: { enabled: true, allowedModels: [] } })
    expect(generation()).toBe(second)
    host.publish({ revision: 2, value: { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] } })
    expect(generation()).not.toBe(second)
  })

  it('names providers as the chat model menu does and renames them with the language', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'deepseek-account', name: 'deepseek-account', models: [{ id: 'chat', name: 'Chat' }] }],
      failures: [{ id: 'beta', name: 'Beta', message: 'offline' }],
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    const state = () => controller.inject().hooks.subagentModelSelectionCard.getSnapshot()
    expect(state().candidates[0]?.providerName).toBe('DeepSeek account')
    models.rename('DeepSeek 账号')
    controller.relabel()
    expect(state().candidates[0]?.providerName).toBe('DeepSeek 账号')
    expect(state().catalogFailures[0]?.name).toBe('Beta')
  })

  it('drops a draft when the connection generation changes', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const models = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    host.publish({
      status: 'ready', writable: true, revision: 4,
      value: { enabled: false, allowedModels: [] }, user: {},
    })
    const controller = new SubagentModelSelectionCardController(host.scope, models.directory)
    const face = controller.inject()
    face.toggleEnabled()
    await vi.waitFor(() => { expect(face.hooks.subagentModelSelectionCard.getSnapshot().candidates).toHaveLength(1) })
    toggle(face, 'alpha\0fast')

    controller.resetConnection()
    host.publish({
      revision: 4,
      value: { enabled: true, allowedModels: [{ provider: 'other', model: 'new' }] },
    })

    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({
      conflicted: false, dirty: false, enabled: true,
    })
    face.save()
    await Promise.resolve()
    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('suppresses duplicate actions and late save settlements', async () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const catalog = sharedCatalog({
      groups: [{ id: 'alpha', name: 'Alpha API', models: [{ id: 'fast', name: 'Fast' }] }],
    })
    const write = deferred<undefined>()
    const mutate = vi.fn(async (ops: readonly SettingsPathOpView[]) => {
      await write.promise
      const enabled = ops.find(op => op.path[0] === 'enabled')
      const allowedModels = ops.find(op => op.path[0] === 'allowedModels')
      host.publish({ value: {
        enabled: enabled?.op === 'set' ? enabled.value as boolean : false,
        allowedModels: allowedModels?.op === 'set' ? allowedModels.value as never[] : [],
      } })
      return true
    })
    const controller = new SubagentModelSelectionCardController({ ...host.scope, mutate }, catalog.directory)
    const face = controller.inject()

    face.save()
    toggle(face, 'alpha\0fast')
    host.publish({ status: 'ready', writable: true, value: { enabled: false, allowedModels: [] }, user: {} })
    face.save()
    face.toggleEnabled()
    await vi.waitFor(() => { expect(face.hooks.subagentModelSelectionCard.getSnapshot().catalogStatus).toBe('ready') })
    face.save()
    toggle(face, 'alpha\0fast')
    face.save()
    expect(face.hooks.subagentModelSelectionCard.getSnapshot().saving).toBe(true)
    face.toggleEnabled()
    toggle(face, 'alpha\0fast')
    face.save()
    face.discard()
    controller.dispose()
    write.resolve(undefined)
    await write.promise
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('ignores writes while read-only and scope notifications after disposal', () => {
    const host = stubConfigForm<SubagentModelSelectionSettings>()
    const controller = new SubagentModelSelectionCardController(host.scope, sharedCatalog().directory)
    host.publish({ status: 'ready', writable: false, value: { enabled: false, allowedModels: [] }, user: {} })
    const face = controller.inject()

    face.toggleEnabled()
    toggle(face, 'alpha\0fast')
    face.save()
    expect(host.mutate).not.toHaveBeenCalled()

    controller.dispose()
    controller.resetConnection()
    face.toggleEnabled()
    face.retryCatalog()
    face.save()
    host.publish({ value: { enabled: true, allowedModels: [{ provider: 'alpha', model: 'fast' }] } })
    expect(host.mutate).not.toHaveBeenCalled()
    expect(face.hooks.subagentModelSelectionCard.getSnapshot().enabled).toBe(false)
  })
})

describe('SubagentLimitsCardController', () => {
  it('validates staged limits, saves them, and restores composed defaults', async () => {
    const host = stubConfigForm<SubagentLimitsSettings>()
    const face = new SubagentLimitsCardController(host.scope).inject()
    const state = () => face.hooks.subagentLimitsCard.getSnapshot()
    host.publish({ status: 'ready', writable: true, value: { maxDepth: 3, maxActiveSubagents: 8 }, base: { maxDepth: 3, maxActiveSubagents: 8 }, user: {} })
    acceptWrites(host)
    expect(state().maxActiveSubagents.text).toBe('8')
    for (const draft of ['-1', '1.5', '9007199254740992', 'wat', '-0']) {
      face.edit('maxDepth', draft)
      expect(state().invalid).toBe(true)
    }
    face.edit('maxDepth', '0')
    face.edit('maxActiveSubagents', '0')
    expect(state().invalid).toBe(true)
    face.edit('maxActiveSubagents', '12')
    expect(host.set).not.toHaveBeenCalled()
    face.save()
    await vi.waitFor(() => { expect(state().saving).toBe(false) })
    expect(host.scope.getSnapshot().value).toEqual({ maxDepth: 0, maxActiveSubagents: 12 })
    face.resetField('maxDepth')
    face.edit('maxActiveSubagents', '')
    expect(state().invalid).toBe(false)
    face.save()
    await vi.waitFor(() => { expect(state().saving).toBe(false) })
    expect(host.scope.getSnapshot().value).toEqual({ maxDepth: 3, maxActiveSubagents: 8 })
  })
})

describe('shared Subagent card actions', () => {
  function card() {
    const limits = stubConfigForm<SubagentLimitsSettings>()
    const models = stubConfigForm<SubagentModelSelectionSettings>()
    const limitFace = new SubagentLimitsCardController(limits.scope).inject()
    const modelFace = new SubagentModelSelectionCardController(models.scope, sharedCatalog().directory).inject()
    limits.publish({
      status: 'ready', writable: true, revision: 2,
      value: { maxDepth: 3, maxActiveSubagents: 8 },
      base: { maxDepth: 3, maxActiveSubagents: 8 }, user: {},
    })
    models.publish({
      status: 'ready', writable: true, revision: 5,
      value: { enabled: false, allowedModels: [{ provider: 'alpha', model: 'fast' }] }, user: {},
    })
    acceptWrites(limits)
    acceptWrites(models)
    const face = subagentCardFace(limitFace, modelFace)
    const state = () => subagentCardShell(
      face.hooks.subagentLimitsCard.getSnapshot(),
      face.hooks.subagentModelSelectionCard.getSnapshot(),
    )
    return { limits, models, face, state }
  }

  it('saves both drafts through their existing namespaces from one action', async () => {
    const { limits, models, face, state } = card()
    face.editLimit('maxDepth', '2')
    face.toggleEnabled()
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, dirty: false, failed: false }) })
    expect(limits.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['maxDepth'], value: 2 }], 2)
    expect(models.mutate).toHaveBeenCalledWith([
      { op: 'set', path: ['enabled'], value: true },
      { op: 'set', path: ['allowedModels'], value: [{ provider: 'alpha', model: 'fast' }] },
    ], 5)
  })

  it('saves a limit-only draft without rewriting model authorization', async () => {
    const { limits, models, face, state } = card()
    face.editLimit('maxDepth', '2')
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, dirty: false, failed: false }) })
    expect(limits.scope.getSnapshot().value?.maxDepth).toBe(2)
    expect(models.mutate).not.toHaveBeenCalled()
    expect(models.scope.getSnapshot().value?.enabled).toBe(false)
  })

  it('retains the pending draft when discard is requested before both writes finish', async () => {
    const { limits, face, state } = card()
    const pending = deferred<undefined>()
    const set = vi.spyOn(limits.scope, 'mutate').mockImplementationOnce(async () => {
      await pending.promise
      limits.publish({ value: { maxDepth: 2, maxActiveSubagents: 8 }, user: { maxDepth: 2 } })
      return true
    })
    face.editLimit('maxDepth', '2')
    face.toggleEnabled()
    face.save()
    try {
      await vi.waitFor(() => {
        expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({ saving: false, dirty: false })
      })
      expect(state().saving).toBe(true)
      expect(set).toHaveBeenCalledWith([{ op: 'set', path: ['maxDepth'], value: 2 }], 2)
      face.discard()
      expect(face.hooks.subagentLimitsCard.getSnapshot()).toMatchObject({ dirty: true, maxDepth: { text: '2' } })
    } finally {
      pending.resolve(undefined)
      await vi.waitFor(() => { expect(state().saving).toBe(false) })
    }
    expect(state()).toMatchObject({ dirty: false, failed: false })
    expect(limits.scope.getSnapshot().value?.maxDepth).toBe(2)
  })

  it('writes neither namespace when either draft is invalid and discards both', () => {
    const { limits, models, face, state } = card()
    face.editLimit('maxDepth', '1.5')
    face.toggleEnabled()
    face.save()
    expect(limits.set).not.toHaveBeenCalled()
    expect(models.mutate).not.toHaveBeenCalled()
    face.discard()
    expect(state()).toMatchObject({ dirty: false, invalid: false })
    expect(face.hooks.subagentLimitsCard.getSnapshot().maxDepth.text).toBe('3')
    expect(face.hooks.subagentModelSelectionCard.getSnapshot().enabled).toBe(false)
  })

  it('retains a rejected model draft after limits save, and retries only that draft', async () => {
    const { limits, models, face, state } = card()
    models.mutate.mockResolvedValueOnce(false)
    face.editLimit('maxDepth', '2')
    face.toggleEnabled()
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, dirty: true, failed: true }) })
    expect(face.hooks.subagentLimitsCard.getSnapshot().dirty).toBe(false)
    expect(face.hooks.subagentModelSelectionCard.getSnapshot()).toMatchObject({ enabled: true, dirty: true })
    face.save()
    await vi.waitFor(() => { expect(state()).toMatchObject({ saving: false, dirty: false, failed: false }) })
    expect(limits.mutate).toHaveBeenCalledOnce()
    expect(models.mutate).toHaveBeenCalledTimes(2)
  })
})
