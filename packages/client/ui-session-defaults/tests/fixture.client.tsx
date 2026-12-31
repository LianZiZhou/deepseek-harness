/** 设置页的测试环境：真实的 controller，加上可以改动的 Host 设置和各份目录。 */
import { Context } from '@deepseek-ai/cordis'
import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { AgentPresetSettingsState } from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type {
  PermissionCatalogState, PermissionDefaultChoice, PermissionModeMap, PermissionModeOption,
} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import { bindSnapshotSelector, RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CommonKeyOf, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DefaultsBaseline, KitDefaults, ModelRoute, SessionDefaultsPreview, SessionDefaultsPreviewRequest, SessionDefaultsSaveRequest,
  SessionDefaultsSettings, SessionDefaultsView,
} from '@deepseek-ai/dsh-session-defaults/types'
import { conflictsOf, DEFAULT_ORDER, planLayers, resolveDefaults } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { buildCatalog, type DefaultsCatalog } from '../src/client/catalog.ts'
import { en, type SessionDefaultsKey } from '../src/client/locales.ts'
import { SessionDefaultsController } from '../src/client/page-store.ts'
import { SessionDefaultsPage, type SessionDefaultsPageProps } from '../src/client/SessionDefaultsPage.tsx'
import type { WorkspaceTitles } from '../src/client/use-catalog.ts'

export const APP = brandString<WorkspaceId>('w-app')
export const SITE = brandString<WorkspaceId>('w-site')
export const NOTES = brandString<WorkspaceId>('w-notes')
export const FRONT = brandString<WorkspaceGroupId>('g-front')
export const IDLE = brandString<WorkspaceGroupId>('g-idle')

export const PRO: ModelRoute = { provider: 'deepseek', model: 'pro' }
export const FLASH: ModelRoute = { provider: 'deepseek', model: 'flash' }
export const BIG: ModelRoute = { provider: 'other', model: 'big' }

export const BASELINE: DefaultsBaseline = { agentPreset: 'standard', permission: 'ask', model: PRO, reasoningEffort: 'high' }

const COPY = { ...commonEn, ...en }

export const copy: Translate<SessionDefaultsKey | CommonKeyOf> = (key, params = {}) =>
  COPY[key].replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name]))

export function settingsOf(patch: Partial<SessionDefaultsSettings> = {}): SessionDefaultsSettings {
  return { order: DEFAULT_ORDER, user: {}, groups: {}, workspaces: {}, providers: {}, ...patch }
}

export function viewOf(settings: Partial<SessionDefaultsSettings> = {}, patch: Partial<SessionDefaultsView> = {}): SessionDefaultsView {
  return {
    settings: settingsOf(settings),
    revision: 1,
    writable: true,
    baseline: BASELINE,
    kits: {},
    sharedKits: {},
    groups: [{ id: FRONT, title: 'Front', workspaceIds: [APP, SITE] }, { id: IDLE, title: 'Idle', workspaceIds: [] }],
    ...patch,
  }
}

const HIGH = { id: 'high', name: 'High' }
const LOW = { id: 'low', name: 'Low' }

export const MODELS: ModelCatalogState = {
  status: 'ready',
  error: null,
  value: {
    default: PRO,
    routableProviders: ['deepseek', 'other'],
    failures: [],
    groups: [
      { id: 'deepseek', name: 'DeepSeek', models: [
        { id: 'pro', name: 'DeepSeek-Pro', reasoning: { efforts: [HIGH, LOW] } }, { id: 'flash', name: 'Flash' },
      ] },
      { id: 'other', name: 'Other', models: [{ id: 'big', name: 'Big', reasoning: { efforts: [HIGH] } }] },
      { id: 'bare', name: 'Bare', models: [] },
    ],
  },
}

const MODES = [{ id: 'standard' }, { id: 'chat' }] as AgentPresetSettingsState['options']
export const READY_MODES: AgentPresetSettingsState = { status: 'ready', error: null, options: MODES, offered: MODES }

export const PERMISSIONS: PermissionCatalogState = {
  value: {
    defaultPreset: 'ask',
    options: [],
    defaultOptions: [{ value: 'ask', name: 'Ask' }, { value: 'write', name: 'Write' }, { value: 'auto', name: 'Auto' }, { value: 'locked', name: 'Locked' }],
  },
}

export const WORKSPACES: WorkspaceTitles = {
  items: [{ workspaceId: APP, title: 'App' }, { workspaceId: SITE, title: 'Site' }, { workspaceId: NOTES, title: 'Notes' }],
}

export function modeName(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1)
}

export function permissionChoice({ value, name }: PermissionModeOption): PermissionDefaultChoice {
  return {
    id: value,
    label: name,
    selectable: value !== 'locked',
    ...value === 'ask' ? { icons: { menu: () => <i data-icon="ask-menu" />, trigger: () => <i data-icon="ask" /> } } : {},
    ...value === 'auto' ? { badge: 'Trial' } : {},
  }
}

export function catalogOf(patch: Partial<Parameters<typeof buildCatalog>[0]> = {}): DefaultsCatalog {
  return buildCatalog({
    modes: READY_MODES, modeName, permissions: PERMISSIONS, permissionChoice, models: MODELS,
    workspaces: WORKSPACES.items, groups: viewOf().groups, ...patch,
  })
}

