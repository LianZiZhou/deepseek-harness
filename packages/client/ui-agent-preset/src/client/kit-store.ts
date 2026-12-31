/**
 * Models of the scenario-kit picker and the Library's Scenario kits page. Both read the Host roster; the picker
 * applies a kit to its Session, and the page edits stored kits through staged drafts written on save.
 * @see [Scenario kits](../../README.md#scenario-kits)
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type {
  DefaultTargetsEditor, DefaultTargetsState, KitComposerValues,
} from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ScenarioKit, ScenarioKitApplyResult, ScenarioKitDefaultLayer, ScenarioKitIcon, ScenarioKitImportReport, ScenarioKitList,
  ScenarioKitListRequest, ScenarioKitPreview, ScenarioKitProjectDefault, ScenarioKitRoster, ScenarioKitRow,
} from '@deepseek-ai/dsh-scenario-kits/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { presetOptions, type AgentPresetOption } from './settings-store.ts'

/** Id grammar the Host enforces; the editor flags a violating id before the save round trip. */
const KIT_ID = /^[a-z0-9][a-z0-9-]*$/

/** 套用套装时没有写进会话的一项，以及原因。 */
export interface KitSkippedField {
  readonly field: 'agentPreset' | 'permission' | 'model' | 'reasoningEffort'
  readonly reason: 'locked' | 'unavailable'
}

/** Picker snapshot for one Session. */
export interface KitSeatState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  /** Every stored kit, sorted by name. */
  rows: readonly ScenarioKitRow[]
  /** The Session's Workspace, when its working directory lies in one. */
  workspaceId: ScenarioKitRoster['workspaceId']
  /** That Workspace's default kit. */
  projectDefault: ScenarioKitProjectDefault | undefined
  /** Whether an apply or default write is in flight. */
  busy: boolean
  /** The last refused action, cleared by the next one. */
  error: string | null
  /** 上次套用时没有写进会话的项。 */
  skipped: readonly KitSkippedField[]
}

const SEAT_INITIAL: KitSeatState = {
  status: 'idle', rows: [], workspaceId: undefined, projectDefault: undefined, busy: false, error: null, skipped: [],
}

/** Roster, apply, and project-default writes for one Session's kit picker. */
export class KitSeatController {
  /** What the picker renders, bound by the renderer as `useKitSeat`. */
  readonly store: SnapshotStore<KitSeatState> = createSnapshotStore(SEAT_INITIAL)

  /** Monotonic read generation, so a late roster cannot overwrite a newer one. */
  private generation = 0

  constructor(
    private readonly ctx: ClientContext,
    /** The Session this picker applies kits to, while one is bound. */
    private readonly sessionId: () => SessionId | undefined,
  ) {}

