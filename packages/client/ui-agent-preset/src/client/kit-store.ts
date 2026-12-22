/**
 * Models of the scenario-kit picker and the Library's Scenario kits page. Both read the Host roster; the picker
 * applies a kit to its Session, and the page edits stored kits through staged drafts written on save.
 * @see [Scenario kits](../../README.md#scenario-kits)
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ScenarioKit, ScenarioKitDefaultLayer, ScenarioKitIcon, ScenarioKitImportReport, ScenarioKitList,
  ScenarioKitListRequest, ScenarioKitPreview, ScenarioKitProjectDefault, ScenarioKitRoster, ScenarioKitRow,
} from '@deepseek-ai/dsh-scenario-kits/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { presetOptions, type AgentPresetOption } from './settings-store.ts'

/** Id grammar the Host enforces; the editor flags a violating id before the save round trip. */
const KIT_ID = /^[a-z0-9][a-z0-9-]*$/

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
}

const SEAT_INITIAL: KitSeatState = {
  status: 'idle', rows: [], workspaceId: undefined, projectDefault: undefined, busy: false, error: null,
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
   * Apply a kit to the Session, or clear it.
   * @param kit - the kit id, or `null` to run none.
   * @returns when the Host answered.
   */
  async select(kit: string | null): Promise<void> {
    const sessionId = this.sessionId()
    if (sessionId === undefined || this.store.getSnapshot().busy) return
    this.set({ busy: true, error: null })
    const result = await this.ctx.remote.scenarioKits.apply(sessionId, kit)
    this.set({ busy: false, ...result.ok ? {} : { error: result.error.message } })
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

  /** Clear the last refusal once its banner has run. */
  clearError(): void {
    this.set({ error: null })
  }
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
  agentPreset: string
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
  resources: null, draft: null, preview: EMPTY_PREVIEW, saveError: null, saveConflict: false,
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
    // `ctx.get` types nested Remote keys as `any`; the value is the `ctx.remote.promptPresets` namespace when present.
    const promptPresets = this.ctx.get('remote.promptPresets') as ClientContext['remote']['promptPresets'] | undefined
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
    const library = this.ctx.get('remote.capabilityLibrary') as ClientContext['remote']['capabilityLibrary'] | undefined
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
      id: '', creating: true, dirty: false, revision: this.store.getSnapshot().revision, name: '', description: '', icon: '', includes: [], agentPreset: '', promptTemplates: [],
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

  private open(draft: KitDraft, preview: ScenarioKitPreview | null): Promise<void> {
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

  /** Return to the list, asking first when the draft has unsaved edits. */
  close(): void {
    const { draft, saving } = this.store.getSnapshot()
    if (draft === null || saving) return
    if (draft.dirty) this.set({ pendingClose: 'list' })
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
    if (draft.dirty) this.set({ pendingClose: draft.creating ? 'list' : 'stored' })
    else this.shut()
  }

  private shut(): void {
    this.stopPreview()
    this.set({
      draft: null, saveError: null, saveConflict: false, pendingClose: null, preview: EMPTY_PREVIEW, resources: null,
    })
  }

  /**
   * The reason the open draft cannot be saved, checked before the round trip.
   * @returns the dictionary key, or undefined when the draft can be sent.
   */
  blocker(): KitDraftBlocker | undefined {
    const { draft } = this.store.getSnapshot()
    if (draft === null) return undefined
    return this.idComplaint() ?? (draft.name.trim() === '' ? 'field.nameRequired' : undefined)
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
    const { draft, preview, rows } = this.store.getSnapshot()
    /* v8 ignore next -- closing the draft stops the timer. */
    if (draft === null) return
    const generation = this.previewGeneration
    this.set({ preview: { ...preview, status: 'loading' } })
    const document = documentOf(draft)
    // An unfinished id or name does not change what the kit expands to, but the Host refuses both.
    const kit = this.idComplaint() === undefined ? draft.id : unusedId(rows)
    const result = await this.ctx.remote.scenarioKits.preview(
      kit, document.name === '' ? { ...document, name: kit } : document, this.project())
    if (generation !== this.previewGeneration) return
    this.set({
      preview: result.ok
        ? { status: 'ready', value: result.value, error: null }
        : { status: 'error', value: null, error: result.error.message },
    })
  }

  private idComplaint(): Extract<KitDraftBlocker, 'field.idInvalid' | 'field.idTaken'> | undefined {
    const { draft, rows } = this.store.getSnapshot()
    if (draft === null || !draft.creating) return undefined
    if (!KIT_ID.test(draft.id)) return 'field.idInvalid'
    return rows.some(row => row.kit === draft.id) ? 'field.idTaken' : undefined
  }

  /**
   * Write the open draft and keep its page open.
   * @returns when the Host answered and the roster reflects the write; a refusal stays on the page.
   */
  async save(): Promise<void> {
    const { draft, revision, saving } = this.store.getSnapshot()
    if (draft === null || saving || this.blocker() !== undefined) return
    this.set({ saving: true, saveError: null, saveConflict: false })
    const document = documentOf(draft)
    const result = await this.ctx.remote.scenarioKits.save(draft.id, document, draft.creating ? revision : draft.revision)
    if (!result.ok) {
      const saveConflict = result.error.code === 'scenario-kit/conflict'
      this.set({ saving: false, saveError: result.error.message, saveConflict })
      // The roster is read again, so that giving up the edits shows what changed.
      if (saveConflict) await this.load()
      return
    }
    this.set({ saving: false, draft: { ...draft, name: document.name, creating: false, dirty: false } })
    await this.load()
    this.notify(draft.creating ? 'created' : 'saved', document.name)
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
    agentPreset: document.agentPreset ?? '',
    promptTemplates: document.promptTemplates ?? [],
    skills: listDraft(document.skills),
    mcp: listDraft(document.mcp),
  }
}

/** An id no stored kit has, for the preview of a draft that has none yet. */
function unusedId(rows: readonly ScenarioKitRow[]): string {
  const taken = new Set(rows.map(row => row.kit))
  let id = 'new-kit'
  for (let suffix = 2; taken.has(id); suffix += 1) id = `new-kit-${String(suffix)}`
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
    ...draft.agentPreset === '' ? {} : { agentPreset: draft.agentPreset },
    ...draft.promptTemplates.length === 0 ? {} : { promptTemplates: draft.promptTemplates },
    ...skills === undefined ? {} : { skills },
    ...mcp === undefined ? {} : { mcp },
  }
}
