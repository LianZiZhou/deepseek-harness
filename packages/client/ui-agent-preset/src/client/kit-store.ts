/**
 * Models of the scenario-kit picker and the Scenario kits settings page. Both read the Host roster; the picker
 * applies a kit to its Session, and the page edits stored kits through staged drafts written on save.
 * @see [Scenario kits](../../README.md#scenario-kits)
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  ScenarioKit, ScenarioKitDefaultLayer, ScenarioKitIcon, ScenarioKitImportReport, ScenarioKitList,
  ScenarioKitProjectDefault, ScenarioKitRoster, ScenarioKitRow,
} from '@deepseek-ai/dsh-scenario-kits/types'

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

/** One Skill or MCP server list as the editor stages it: the mode, or `unset` for none, and one name per line. */
export interface KitListDraft {
  mode: ScenarioKitList['mode'] | 'unset'
  text: string
}

/** A kit document as the editor stages it. */
export interface KitDraft {
  /** The kit id; editable only while creating. */
  id: string
  /** Whether saving creates a kit rather than replacing one. */
  creating: boolean
  name: string
  description: string
  icon: ScenarioKitIcon | ''
  extends: string
  agentPreset: string
  /** Prompt template ids in the order they apply. */
  promptTemplates: readonly string[]
  skills: KitListDraft
  mcp: KitListDraft
}

/** One choosable referent in the editor: an Agent preset or a prompt template. */
export interface KitOption {
  id: string
  name: string
}

/** The import dialog. */
export interface KitImportDraft {
  yaml: string
  replace: boolean
  busy: boolean
  report: ScenarioKitImportReport | null
  error: string | null
}

/** Settings page snapshot. */
export interface KitSectionState {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  rows: readonly ScenarioKitRow[]
  /** Namespace revision of the last read, sent back on save. */
  revision: number
  writable: boolean
  /** The last failed read or write. */
  error: string | null
  /** Agent presets the editor offers. */
  agentPresets: readonly KitOption[]
  /** Prompt templates the editor offers. */
  promptTemplates: readonly KitOption[]
  /** The open editor. */
  draft: KitDraft | null
  /** The refusal of the last save, shown in the editor. */
  draftError: string | null
  saving: boolean
  /** The kit awaiting delete confirmation. */
  pendingDelete: string | null
  importer: KitImportDraft | null
}

const SECTION_INITIAL: KitSectionState = {
  status: 'idle', rows: [], revision: 0, writable: false, error: null, agentPresets: [], promptTemplates: [],
  draft: null, draftError: null, saving: false, pendingDelete: null, importer: null,
}

/** Why the open draft cannot be saved yet, as a dictionary key. */
export type KitDraftBlocker = 'field.idInvalid' | 'field.idTaken' | 'field.name'

/** Roster reads, drafts, and writes of the Scenario kits settings page. */
export class KitSectionController {
  /** What the page renders, bound by the renderer as `useKitSection`. */
  readonly store: SnapshotStore<KitSectionState> = createSnapshotStore(SECTION_INITIAL)

  private generation = 0

  constructor(private readonly ctx: ClientContext) {}