  private set(patch: Partial<KitSeatState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read the Session's Workspace and the roster for it.
   * @returns when the newest read has been applied.
   */
  async load(): Promise<void> {
    const sessionId = this.sessionId()
    if (sessionId === undefined) return
    const generation = ++this.generation
    if (this.store.getSnapshot().status === 'idle') this.set({ status: 'loading' })
    const state = await this.ctx.remote.scenarioKits.sessionState(sessionId)
    if (generation !== this.generation) return
    const workspaceId = state.ok ? state.value.workspaceId : undefined
    const roster = await this.ctx.remote.scenarioKits.list(workspaceId === undefined ? {} : { workspaceId })
    if (generation !== this.generation) return
    if (!roster.ok) {
      // A deployment that composes no kit store renders no picker at all.
      this.set({ status: 'unavailable', rows: [] })
      return
    }
    this.set({
      status: 'ready',
      rows: roster.value.kits,
      workspaceId,
      projectDefault: roster.value.projectDefault,
    })
  }

  /**
   * Apply a kit to the Session, or clear it. 套装的权限需要确认时先询问；用户取消后不套用。
   * @param kit - the kit id, or `null` to run none.
   * @returns when the Host answered.
   */
  async select(kit: string | null): Promise<void> {
    const sessionId = this.sessionId()
    if (sessionId === undefined || this.store.getSnapshot().busy) return
    this.set({ busy: true, error: null, skipped: [] })
    const permission = this.store.getSnapshot().rows.find(row => row.kit === kit)?.expansion.permission
    if (permission !== undefined && await this.ctx.get('permissionDefaults')?.confirm(permission) === false) {
      this.set({ busy: false })
      return
    }
    const result = await this.ctx.remote.scenarioKits.apply(sessionId, kit)
    this.set({ busy: false, ...result.ok ? { skipped: skippedFields(result.value) } : { error: result.error.message } })
  }

  /**
   * Set or clear the Session's Workspace default kit in one layer.
   * @param kit - the kit id, or `null` to clear the layer.
   * @param layer - `private` for this profile, `shared` for the project's `.dsh` file.
   * @returns when the roster reflects the write.
   */
  async setDefault(kit: string | null, layer: ScenarioKitDefaultLayer): Promise<void> {
    const { workspaceId, busy } = this.store.getSnapshot()
    if (workspaceId === undefined || busy) return
    this.set({ busy: true, error: null })
    const result = await this.ctx.remote.scenarioKits.setProjectDefault({ workspaceId, kit, layer })
    this.set({ busy: false, ...result.ok ? {} : { error: result.error.message } })
    await this.load()
  }

  /** Clear the last refusal or the skipped fields once their banner has run. */
  clearError(): void {
    this.set({ error: null, skipped: [] })
  }
}

/** 列出套用时没有写进会话的项；模型不可用时，强度随它一起跳过，不再单独列出。 */
function skippedFields(result: ScenarioKitApplyResult): readonly KitSkippedField[] {
  return (['agentPreset', 'permission', 'model', 'reasoningEffort'] as const).flatMap((field) => {
    const reason = result[field]
    if (reason !== 'locked' && reason !== 'unavailable') return []
    return field === 'reasoningEffort' && result.model === reason ? [] : [{ field, reason }]
  })
}

/** One Skill or MCP server a kit can name; the kit stores its name alone. */
export type KitResource = CapabilityItemView

type KitResources =
  | { status: 'loading' }
  | { status: 'error'; message?: string }
  | { status: 'ready'; skills: readonly KitResource[]; mcp: readonly KitResource[] }

/** One list of a draft; `unset` keeps the chosen items in the draft and leaves them out of the stored kit. */
export interface KitListDraft {
  mode: ScenarioKitList['mode'] | 'unset'
  items: readonly string[]
}

/** A kit document as the editor stages it. */
export interface KitDraft {
  /** The kit id; editable only while creating. */
  id: string
  /** Whether saving creates a kit rather than replacing one. */
  creating: boolean
  /** Whether the draft holds edits that were not saved. */
  dirty: boolean
  /** The latest roster revision that still held the values this draft was opened with, which fences its save. */
  revision: number
  name: string
  description: string
  icon: ScenarioKitIcon | ''
  includes: readonly string[]
  /** 套装给聊天框设的值；没有的字段沿用引用的套装。 */
  values: KitComposerValues
  /** Prompt template ids in the order they apply. */
  promptTemplates: readonly string[]
  skills: KitListDraft
  mcp: KitListDraft
}

/** One prompt preset the editor offers. */
export interface KitOption {
  id: string
  name: string
}

/** A finished write the page names in a toast. */
export interface KitNotice {
  /** Changes with every notice, so the same text shows again. */
  readonly id: number
  readonly kind: 'created' | 'saved' | 'deleted'
  /** The kit's display name. */
  readonly name: string
}

/** The import dialog. */
export interface KitImportDraft {
  yaml: string
  replace: boolean
  busy: boolean
  report: ScenarioKitImportReport | null
  error: string | null
}

/** Merged result of the open draft. */
export interface KitPreviewState {
  status: 'loading' | 'ready' | 'error'
  /** The last answer; it stays while a newer one is on its way. */
  value: ScenarioKitPreview | null
  error: string | null
}

/** Snapshot of the Scenario kits page. */
export interface KitPageState {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  rows: readonly ScenarioKitRow[]
  /** Namespace revision of the last read, sent back on save. */
  revision: number
  writable: boolean
  /** The last failed read or write. */
  error: string | null
  /** Agent presets the editor offers. */
  agentPresets: readonly AgentPresetOption[]
  /** Prompt presets the editor offers. */
  promptTemplates: readonly KitOption[]
  /** Skills and MCP servers of the Library's project, read when the editor opens. */
  resources: KitResources | null
  /** The open kit. */
  draft: KitDraft | null
  /** 打开的套装在哪些层作为默认值；没有加载管理默认值的插件时为 null。 */
  targets: DefaultTargetsState | null
  /** 套装已经保存，“默认用于”的改动没有保存。 */
  targetsUnsaved: boolean
  /** What the open draft expands to. */
  preview: KitPreviewState
  /** The Host's refusal of the last save; the draft stays. */
  saveError: string | null
  /** Whether the last save was refused because the kit had changed elsewhere since the draft opened. */
  saveConflict: boolean
  saving: boolean
  /** What would lose the edits of the open draft, until the user decides: the list, or a reset to the stored kit. */
  pendingClose: 'list' | 'stored' | null
  /** The kit awaiting delete confirmation. */
  pendingDelete: string | null
  importer: KitImportDraft | null
  /** The latest finished write, until its toast ends. */
  notice: KitNotice | null
}

const EMPTY_PREVIEW: KitPreviewState = { status: 'loading', value: null, error: null }

const PAGE_INITIAL: KitPageState = {
  status: 'idle', rows: [], revision: 0, writable: false, error: null, agentPresets: [], promptTemplates: [],
  resources: null, draft: null, targets: null, targetsUnsaved: false, preview: EMPTY_PREVIEW, saveError: null, saveConflict: false,
  saving: false, pendingClose: null,
  pendingDelete: null, importer: null, notice: null,
}

/** Delay between an edit and the preview it asks for. */
const PREVIEW_DELAY_MS = 300

/** Why the open draft cannot be saved yet, as a dictionary key. */
export type KitDraftBlocker = 'field.idInvalid' | 'field.idTaken' | 'field.nameRequired'

/** Roster reads, drafts, and writes of the Scenario kits page. */
export class KitPageController {
  /** What the page renders, bound by the renderer as `useKitPage`. */
  readonly store: SnapshotStore<KitPageState> = createSnapshotStore(PAGE_INITIAL)

