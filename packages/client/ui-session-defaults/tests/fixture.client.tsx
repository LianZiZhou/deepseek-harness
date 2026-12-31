/** 两个页面的测试环境：真实的 controller，加上可以改动的 Host 设置和各份目录。 */
import { Context } from '@deepseek-ai/cordis'
import { act, cleanup, render } from '@testing-library/react'
import { vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { AgentPresetSettingsState } from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type {
  PermissionCatalogState, PermissionDefaultChoice, PermissionModeMap, PermissionModeOption,
} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {
  CapabilityLayerMaps, CapabilityLayersSaveRequest, CapabilityLayersValue,
} from '@deepseek-ai/dsh-capability-library/types'
import { bindSnapshotSelector, RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CommonKeyOf, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DefaultsBaseline, KitDefaults, ModelRoute, PreviewedCapability, SessionDefaultsPreview, SessionDefaultsPreviewRequest,
  SessionDefaultsSaveRequest, SessionDefaultsSettings, SessionDefaultsView,
} from '@deepseek-ai/dsh-session-defaults/types'
import { capabilityOrder, conflictsOf, DEFAULT_ORDER, planLayers, resolveDefaults } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { CapabilityLayersController, ProjectServersController, switchesAt } from '../src/client/capability-store.ts'
import { buildCatalog, type DefaultsCatalog } from '../src/client/catalog.ts'
import { DefaultsEditorController } from '../src/client/editor-store.ts'
import { LibraryDefaultsPage, type LibraryDefaultsPageProps } from '../src/client/LibraryDefaultsPage.tsx'
import { en, type SessionDefaultsKey } from '../src/client/locales.ts'
import { NamesController } from '../src/client/names.ts'
import { SessionDefaultsController } from '../src/client/page-store.ts'
import { FinalResultController } from '../src/client/result-store.ts'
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

/** 能力库里的一项；没有写明的是能用的全局技能。 */
export function capability(name: string, patch: Partial<PreviewedCapability> = {}): PreviewedCapability {
  return {
    kind: 'skill', name, scope: 'global', present: true, globalSwitch: 'on', globalEnabled: true, overrides: {}, enabled: true,
    decidedBy: { by: 'default' }, overridden: [], ...patch,
  } as PreviewedCapability
}

/** 可选的 Host 服务的内容；没有给出的服务不存在。 */
export interface HostExtras {
  /** 套装生效之前关闭的项目。 */
  readonly disabled?: NonNullable<SessionDefaultsPreview['kit']>['disabled']
  /** Host 没有写入会话的值。 */
  readonly skipped?: SessionDefaultsPreview['skipped']
  /** 套装和它列出的技能。 */
  readonly kits?: readonly {
    readonly kit: string
    readonly name: string
    readonly skills?: readonly string[]
    readonly missing?: readonly string[]
  }[]
  readonly prompts?: readonly { readonly promptPreset: string; readonly name: string; readonly enabled?: boolean }[]
  readonly items?: readonly PreviewedCapability[]
  readonly layers?: Partial<CapabilityLayerMaps>
  readonly servers?: readonly { readonly name: string; readonly trust: string; readonly conflict?: string }[]
}

/** 按 Host 的规则给出每一项由谁决定：套装最优先，然后按层的次序。 */
function capabilitiesOf(
  { items = [], kits = [] }: HostExtras, layers: CapabilityLayerMaps, order: SessionDefaultsSettings['order'],
  { groupId, kit, workspaceId }: {
    readonly workspaceId: WorkspaceId | undefined
    readonly groupId: WorkspaceGroupId | undefined
    readonly kit: string | undefined
  },
): readonly PreviewedCapability[] {
  const listed = kits.find(({ kit: id }) => id === kit)?.skills
  return items.map((item): PreviewedCapability => {
    const valueAt = (kind: 'group' | 'workspace') => {
      const id = kind === 'group' ? groupId : workspaceId
      if (id === undefined) return undefined
      const scope = kind === 'group' ? { kind, groupId: id as WorkspaceGroupId } as const : { kind, workspaceId: id as WorkspaceId } as const
      return switchesAt(layers, scope)[item.kind === 'skill' ? 'skills' : 'mcp'][item.name]
    }
    const decisions = (capabilityOrder(order) === 'group-first' ? ['group', 'workspace'] as const : ['workspace', 'group'] as const).flatMap((kind): { by: PreviewedCapability['decidedBy']; on: boolean }[] => {
      const value = valueAt(kind)
      if (value === undefined) return []
      return [{ by: kind === 'group' ? { by: 'group', groupId: groupId as WorkspaceGroupId } : { by: 'private' }, on: value === 'on' }]
    })
    if (listed !== undefined && item.kind === 'skill') decisions.unshift({ by: { by: 'kit', kit: kit as string }, on: listed.includes(item.name) })
    const [top, ...rest] = decisions
    return top === undefined ? item
      : { ...item, enabled: top.on, decidedBy: top.by, overridden: rest.filter(({ on }) => on !== top.on).map(({ by }) => by) }
  })
}

/** 按 Host 的规则解析一个请求；草稿只取测试用到的字段。 */
export function answerOf(
  view: SessionDefaultsView, request: SessionDefaultsPreviewRequest, extras: HostExtras = {}, saved: CapabilityLayerMaps = NO_LAYERS,
): SessionDefaultsPreview {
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
    skipped: extras.skipped ?? [],
    ...extras.items === undefined ? {} : {
      capabilities: capabilitiesOf(extras, {
        groups: { ...saved.groups, ...request.capabilities?.groups },
        workspaces: { ...saved.workspaces, ...request.capabilities?.workspaces },
      }, settings.order, { workspaceId, groupId, kit: planned.kit?.id }),
    },
    ...extras.prompts === undefined ? {} : {
      promptPresets: {
        active: (resolved.promptPresets?.value.items ?? [])
          .filter(id => extras.prompts?.some(row => row.promptPreset === id && row.enabled !== false))
          .map(id => ({ id, reasons: (resolved.promptPresets?.contributions ?? [])
            .flatMap(({ effect, scope, via, value }) => effect === 'overridden' || !value.items.includes(id) ? []
              : [{ kind: 'layer' as const, scope, ...via === undefined ? {} : { via } }]) })),
        dropped: [],
      },
    },
    ...planned.kit === undefined ? {} : {
      kit: { ...planned.kit, expansion: { chain: [planned.kit.id], promptTemplates: [] }, missing: [],
        ...extras.disabled === undefined ? {} : { disabled: extras.disabled },
      },
    },
  }
}