  private set(patch: Partial<KitSectionState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read the kits and the Agent presets and prompt templates the editor offers.
   * @returns when the newest read has been applied.
   */
  async load(): Promise<void> {
    const generation = ++this.generation
    if (this.store.getSnapshot().status === 'idle') this.set({ status: 'loading' })
    // Prompt templates are an optional service this plugin does not inject; without it the editor offers none.
    // `ctx.get` types nested Remote keys as `any`; the value is the `ctx.remote.promptPresets` namespace when present.
    const promptPresets = this.ctx.get('remote.promptPresets') as ClientContext['remote']['promptPresets'] | undefined
    const [roster, presets, templates] = await Promise.all([
      this.ctx.remote.scenarioKits.list({}),
      this.ctx.remote.agentPresets.list(),
      promptPresets?.list(),
    ])
    if (generation !== this.generation) return
    if (!roster.ok) {
      if (roster.error.code === 'gateway/invocation-unavailable') this.set({ status: 'unavailable' })
      else this.set({ status: 'error', error: roster.error.message })
      return
    }
    this.set({
      status: 'ready',
      rows: roster.value.kits,
      revision: roster.value.revision,
      writable: roster.value.writable,
      error: null,
      // Either roster may be absent from a deployment; the editor then offers only names already stored.
      agentPresets: presets.ok ? presets.value.presets.map(preset => ({ id: preset.id, name: preset.name ?? preset.id })) : [],
      promptTemplates: templates?.ok === true
        ? templates.value.presets.map(row => ({ id: row.promptPreset, name: row.name }))
        : [],
    })
  }

  /** Open an empty draft. */
  beginCreate(): void {
    this.set({
      draftError: null,
      draft: {
        id: '', creating: true, name: '', description: '', icon: '', extends: '', agentPreset: '', promptTemplates: [],
        skills: { mode: 'unset', text: '' }, mcp: { mode: 'unset', text: '' },
      },
    })
  }

  /**
   * Open a stored kit's document in the editor.
   * @param kit - the kit id.
   */
  edit(kit: string): void {
    const row = this.store.getSnapshot().rows.find(candidate => candidate.kit === kit)
    if (row === undefined) return
    const document = row.document
    this.set({ draftError: null, draft: { ...draftOf(document), id: kit, creating: false } })
  }

  /**
   * Merge one edit into the open draft.
   * @param patch - the changed fields.
   */
  patch(patch: Partial<Omit<KitDraft, 'creating'>>): void {
    const draft = this.store.getSnapshot().draft
    if (draft !== null) this.set({ draft: { ...draft, ...patch } })
  }

  /** Close the editor without saving. */
  cancel(): void {
    this.set({ draft: null, draftError: null })
  }

  /**
   * The reason the open draft cannot be saved, checked before the round trip.
   * @returns the dictionary key, or undefined when the draft can be sent.
   */
  blocker(): KitDraftBlocker | undefined {
    const { draft, rows } = this.store.getSnapshot()
    if (draft === null) return undefined
    if (!KIT_ID.test(draft.id)) return 'field.idInvalid'
    if (draft.creating && rows.some(row => row.kit === draft.id)) return 'field.idTaken'
    if (draft.name.trim() === '') return 'field.name'
    return undefined
  }

  /**
   * Write the open draft.
   * @returns when the Host answered; a refusal stays in the editor.
   */
  async save(): Promise<void> {
    const { draft, revision, saving } = this.store.getSnapshot()
    if (draft === null || saving || this.blocker() !== undefined) return
    this.set({ saving: true, draftError: null })
    const result = await this.ctx.remote.scenarioKits.save(draft.id, documentOf(draft), revision)
    if (!result.ok) {
      this.set({ saving: false, draftError: result.error.message })
      return
    }
    this.set({ saving: false, draft: null })
    await this.load()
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
    const kit = this.store.getSnapshot().pendingDelete
    if (kit === null || this.store.getSnapshot().saving) return
    this.set({ saving: true })
    const result = await this.ctx.remote.scenarioKits.deleteKit(kit)
    this.set({ saving: false, pendingDelete: null, error: result.ok ? null : result.error.message })
    await this.load()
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
    const result = await this.ctx.remote.scenarioKits.importYaml({ yaml: importer.yaml, replace: importer.replace })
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

function listDraft(list: ScenarioKitList | undefined): KitListDraft {
  return list === undefined ? { mode: 'unset', text: '' } : { mode: list.mode, text: list.items.join('\n') }
}

function draftOf(document: ScenarioKit): Omit<KitDraft, 'id' | 'creating'> {
  return {
    name: document.name,
    description: document.description ?? '',
    icon: document.icon ?? '',
    extends: document.extends ?? '',
    agentPreset: document.agentPreset ?? '',
    promptTemplates: document.promptTemplates ?? [],
    skills: listDraft(document.skills),
    mcp: listDraft(document.mcp),
  }
}

function listOf(draft: KitListDraft): ScenarioKitList | undefined {
  if (draft.mode === 'unset') return undefined
  const items = [...new Set(draft.text.split('\n').map(line => line.trim()).filter(line => line !== ''))]
  return { mode: draft.mode, items }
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
    ...draft.extends === '' ? {} : { extends: draft.extends },
    ...draft.agentPreset === '' ? {} : { agentPreset: draft.agentPreset },
    ...draft.promptTemplates.length === 0 ? {} : { promptTemplates: draft.promptTemplates },
    ...skills === undefined ? {} : { skills },
    ...mcp === undefined ? {} : { mcp },
  }
}