  private generation = 0
  /** The debounced preview request. */
  private previewTimer: ReturnType<typeof setTimeout> | undefined
  /** Monotonic preview generation, so a late answer cannot replace a newer one. */
  private previewGeneration = 0
  private notices = 0
  /** 打开的套装的“默认用于”。 */
  private targets: { readonly editor: DefaultTargetsEditor; readonly unfollow: () => void } | undefined

  constructor(private readonly ctx: ClientContext) {}

  private project(): ScenarioKitListRequest {
    const workspaceId = this.ctx.get('librarySelection')?.workspaceId
    return workspaceId ? { workspaceId } : {}
  }

  private set(patch: Partial<KitPageState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read the kits, and the Agent presets and prompt presets the editor offers; an open draft keeps its edits.
   * @returns when the newest read has been applied.
   */
  async load(): Promise<void> {
    const generation = ++this.generation
    if (this.store.getSnapshot().status === 'idle') this.set({ status: 'loading' })
    // Prompt presets are an optional service this plugin does not inject; without it the editor offers none.
    const promptPresets = this.ctx.get('remote:promptPresets')
    const [roster, presets, templates] = await Promise.all([
      this.ctx.remote.scenarioKits.list(this.project()),
      this.ctx.remote.agentPresets.list(),
      promptPresets?.list(),
    ])
    if (generation !== this.generation) return
    if (!roster.ok) {
      if (roster.error.code === 'gateway/invocation-unavailable') this.set({ status: 'unavailable' })
      else this.set({ status: 'error', error: roster.error.message })
      return
    }
    const previous = this.store.getSnapshot()
    this.set({
      status: 'ready',
      rows: roster.value.kits,
      revision: roster.value.revision,
      writable: roster.value.writable,
      error: null,
      // Either roster may be absent from a deployment; the editor then offers only names already stored.
      agentPresets: presets.ok ? presetOptions(presets.value.presets) : [],
      promptTemplates: templates?.ok === true
        ? templates.value.presets.map(row => ({ id: row.promptPreset, name: row.name }))
        : [],
    })
    this.followRoster(previous)
    // Another kit, a resource, or the project may have changed what the open draft expands to.
    if (this.store.getSnapshot().draft !== null) this.schedulePreview(0)
  }

  /**
   * Bring the open draft to a new roster. A draft without edits shows the stored values, and closes with its deleted
   * kit. An edited one stays as it is, and keeps the revision it opened at once its kit changed elsewhere, so its save
   * is refused instead of overwriting that change.
   */
  private followRoster(previous: KitPageState): void {
    const { draft, rows, revision, saving } = this.store.getSnapshot()
    if (draft === null || draft.creating || saving) return
    const before = previous.rows.find(candidate => candidate.kit === draft.id)
    const row = rows.find(candidate => candidate.kit === draft.id)
    if (row === undefined) {
      if (!draft.dirty && before !== undefined) this.shut()
      return
    }
    if (!draft.dirty) {
      this.set({ draft: draftOf(row, revision) })
      return
    }
    if (draft.revision === previous.revision && before !== undefined && deepEqualJson(before.document, row.document)) {
      this.set({ draft: { ...draft, revision } })
    }
  }

  /**
   * Read a page that has been shown again, after the kits or the Library's project changed.
   * @returns when the reads have been applied.
   */
  async reload(): Promise<void> {
    const { status, draft } = this.store.getSnapshot()
    if (status === 'idle') return
    await Promise.all([this.load(), draft === null ? undefined : this.loadResources()])
  }

  /**
   * Read the Skills and MCP servers of the Library's project; an answer for an editor that has closed or opened again
   * is dropped.
   * @returns when the read has been applied; the draft and its selections stay.
   */
  async loadResources(): Promise<void> {
    const library = this.ctx.get('remote:capabilityLibrary')
    if (library === undefined) {
      this.set({ resources: { status: 'error' } })
      return
    }
    const pending: KitResources = { status: 'loading' }
    this.set({ resources: pending })
    const result = await library.list(this.project())
    if (this.store.getSnapshot().resources !== pending) return
    if (!result.ok) {
      this.set({ resources: { status: 'error', message: result.error.message } })
      return
    }
    const skills: KitResource[] = []
    const mcp: KitResource[] = []
    for (const item of result.value.items) {
      if (!item.present) continue
      const list = item.kind === 'skill' ? skills : mcp
      list.push(item)
    }
    this.set({ resources: { status: 'ready', skills, mcp } })
  }

  /**
   * Open the page of a new kit.
   * @returns when the project's resources have been read.
   */
  beginCreate(): Promise<void> {
    return this.open({
      id: '', creating: true, dirty: false, revision: this.store.getSnapshot().revision,
      name: '', description: '', icon: '', includes: [], values: {}, promptTemplates: [],
      skills: { mode: 'unset', items: [] }, mcp: { mode: 'unset', items: [] },
    }, null)
  }

  /**
   * Open a stored kit; names the project does not have stay in the draft.
   * @param kit - the kit id.
   * @returns when the project's resources have been read, or at once when the kit is gone.
   */
  async edit(kit: string): Promise<void> {
    const { rows, revision } = this.store.getSnapshot()
    const row = rows.find(candidate => candidate.kit === kit)
    if (row !== undefined) await this.open(draftOf(row, revision), row)
  }

  /**
   * 以一个套装的内容打开新套装的页面；“默认用于”不复制，因为每一层只能有一个套装。
   * @param kit - 被复制的套装。
   * @param name - 新套装的名称。
   * @returns 读完项目的资源之后；套装已不存在时立即返回。
   */
  async duplicate(kit: string, name: string): Promise<void> {
    const { rows, revision, draft } = this.store.getSnapshot()
    const row = rows.find(candidate => candidate.kit === kit)
    if (row === undefined || draft !== null && this.unsaved()) return
    await this.open({ ...draftOf(row, revision), id: unusedId(rows, `${kit}-copy`), creating: true, dirty: true, name }, null)
  }

  private open(draft: KitDraft, preview: ScenarioKitPreview | null): Promise<void> {
    this.followTargets(draft.creating ? undefined : draft.id)
    this.set({
      draft, saveError: null, saveConflict: false,
      preview: preview === null ? EMPTY_PREVIEW : { status: 'ready', value: preview, error: null },
    })
    if (preview === null) this.schedulePreview(0)
    return this.loadResources()
  }

  /**
   * Merge one edit into the open draft.
   * @param patch - the changed fields.
   */
  patch(patch: Partial<Omit<KitDraft, 'creating' | 'dirty' | 'revision'>>): void {
    const { draft, writable, saving } = this.store.getSnapshot()
    if (draft === null || !writable || saving) return
    this.set({ draft: { ...draft, ...patch, dirty: true }, saveError: null, saveConflict: false })
    this.schedulePreview(PREVIEW_DELAY_MS)
  }

  /** 开始编辑一个套装的“默认用于”，并把它的状态放进页面状态。 */
  private followTargets(id: string | undefined): void {
    this.leaveTargets()
    const editor = this.ctx.get('defaultTargets')?.edit('kit', id)
    if (editor === undefined) return
    const follow = (): void => { this.set({ targets: editor.store.getSnapshot() }) }
    this.targets = { editor, unfollow: editor.store.subscribe(follow) }
    follow()
  }

  private leaveTargets(): void {
    this.targets?.unfollow()
    this.targets?.editor.close()
    this.targets = undefined
    this.set({ targets: null, targetsUnsaved: false })
  }

  /**
   * 修改“默认用于”；改动与套装一起保存。
   * @param change - 对各层的修改。
   */
  changeTargets(change: Parameters<DefaultTargetsEditor['change']>[0]): void {
    if (this.store.getSnapshot().saving) return
    this.set({ targetsUnsaved: false })
    this.targets?.editor.change(change)
  }

  /** 放弃“默认用于”的改动，并重新读取各层。 */
  reloadTargets(): void {
    this.set({ targetsUnsaved: false })
    void this.targets?.editor.revert()
  }

  private unsaved(): boolean {
    const { draft, targets } = this.store.getSnapshot()
    return draft?.dirty === true || targets?.dirty === true
  }

  /** Return to the list, asking first when the draft has unsaved edits. */
  close(): void {
    const { draft, saving } = this.store.getSnapshot()
    if (draft === null || saving) return
    if (this.unsaved()) this.set({ pendingClose: 'list' })
    else this.shut()
  }

  /** Give up the edits the question asked about; a kit that is no longer stored closes. */
  confirmClose(): void {
    const { draft, rows, revision, pendingClose } = this.store.getSnapshot()
    const row = pendingClose === 'stored' ? rows.find(candidate => candidate.kit === draft?.id) : undefined
    if (row === undefined) {
      this.shut()
      return
    }
    this.set({ draft: draftOf(row, revision), pendingClose: null, saveError: null, saveConflict: false })
    this.reloadTargets()
    this.schedulePreview(0)
  }

  /** Dismiss the question and keep the draft. */
  cancelClose(): void {
    this.set({ pendingClose: null })
  }

  /** Give up the staged edits after asking: a stored kit shows its saved values, and a new one closes. */
  discard(): void {
    const { draft, saving } = this.store.getSnapshot()
    if (draft === null || saving) return
    if (this.unsaved()) this.set({ pendingClose: draft.creating ? 'list' : 'stored' })
    else this.shut()
  }

  private shut(): void {
    this.stopPreview()
    this.leaveTargets()
    this.set({
      draft: null, saveError: null, saveConflict: false, pendingClose: null, preview: EMPTY_PREVIEW, resources: null,
    })
  }

  /**
   * The reason the open draft cannot be saved, checked before the round trip.
   * @returns the dictionary key, or undefined when the draft can be sent.
   */
  blocker(): KitDraftBlocker | undefined {
    const { draft, rows } = this.store.getSnapshot()
    if (draft === null) return undefined
    return idComplaint(rows, draft) ?? (draft.name.trim() === '' ? 'field.nameRequired' : undefined)
  }

  private stopPreview(): void {
    clearTimeout(this.previewTimer)
    this.previewTimer = undefined
    this.previewGeneration += 1
  }

  private schedulePreview(delay: number): void {
    this.stopPreview()
    this.previewTimer = setTimeout(() => { void this.runPreview() }, delay)
  }

  /** Ask the Host to expand the open draft exactly as an apply would. */
  private async runPreview(): Promise<void> {
    const { draft, preview } = this.store.getSnapshot()
    /* v8 ignore next -- closing the draft stops the timer. */
    if (draft === null) return
    const generation = this.previewGeneration
    this.set({ preview: { ...preview, status: 'loading' } })
    const { id, document } = previewedKit(this.store.getSnapshot(), draft)
    const result = await this.ctx.remote.scenarioKits.preview(id, document, this.project())
    if (generation !== this.previewGeneration) return
    this.set({
      preview: result.ok
        ? { status: 'ready', value: result.value, error: null }
        : { status: 'error', value: null, error: result.error.message },
    })
  }

  /**
   * Write the open draft, then the layers that use it, and keep its page open. 两次写入相互独立：“默认用于”没有保存时，
   * 它的改动留在页面上，再次保存只写这一部分。
   * @returns when the Host answered and the roster reflects the write; a refusal stays on the page.
   */
  async save(): Promise<void> {
    const { draft, revision, saving } = this.store.getSnapshot()
    if (draft === null || saving || this.blocker() !== undefined) return
    this.set({ saving: true, saveError: null, saveConflict: false, targetsUnsaved: false })
    const document = documentOf(draft)
    if (draft.dirty && !await this.saveDocument(draft, document, revision)) return
    const { targets } = this
    const done = this.store.getSnapshot().targets?.dirty !== true || await targets?.editor.save(draft.id) === true
    this.set({ saving: false, targetsUnsaved: !done })
    await this.load()
    if (done) this.notify(draft.creating ? 'created' : 'saved', document.name)
  }

  private async saveDocument(draft: KitDraft, document: ScenarioKit, revision: number): Promise<boolean> {
    const result = await this.ctx.remote.scenarioKits.save(draft.id, document, draft.creating ? revision : draft.revision)
    if (!result.ok) {
      const saveConflict = result.error.code === 'scenario-kit/conflict'
      this.set({ saving: false, saveError: result.error.message, saveConflict })
      // The roster is read again, so that giving up the edits shows what changed.
      if (saveConflict) await this.load()
      return false
    }
    this.set({ draft: { ...draft, name: document.name, creating: false, dirty: false } })
    return true
  }

  private notify(kind: KitNotice['kind'], name: string): void {
    this.set({ notice: { id: ++this.notices, kind, name } })
  }

  /** Clear the notice once its toast ended. */
  dismissNotice(): void {
    this.set({ notice: null })
  }

  /** Stop the pending preview when the plugin unloads. */
  dispose(): void {
    this.stopPreview()
    this.leaveTargets()
  }

  /**
   * Ask before deleting a kit, or dismiss the question with `null`.
   * @param kit - the kit to delete.
   */
  confirmDelete(kit: string | null): void {
    this.set({ pendingDelete: kit })
  }

  /**
   * Delete the kit awaiting confirmation.
   * @returns when the roster reflects the delete.
   */
  async remove(): Promise<void> {
    const { pendingDelete: kit, saving, rows } = this.store.getSnapshot()
    if (kit === null || saving) return
    this.set({ saving: true })
    const result = await this.ctx.remote.scenarioKits.deleteKit(kit)
    this.set({ saving: false, pendingDelete: null })
    if (result.ok && this.store.getSnapshot().draft?.id === kit) this.shut()
    await this.load()
    // The read clears the last error, so a refused delete is reported after it.
    if (result.ok) this.notify('deleted', nameOfKit(rows, kit))
    else this.set({ error: result.error.message })
  }

  /**
   * Render kits as YAML, with the ancestors each one extends.
   * @param kits - the kits to export; empty exports every kit.
   * @returns the YAML text, or undefined after a refusal that the page shows.
   */
  async exportYaml(kits: readonly string[]): Promise<string | undefined> {
    const result = await this.ctx.remote.scenarioKits.exportYaml(kits)
    if (result.ok) return result.value
    this.set({ error: result.error.message })
    return undefined
  }

  /** Open the import dialog. */
  beginImport(): void {
    this.set({ importer: { yaml: '', replace: false, busy: false, report: null, error: null } })
  }

  /**
   * Merge one edit into the import dialog.
   * @param patch - the changed text or replace choice.
   */
  patchImport(patch: Partial<Pick<KitImportDraft, 'yaml' | 'replace'>>): void {
    const importer = this.store.getSnapshot().importer
    if (importer !== null) this.set({ importer: { ...importer, ...patch } })
  }

  /**
   * Send the import document and keep its report in the dialog.
   * @returns when the roster reflects the import.
   */
  async runImport(): Promise<void> {
    const importer = this.store.getSnapshot().importer
    if (importer === null || importer.busy) return
    this.set({ importer: { ...importer, busy: true, error: null, report: null } })
    const result = await this.ctx.remote.scenarioKits.importYaml({ ...this.project(), yaml: importer.yaml, replace: importer.replace })
    const current = this.store.getSnapshot().importer
    if (current === null) return
    this.set({
      importer: {
        ...current,
        busy: false,
        ...result.ok ? { report: result.value } : { error: result.error.message },
      },
    })
    if (result.ok) await this.load()
  }

  /** Close the import dialog. */
  closeImport(): void {
    this.set({ importer: null })
  }
}

/**
 * List the kits a document includes, the parent of the older `extends` field first, in the order the Host expands them.
 * @param document - the stored document.
 * @returns the included kit ids.
 */
export function includedKits(document: ScenarioKit): readonly string[] {
  const includes = document.includes ?? []
  return document.extends === undefined ? includes : [document.extends, ...includes]
}

function listDraft(list: ScenarioKitList | undefined): KitListDraft {
  if (list === undefined) return { mode: 'unset', items: [] }
  return { mode: list.mode, items: [...new Set(list.items)] }
}

/** 取出文档或展开结果里聊天框的值。 */
function valuesOf(source: KitComposerValues): KitComposerValues {
  const { agentPreset, permission, model, reasoningEffort, startText } = source
  return {
    ...agentPreset === undefined ? {} : { agentPreset },
    ...permission === undefined ? {} : { permission },
    ...model === undefined ? {} : { model },
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...startText === undefined ? {} : { startText },
  }
}

/**
 * 算出引用的套装给出的值，供没有自己的值的控件显示；次序与 Host 的展开相同，每个套装只计一次。
 * @param rows - 已保存的套装。
 * @param draft - 编辑中的套装。
 * @returns 值；开场文字按次序叠加，其余字段取最后一个。推理强度由模型定义，换了模型就不再沿用。
 */
export function inheritedValues(rows: readonly ScenarioKitRow[], { includes, values: own }: KitDraft): KitComposerValues {
  const byId = new Map(rows.map(row => [row.kit, row]))
  const order = new Set(includes.flatMap(kit => byId.get(kit)?.expansion.chain.toReversed() ?? []))
  const inherited = [...order].reduce((lower: KitComposerValues, kit): KitComposerValues => {
    const values = valuesOf(byId.get(kit)?.document ?? {})
    const { startText } = values
    const merged = { ...values.model === undefined ? lower : withoutEffort(lower), ...values }
    if (startText?.mode !== 'append' || lower.startText === undefined) return merged
    return { ...merged, startText: { mode: lower.startText.mode, text: `${lower.startText.text}\n${startText.text}` } }
  }, {})
  return own.model === undefined ? inherited : withoutEffort(inherited)
}

function withoutEffort({ reasoningEffort: _effort, ...values }: KitComposerValues): KitComposerValues {
  return values
}

/** 说明新套装的 id 为什么不能使用。 */
function idComplaint(
  rows: readonly ScenarioKitRow[], draft: KitDraft,
): Extract<KitDraftBlocker, 'field.idInvalid' | 'field.idTaken'> | undefined {
  if (!draft.creating) return undefined
  if (!KIT_ID.test(draft.id)) return 'field.idInvalid'
  return rows.some(row => row.kit === draft.id) ? 'field.idTaken' : undefined
}

/**
 * 换掉还没有填好的 id 和名称，得到 Host 能够预览的套装；它们不影响套装展开后的内容。
 * @param state - 已保存的套装。
 * @param draft - 编辑中的套装。
 * @param unnamed - 没有名称时使用的名称；省略时使用 id。
 * @returns 预览使用的 id 和文档。
 */
export function previewedKit(
  { rows }: Pick<KitPageState, 'rows'>, draft: KitDraft, unnamed?: string,
): { readonly id: string; readonly document: ScenarioKit } {
  const id = idComplaint(rows, draft) === undefined ? draft.id : unusedId(rows, 'new-kit')
  const document = documentOf(draft)
  return { id, document: document.name === '' ? { ...document, name: unnamed ?? id } : document }
}

function draftOf({ kit, document }: ScenarioKitRow, revision: number): KitDraft {
  return {
    id: kit,
    creating: false,
    dirty: false,
    revision,
    name: document.name,
    description: document.description ?? '',
    icon: document.icon ?? '',
    includes: includedKits(document),
    values: valuesOf(document),
    promptTemplates: document.promptTemplates ?? [],
    skills: listDraft(document.skills),
    mcp: listDraft(document.mcp),
  }
}

/** An id no stored kit has: the base, or the base with a number. */
function unusedId(rows: readonly ScenarioKitRow[], base: string): string {
  const taken = new Set(rows.map(row => row.kit))
  let id = base
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${String(suffix)}`
  return id
}

/**
 * Name a kit for display.
 * @param rows - the stored kits.
 * @param kit - the kit id.
 * @returns its display name, or the id of a kit that is not stored.
 */
export function nameOfKit(rows: readonly ScenarioKitRow[], kit: string): string {
  return rows.find(row => row.kit === kit)?.document.name ?? kit
}

function listOf(draft: KitListDraft): ScenarioKitList | undefined {
  if (draft.mode === 'unset') return undefined
  return { mode: draft.mode, items: draft.items }
}

/**
 * Turn a draft into the document the Host stores; blank optional fields are left out.
 * @param draft - the staged kit.
 * @returns the document.
 */
export function documentOf(draft: KitDraft): ScenarioKit {
  const skills = listOf(draft.skills)
  const mcp = listOf(draft.mcp)
  const description = draft.description.trim()
  return {
    name: draft.name.trim(),
    ...description === '' ? {} : { description },
    ...draft.icon === '' ? {} : { icon: draft.icon },
    ...draft.includes.length === 0 ? {} : { includes: draft.includes },
    ...draft.values,
    ...draft.promptTemplates.length === 0 ? {} : { promptTemplates: draft.promptTemplates },
    ...skills === undefined ? {} : { skills },
    ...mcp === undefined ? {} : { mcp },
  }
}