const NO_LAYERS: CapabilityLayerMaps = { groups: {}, workspaces: {} }

/** 脚本化的 Host：按版本保存，可以改成下一次失败。 */
export function hostOf(initial: SessionDefaultsView, extras: HostExtras = {}) {
  const host = {
    view: initial,
    failure: undefined as RemoteError | undefined,
    layers: { ...NO_LAYERS, ...extras.layers, revision: 'r1' } as CapabilityLayersValue,
    /** 能力库的下一次读取或保存以它失败。 */
    layersFailure: undefined as RemoteError | undefined,
  }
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
    Promise.resolve({ ok: true, value: answerOf(host.view, request, extras, host.layers) }))
  const layers = vi.fn(() => Promise.resolve(host.layersFailure === undefined
    ? { ok: true as const, value: host.layers } : { ok: false as const, error: host.layersFailure }))
  const saveLayers = vi.fn(({ expectedRevision, groups = {}, workspaces = {} }: CapabilityLayersSaveRequest) => {
    if (host.layersFailure !== undefined) return Promise.resolve({ ok: false as const, error: host.layersFailure })
    if (expectedRevision !== host.layers.revision) {
      const error = new RemoteError('capability-library/layers-conflict', 'changed', { revision: host.layers.revision })
      return Promise.resolve({ ok: false as const, error })
    }
    host.layers = {
      groups: { ...host.layers.groups, ...groups }, workspaces: { ...host.layers.workspaces, ...workspaces }, revision: `${host.layers.revision}+`,
    } as CapabilityLayersValue
    return Promise.resolve({ ok: true as const, value: host.layers })
  })
  const projectMcp = vi.fn(() => Promise.resolve({ ok: true as const, value: { servers: extras.servers ?? [] } }))
  const { items, kits, prompts } = extras
  const ctx = new Context()
  const remote = new TestRemote(ctx, {
    sessionDefaults: { read, save, preview },
    ...items === undefined ? {} : { capabilityLibrary: { layers, saveLayers, projectMcp } },
    ...kits === undefined ? {} : { scenarioKits: { list: () => Promise.resolve({ ok: true, value: {
      kits: kits.map(({ kit, name, missing = [] }) => ({ kit, document: { name }, missing: missing.map(lost => ({ name: lost })) })),
    } }) } },
    ...prompts === undefined ? {} : { promptPresets: { list: () => Promise.resolve({ ok: true, value: {
      presets: prompts.map((row, order) => ({ enabled: true, order, ...row })),
    } }) } },
  })
  /** 另一处保存了设置。 */
  const elsewhere = (settings: Partial<SessionDefaultsSettings>): void => {
    host.view = { ...host.view, settings: settingsOf(settings), revision: host.view.revision + 1 }
  }
  return { ctx, remote, host, read, save, preview, layers, saveLayers, projectMcp, elsewhere }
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