/** 按 Host 的规则解析一个请求；草稿只取测试用到的字段。 */
export function answerOf(view: SessionDefaultsView, request: SessionDefaultsPreviewRequest): SessionDefaultsPreview {
  const { draftKit, kit, route, settings = view.settings, workspaceId } = request
  const groupId = view.groups.find(({ workspaceIds }) => workspaceId !== undefined && workspaceIds.includes(workspaceId))?.id
  const drafted = draftKit === undefined ? {} : { [draftKit.id]: { promptTemplates: [], ...draftKit.document } as KitDefaults }
  const kits = { ...view.kits, ...drafted }
  const planned = planLayers({ ...view, settings, kits }, {
    ...workspaceId === undefined ? {} : { workspaceId }, ...groupId === undefined ? {} : { groupId },
    ...route === undefined ? {} : { route }, ...kit === undefined ? {} : { kit: kit ?? '' },
  })
  const resolved = resolveDefaults(planned.layers)
  const { agentPreset, permission, reasoningEffort, startText } = resolved
  return {
    session: {
      ...agentPreset === undefined ? {} : { agentPreset: agentPreset.value },
      permission: permission?.value ?? view.baseline.permission,
      model: { ...planned.route, ...reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort.value } },
      startText: startText?.value ?? '',
    },
    resolved,
    conflicts: conflictsOf(resolved),
    skipped: [],
    ...planned.kit === undefined ? {} : {
      kit: { ...planned.kit, expansion: { chain: [planned.kit.id], promptTemplates: [] }, missing: [] },
    },
  }
}

/** 脚本化的 Host：按版本保存，可以改成下一次失败。 */
export function hostOf(initial: SessionDefaultsView) {
  const host = { view: initial, failure: undefined as RemoteError | undefined }
  const read = vi.fn(() => Promise.resolve(host.failure === undefined
    ? { ok: true as const, value: host.view } : { ok: false as const, error: host.failure }))
  const save = vi.fn(({ settings, expectedRevision }: SessionDefaultsSaveRequest) => {
    if (host.failure !== undefined) return Promise.resolve({ ok: false as const, error: host.failure })
    if (expectedRevision !== host.view.revision) {
      const error = new RemoteError('session-defaults/conflict', 'changed', { revision: host.view.revision })
      return Promise.resolve({ ok: false as const, error })
    }
    host.view = { ...host.view, settings, revision: host.view.revision + 1 }
    return Promise.resolve({ ok: true as const, value: host.view })
  })
  const preview = vi.fn((request: SessionDefaultsPreviewRequest): Promise<RemoteResult<SessionDefaultsPreview>> =>
    Promise.resolve({ ok: true, value: answerOf(host.view, request) }))
  const ctx = new Context()
  const remote = new TestRemote(ctx, { sessionDefaults: { read, save, preview } })
  /** 另一处保存了设置。 */
  const elsewhere = (settings: Partial<SessionDefaultsSettings>): void => {
    host.view = { ...host.view, settings: settingsOf(settings), revision: host.view.revision + 1 }
  }
  return { ctx, remote, host, read, save, preview, elsewhere }
}

/** 部件共用的目录和名称。 */
export function catalogProps(workspaces: WorkspaceTitles = WORKSPACES) {
  return {
    t: copy,
    modeName,
    permissionChoice,
    useModes: bindSnapshotSelector(createSnapshotStore(READY_MODES)),
    usePermissions: bindSnapshotSelector(createSnapshotStore(PERMISSIONS)),
    usePermissionModes: bindSnapshotSelector(createSnapshotStore<PermissionModeMap>(new Map())),
    useModels: bindSnapshotSelector(createSnapshotStore(MODELS)),
    useWorkspaceTitles: bindSnapshotSelector(createSnapshotStore(workspaces)),
  }
}

export async function renderPage(initial: SessionDefaultsView, options: {
  readonly models?: ModelCatalogState
  readonly current?: WorkspaceId
  readonly workspaces?: WorkspaceTitles
} = {}) {
  const bench = hostOf(initial)
  const controller = new SessionDefaultsController(bench.ctx)
  const confirm = vi.fn((_preset: string) => Promise.resolve(true))
  const loaded = controller.load()
  const load = vi.fn<() => void>()
  const hooks = {
    usePage: bindSnapshotSelector(controller.store),
    useModes: bindSnapshotSelector(createSnapshotStore(READY_MODES)),
    usePermissions: bindSnapshotSelector(createSnapshotStore(PERMISSIONS)),
    usePermissionModes: bindSnapshotSelector(createSnapshotStore<PermissionModeMap>(new Map())),
    useModels: bindSnapshotSelector(createSnapshotStore(options.models ?? MODELS)),
    useWorkspaceTitles: bindSnapshotSelector(createSnapshotStore(options.workspaces ?? WORKSPACES)),
  }
  const props = {
    ...hooks,
    t: copy,
    load,
    edit: (change) => { controller.edit(change) },
    revert: () => { void controller.revert() },
    save: () => { void controller.save() },
    modeName,
    permissionChoice,
    confirmPermission: confirm,
    currentWorkspace: () => options.current,
  } as SessionDefaultsPageProps
  await loaded
  const { container, unmount } = render(<SessionDefaultsPage {...props} />)
  return {
    ...bench, container, unmount, controller, confirm, load,
    draft: () => controller.store.getSnapshot().draft as SessionDefaultsSettings,
  }
}
