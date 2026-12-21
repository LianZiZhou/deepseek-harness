import { vi } from 'vitest'
import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { LibraryDetailProps } from '../src/client/LibraryDetail.tsx'
import { libraryEn, type LibraryLocaleKey } from '../src/client/library-locales.ts'
import {
  createLibraryPreferences, type LibraryFace, type LibrarySelection, type LibraryState,
} from '../src/client/library-store.ts'

/** A listed item with the defaults of a present, library-enabled, user-installed entry. */
export function item(kind: 'skill' | 'mcp', name: string, patch: Partial<CapabilityItemView> = {}): CapabilityItemView {
  return {
    kind, name, source: { kind: 'unknown' }, scope: 'global', bundled: false, removable: kind === 'skill', present: true,
    globalEnabled: true, overrides: {}, effective: true, calls: 0, ...patch,
  }
}

/** The one project of the fake Workspace list. */
export const APP = 'w-app' as WorkspaceId

/** Fake library actions: each a spy, the view and selection ones also updating the fake stores. */
export type FakeLibraryActions = Omit<LibraryFace, 'hooks'>

/** English translator of the library namespace with `{name}` substitution. */
export const translate = ((key: LibraryLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), libraryEn[key])) as LibraryDetailProps['t']

/**
 * A library face over in-memory stores with one project, `app`, and one configured MCP server, `github`.
 * @param items - the listed items.
 * @param state - listing fields to override.
 * @returns the spied actions, the stores, and the bound hook props a renderer receives.
 */
export function fakeLibrary(items: readonly CapabilityItemView[], state: Partial<LibraryState> = {}) {
  const library = createSnapshotStore<LibraryState>({
    status: 'ready', items, workspaceId: undefined, projectRoot: undefined, busy: false, failure: null, report: undefined, trash: undefined,
    configured: { available: true, revision: 1, servers: [{ name: 'github', entry: { transport: 'stdio', command: 'npx', args: ['-y', '@acme/github'] }, enabled: true, inherited: false, removable: true }] },
    projectMcp: undefined, projectMcpFailure: null, updates: {}, checkingUpdates: false, ...state,
  })
  const preferences = createLibraryPreferences()
  const selection = createSnapshotStore<LibrarySelection>({ filter: { skill: '', mcp: '' }, selecting: { skill: false, mcp: false }, selected: [] })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>({
    items: [{ workspaceId: APP, path: '/work/app', title: 'app', sessionIds: [], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  type Actions = FakeLibraryActions
  const patchSelection = (patch: Partial<LibrarySelection>): void => { selection.set({ ...selection.getSnapshot(), ...patch }) }
  const face: Actions = {
    ensure: vi.fn(),
    reload: vi.fn(),
    setView: vi.fn<Actions['setView']>((view) => { preferences.set({ ...preferences.getSnapshot(), view }) }),
    setProject: vi.fn<Actions['setProject']>((workspaceId) => {
      preferences.set({ ...preferences.getSnapshot(), workspaceId })
      library.set({ ...library.getSnapshot(), workspaceId: workspaceId ?? undefined, projectRoot: workspaceId === null ? undefined : '/work/app' })
    }),
    setLayer: vi.fn(),
    setApplyNow: vi.fn(),
    renameGroup: vi.fn<Actions['renameGroup']>((groupId, name) => {
      preferences.set({ ...preferences.getSnapshot(), groupNames: { [groupId]: name } })
    }),
    toggleGroup: vi.fn(),
    setGroupsCollapsed: vi.fn(),
    setFilter: vi.fn<Actions['setFilter']>((kind, filter) => { patchSelection({ filter: { ...selection.getSnapshot().filter, [kind]: filter } }) }),
    setSelecting: vi.fn<Actions['setSelecting']>((kind, selecting) => {
      patchSelection({ selecting: { ...selection.getSnapshot().selecting, [kind]: selecting } })
    }),
    setSelected: vi.fn<Actions['setSelected']>((_kind, selected) => { patchSelection({ selected }) }),
    setGlobal: vi.fn(),
    setOverride: vi.fn(),
    removeSkills: vi.fn(),
    restoreSkill: vi.fn(),
    dismissFailure: vi.fn(),
    saveServer: vi.fn<Actions['saveServer']>(() => Promise.resolve(true)),
    removeServer: vi.fn(),
    trustProjectServers: vi.fn(),
    revokeProjectServers: vi.fn(),
    importProjectServers: vi.fn(),
    checkUpdates: vi.fn(),
    updateSkills: vi.fn(),
  }
  const hookProps = {
    useLibrary: bindSnapshotSelector(library),
    usePreferences: bindSnapshotSelector(preferences),
    useSelection: bindSnapshotSelector(selection),
    useWorkspaces: bindSnapshotSelector(workspaces),
  }
  return { face, library, preferences, hookProps }
}