/** 画资源库页；`settings` 为真时画设置页，为 `alone` 时资源库没有这一页。 */
export async function renderPage(initial: SessionDefaultsView, options: {
  readonly models?: ModelCatalogState
  readonly current?: WorkspaceId
  readonly workspaces?: WorkspaceTitles
  readonly extras?: HostExtras
  readonly settings?: boolean | 'alone'
} = {}) {
  const bench = hostOf(initial, options.extras)
  const { ctx } = bench
  const controller = new SessionDefaultsController(ctx)
  const switches = new CapabilityLayersController(ctx)
  const editor = new DefaultsEditorController(controller, switches)
  const names = new NamesController(ctx)
  const servers = new ProjectServersController(ctx)
  const result = new FinalResultController(ctx, true)
  const confirm = vi.fn((_preset: string) => Promise.resolve(true))
  await Promise.all([controller.load(), switches.load()])
  const load = vi.fn<() => void>()
  const close = vi.fn<() => void>()
  const openLibrary = vi.fn<() => void>()
  const props = {
    ...catalogProps(options.workspaces),
    useModels: bindSnapshotSelector(createSnapshotStore(options.models ?? MODELS)),
    usePage: bindSnapshotSelector(controller.store),
    useSwitches: bindSnapshotSelector(switches.store),
    useEditor: bindSnapshotSelector(editor.store),
    useNames: bindSnapshotSelector(names.store),
    usePreview: bindSnapshotSelector(result.store),
    useServers: bindSnapshotSelector(servers.store),
    useLibraryPage: bindSnapshotSelector(createSnapshotStore(options.settings !== 'alone')),
    load,
    close,
    openLibrary,
    edit: (change) => { controller.edit(change) },
    editSwitches: (scope, change) => { switches.edit(scope, change) },
    select: (scope, context) => { editor.select(scope, context) },
    revert: () => { void editor.revert() },
    revertSettings: () => { void controller.revert() },
    revertSwitches: () => { void switches.revert() },
    save: () => { void editor.save() },
    showPreview: (request) => { result.show(request) },
    retryPreview: () => { result.refresh() },
    closePreview: () => { result.close() },
    loadNames: (workspaceId) => { void names.load(workspaceId) },
    loadServers: (workspaceId) => { void servers.load(workspaceId) },
    confirmPermission: confirm,
    currentWorkspace: () => options.current,
    view: 'page',
  } as LibraryDefaultsPageProps & SessionDefaultsPageProps
  const draw = () => options.settings === undefined || options.settings === false
    ? <LibraryDefaultsPage {...props} /> : <SessionDefaultsPage {...props} />
  const { container, unmount } = render(draw())
  // 有 Host 名单和结果时，等它们显示出来。
  await act(async () => { await vi.waitFor(() => { if (result.store.getSnapshot().status === 'loading' && options.settings !== true) throw new Error('loading') }) })
  return {
    ...bench, container, unmount, controller, switches, editor, names, result, confirm, load, close, openLibrary,
    /** 离开页面再回来。 */
    reopen: () => {
      cleanup()
      render(draw())
    },
    draft: () => controller.store.getSnapshot().draft as SessionDefaultsSettings,
    drafted: () => switches.store.getSnapshot().draft ?? { groups: {}, workspaces: {} },
  }
}
