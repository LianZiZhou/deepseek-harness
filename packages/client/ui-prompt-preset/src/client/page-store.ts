/**
 * State of the prompt presets page: the roster as a list, one draft under
 * edit, and the preview that shows what the draft would actually produce.
 *
 * The Host stays the single fact source. Edits are staged here and written only
 * on save, every write re-reads the roster afterwards, and the preview is
 * always the Host's answer rather than a second implementation of the rule
 * engine in the browser.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { DefaultTargetsEditor, DefaultTargetsState } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  PromptPresetInput,
  PromptPresetPreviewSection,
  PromptPresetRow,
  PromptPresetStackItem,
  PromptPresetWarning,
  PromptRule,
  PromptRuleKind,
  PromptTemplateSelector,
} from '@deepseek-ai/dsh-prompt-presets/types'
import type { PromptPresetScope } from '@deepseek-ai/dsh-prompt-presets/types'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { matchBlocker } from './match-model.ts'
import {
  autoSelectBlocker, draftAutoSelect, draftBlocker, emptyRule, idBlocker, mintRuleKey, wireAutoSelect, wireRules,
  type Blocker, type PresetDraft,
} from './preset-model.ts'

/** How this page is reading the Host. */
export type PageStatus = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'

/** A finished write the page names in a toast. */
export interface PageNotice {
  /** Changes with every notice, so the same text shows again. */
  readonly id: number
  readonly kind: 'created' | 'saved' | 'deleted'
  /** The preset's display name. */
  readonly name: string
}

/** What the preview last produced. */
export interface PreviewState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  /** Sections the assembly produces with no preset at all. */
  baseline: readonly PromptPresetPreviewSection[]
  /** Exact names available before each rule, when supplied by the Host. */
  ruleSectionNames?: readonly (readonly string[])[] | undefined
  /** Sections after the candidate's rules. */
  sections: readonly PromptPresetPreviewSection[]
  /** The rendered prompt a step would commit under the candidate. */
  prompt: string
  /** The rendered prompt with no preset. */
  baselinePrompt: string
  /** What the candidate could not do exactly as written. */
  warnings: readonly PromptPresetWarning[]
  /** Template ids the preview applied, in application order; the draft's id among them. */
  templates: readonly string[]
}

/**
 * What the preview applies: the draft over the templates the previewed task
 * already runs, in the global order, or the draft alone.
 */
export type PreviewScope = 'stack' | 'alone'

/** Everything the page renders. */
export interface PromptPresetPageState {
  status: PageStatus
  error: string | null
  /** Whether this deployment can store a preset at all. */
  writable: boolean
  /** Deployment protections also apply to manually entered names without a session. */
  protectedSections: readonly string[]
  rows: readonly PromptPresetRow[]
  /** Preset used by tasks that name none; `''` when there is none. */
  defaultId: string
  /** Whether a roster write is in flight. */
  busy: boolean
  /** Roster revision of the latest read, which fences a reorder. */
  revision: number | undefined
  /** What the preview applies the draft with. */
  previewScope: PreviewScope
  selectedId: string | null
  draft: PresetDraft | null
  saving: boolean
  saveError: string | null
  /** Whether the last save was refused because the preset had changed elsewhere since the draft opened. */
  saveConflict: boolean
  pendingDelete: string | null
  deleting: boolean
  /** 删除之前没能从各层去掉这个预设，因此没有删除；没有原因时 `reason` 省略。 */
  deleteRefused: { readonly reason?: string } | null
  /** 是否由管理会话默认值的插件设置默认预设；为 false 时，在这里设置部署的默认预设。 */
  layeredDefaults: boolean
  /** 打开的预设在哪些层作为默认值；没有加载管理会话默认值的插件时为 null。 */
  targets: DefaultTargetsState | null
  /** 保存后，打开的预设不再是部署的默认预设。 */
  defaultDropped: boolean
  /** 预设已保存，而它在哪些地方作为默认值没有保存。 */
  targetsUnsaved: boolean
  /**
   * Set while an action would discard unsaved edits: `to` names the preset the
   * editor opens next, the draft's own for a reset to its stored values, or is
   * `null` when the editor closes.
   */
  pendingSwitch: { readonly to: string | null } | null
  preview: PreviewState
  /** Title of the task the preview assembles the prompt of; null while the main view shows none. */
  previewTask: string | null
  /** The latest finished write, until its toast ends. */
  notice: PageNotice | null
}

const EMPTY_PREVIEW: PreviewState = {
  status: 'idle',
  error: null,
  baseline: [],
  sections: [],
  prompt: '',
  baselinePrompt: '',
  warnings: [],
  templates: [],
}

const INITIAL: PromptPresetPageState = {
  status: 'idle',
  error: null,
  writable: false,
  rows: [],
  protectedSections: [],
  defaultId: '',
  busy: false,
  revision: undefined,
  previewScope: 'stack',
  selectedId: null,
  draft: null,
  saving: false,
  saveError: null,
  saveConflict: false,
  pendingDelete: null,
  deleting: false,
  deleteRefused: null,
  layeredDefaults: false,
  targets: null,
  defaultDropped: false,
  targetsUnsaved: false,
  pendingSwitch: null,
  preview: EMPTY_PREVIEW,
  previewTask: null,
  notice: null,
}

/** How long an edit rests before the Host is asked to redraw the preview. */
const PREVIEW_DEBOUNCE_MS = 300

/** Roster, editor, and preview of the prompt-presets page. */
export class PromptPresetPageController {
  /** What the page renders, bound by the renderer as `usePromptPresetPage`. */
  readonly store: SnapshotStore<PromptPresetPageState> = createSnapshotStore(INITIAL)

  /** The read in flight, so concurrent callers share one request. */
  private loadFlight: Promise<void> | undefined
  /** Whether a read arrived while one was already running. */
  private reloadRequested = false

  /** The same flag through a getter, which `load()` may have set mid-await. */
  private get reloadPending(): boolean {
    return this.reloadRequested
  }
  /** The pending preview timer, cleared on teardown. */
  private previewTimer: ReturnType<typeof setTimeout> | undefined
  /** Monotonic preview generation, so a late reply cannot overwrite a newer one. */
  private previewGeneration = 0
  /** The session the preview is drawn against, when one is open. */
  private previewSession: SessionId | undefined
  /** Template ids that session runs, from its projection. */
  private previewActive: readonly string[] = []
  /** 打开的预设的“默认用于”；新建的预设在保存之前没有 id。 */
  private targets: { readonly id: string | undefined; readonly editor: DefaultTargetsEditor; readonly unfollow: () => void } | undefined

  constructor(
    private readonly ctx: ClientContext,
    private readonly rosterChanged: () => void = () => {},
  ) {}

  /** Merge one patch into the rendered state. */
  private set(patch: Partial<PromptPresetPageState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /** Merge one patch into the preview slice. */
  private setPreview(patch: Partial<PreviewState>): void {
    this.set({ preview: { ...this.store.getSnapshot().preview, ...patch } })
  }

  /**
   * Point the preview at one session, or at none.
   * @param sessionId - the session to preview against.
   * @param active - the template ids that session runs, in order.
   * @param title - the session's display title, which the preview names.
   */
  setPreviewSession(sessionId: SessionId | undefined, active: readonly string[] = [], title = ''): void {
    const previewTask = sessionId === undefined ? null : title
    if (this.store.getSnapshot().previewTask !== previewTask) this.set({ previewTask })
    const moved = this.previewSession !== sessionId
    if (!moved && active.join('\n') === this.previewActive.join('\n')) return
    this.previewSession = sessionId
    this.previewActive = active
    if (moved) this.set({ preview: EMPTY_PREVIEW })
    if (this.store.getSnapshot().previewScope === 'stack' || moved) this.schedulePreview({ immediate: true })
  }

  /**
   * Preview the draft over the task's other templates, or alone.
   * @param previewScope - what the preview applies the draft with.
   */
  setPreviewScope(previewScope: PreviewScope): void {
    if (this.store.getSnapshot().previewScope === previewScope) return
    this.set({ previewScope })
    this.schedulePreview({ immediate: true })
  }

  /**
   * Read the roster, coalescing concurrent callers.
   * @returns when the newest read has been applied.
   */
  async load(): Promise<void> {
    if (this.loadFlight !== undefined) {
      this.reloadRequested = true
      return this.loadFlight
    }
    this.loadFlight = this.drainLoads()
    try {
      await this.loadFlight
    } finally {
      this.loadFlight = undefined
    }
  }

  /** Run reads until no further one was requested while the last was running. */
  private async drainLoads(): Promise<void> {
    do {
      this.reloadRequested = false
      await this.loadOnce()
    } while (this.reloadPending)
  }

  /** One roster read. */
  private async loadOnce(): Promise<void> {
    if (this.store.getSnapshot().status === 'idle') this.set({ status: 'loading' })
    const result = await this.ctx.remote.promptPresets.list()
    if (!result.ok) {
      // A deployment that composes no store answers this way; rendering nothing
      // is the honest result, not an error the user can act on.
      if (result.error.code === 'gateway/invocation-unavailable') {
        this.set({ status: 'unavailable', error: null })
        return
      }
      this.set({ status: 'error', error: result.error.message })
      return
    }
    const roster = result.value
    const previous = this.store.getSnapshot()
    this.set({
      status: 'ready',
      error: null,
      writable: roster.writable,
      protectedSections: roster.protectedSections,
      rows: roster.presets,
      defaultId: roster.default,
      revision: roster.revision,
      layeredDefaults: this.ctx.get('defaultTargets') !== undefined,
    })
    this.followRoster(previous)
  }

  /**
   * Bring the open draft to a new roster. A draft without edits shows the stored values, and closes with its deleted
   * preset. An edited one stays as it is, and keeps the revision it opened at once its preset changed elsewhere, so
   * its save is refused instead of overwriting that change.
   */
  private followRoster(previous: PromptPresetPageState): void {
    const { draft, rows, revision, saving } = this.store.getSnapshot()
    if (draft === null || draft.creating || saving) return
    const before = previous.rows.find(entry => entry.promptPreset === draft.id)
    const row = rows.find(entry => entry.promptPreset === draft.id)
    if (row === undefined) {
      // A read that began before a create settled does not know the new preset yet.
      if (!draft.dirty && before !== undefined) this.shut()
      return
    }
    if (!draft.dirty) {
      if (sameContent(rowInput(row), draftInput(draft))) this.set({ draft: { ...draft, revision } })
      else this.open(draft.id)
      return
    }
    if (draft.revision === previous.revision && before !== undefined && sameContent(rowInput(before), rowInput(row))) {
      this.set({ draft: { ...draft, revision } })
    }
  }

  /**
   * Open one preset in the editor.
   * @param id - the preset to edit.
   */
  select(id: string): void {
    if (this.unsaved() && this.store.getSnapshot().draft?.id !== id) {
      this.set({ pendingSwitch: { to: id } })
      return
    }
    this.open(id)
  }

  /** Close the editor, asking first when the draft has unsaved edits. */
  close(): void {
    const { draft, saving } = this.store.getSnapshot()
    if (draft === null || saving) return
    if (this.unsaved()) {
      this.set({ pendingSwitch: { to: null } })
      return
    }
    this.shut()
  }

  /** Drop the open draft and its preview without asking. */
  private shut(): void {
    if (this.previewTimer !== undefined) clearTimeout(this.previewTimer)
    this.previewTimer = undefined
    // A preview reply still in flight belongs to the draft being dropped.
    this.previewGeneration += 1
    this.leaveTargets()
    this.set({ selectedId: null, draft: null, pendingSwitch: null, saveError: null, saveConflict: false, preview: EMPTY_PREVIEW })
  }

  /** Seed the editor from the roster row; a preset that is gone closes it. */
  private open(id: string): void {
    const state = this.store.getSnapshot()
    const row = state.rows.find(entry => entry.promptPreset === id)
    if (row === undefined) {
      this.shut()
      return
    }
    if (this.targets?.id !== id) this.followTargets(id)
    this.set({
      selectedId: id,
      pendingSwitch: null,
      saveError: null,
      saveConflict: false,
      draft: draftOf(row, state.revision),
      preview: EMPTY_PREVIEW,
    })
    this.schedulePreview({ immediate: true })
  }

  /** Open the editor on a preset that saving will create. */
  beginCreate(): void {
    this.create({
      id: '', name: '', description: '', rules: [], ...draftAutoSelect(undefined),
      exclusive: false, match: [], revision: undefined, creating: true, dirty: false,
    })
  }

  /**
   * 以一个预设的内容打开新预设的页面；“默认用于”不复制。
   * @param id - 被复制的预设。
   * @param name - 新预设的名称。
   */
  duplicate(id: string, name: string): void {
    const { rows } = this.store.getSnapshot()
    const row = rows.find(entry => entry.promptPreset === id)
    if (row === undefined || this.unsaved()) return
    this.create({ ...draftOf(row, undefined), id: unusedId(rows, `${id}-copy`), name, creating: true, dirty: true })
  }

  private create(draft: PresetDraft): void {
    this.followTargets(undefined)
    this.set({
      selectedId: null,
      pendingSwitch: null,
      saveError: null,
      saveConflict: false,
      draft,
      preview: EMPTY_PREVIEW,
    })
    this.schedulePreview({ immediate: true })
  }

  /** Give up the staged edits after asking: a stored preset shows its stored values again, and a new one closes. */
  discard(): void {
    const { draft, saving } = this.store.getSnapshot()
    if (draft === null || saving) return
    if (this.unsaved()) this.set({ pendingSwitch: { to: draft.creating ? null : draft.id } })
    else this.shut()
  }

  /**
   * Choose the id a new preset is stored under.
   * @param id - the id as typed.
   */
  setId(id: string): void {
    if (this.store.getSnapshot().draft?.creating === true) this.patchDraft({ id }, false)
  }

  /**
   * The complaint about a new preset's id, when there is one.
   * @returns the blocker, or undefined for a usable id and for a stored preset.
   */
  idBlocker(): Blocker | undefined {
    const { draft, rows } = this.store.getSnapshot()
    return draft?.creating === true ? idBlocker(draft.id, rows.map(row => row.promptPreset)) : undefined
  }

  /** Discard the staged edits and follow through on the action that asked. */
  confirmSwitch(): void {
    const { draft, pendingSwitch: pending } = this.store.getSnapshot()
    if (pending === null) return
    if (pending.to === null) this.shut()
    else {
      if (pending.to === draft?.id) this.reloadTargets()
      this.open(pending.to)
    }
  }

  /** Keep editing after a blocked switch. */
  cancelSwitch(): void {
    this.set({ pendingSwitch: null })
  }

  /** 开始编辑一个预设的“默认用于”，并把它的状态放进页面状态。 */
  private followTargets(id: string | undefined): void {
    this.leaveTargets()
    const editor = this.ctx.get('defaultTargets')?.edit('prompt-preset', id)
    if (editor === undefined) return
    const follow = (): void => { this.set({ targets: editor.store.getSnapshot() }) }
    this.targets = { id, editor, unfollow: editor.store.subscribe(follow) }
    follow()
  }

  private leaveTargets(): void {
    this.targets?.unfollow()
    this.targets?.editor.close()
    this.targets = undefined
    this.set({ targets: null, defaultDropped: false, targetsUnsaved: false })
  }

  /**
   * 修改“默认用于”；改动与预设一起保存。
   * @param change - 对各层的修改。
   */
  changeTargets(change: Parameters<DefaultTargetsEditor['change']>[0]): void {
    if (this.store.getSnapshot().saving) return
    this.set({ targetsUnsaved: false })
    this.targets?.editor.change(change)
  }

  /** 让打开的预设不再是部署的默认预设；与预设一起保存。 */
  dropDefault(): void {
    if (!this.store.getSnapshot().saving) this.set({ defaultDropped: true, targetsUnsaved: false })
  }

  /** 放弃“默认用于”的改动，并重新读取各层。 */
  reloadTargets(): void {
    this.set({ defaultDropped: false, targetsUnsaved: false })
    void this.targets?.editor.revert()
  }

  /** 打开的预设或它的“默认用于”是否有未保存的改动。 */
  private unsaved(): boolean {
    return hasUnsaved(this.store.getSnapshot())
  }

  /** Patch the open draft and mark it edited. */
  private patchDraft(patch: Partial<PresetDraft>, redraw = true): void {
    const { draft, preview } = this.store.getSnapshot()
    if (draft === null) return
    let ruleSectionNames = preview.ruleSectionNames
    if (patch.rules !== undefined) {
      this.previewGeneration += 1
      // Rule N's input still matches when the first changed rule is N itself.
      const firstChange = patch.rules.findIndex((entry, i) => entry !== draft.rules[i])
      ruleSectionNames = ruleSectionNames?.slice(0, firstChange < 0 ? patch.rules.length : firstChange + 1)
    }
    this.set({
      draft: { ...draft, ...patch, dirty: true },
      preview: ruleSectionNames === preview.ruleSectionNames ? preview : { ...preview, ruleSectionNames },
      saveError: null,
      saveConflict: false,
    })
    if (redraw) this.schedulePreview()
  }

  /**
   * Rename the open preset.
   * @param name - the new display name.
   */
  setName(name: string): void {
    this.patchDraft({ name }, false)
  }

  /**
   * Redescribe the open preset.
   * @param description - the new one-sentence description.
   */
  setDescription(description: string): void {
    this.patchDraft({ description }, false)
  }

  /**
   * Replace the open preset's model-name patterns.
   * @param autoModels - the patterns as typed, one per line.
   */
  setAutoModels(autoModels: string): void {
    this.patchDraft({ autoModels }, false)
  }

  /**
   * Include or exclude one agent scope from the automatic selection.
   * @param scope - the scope whose checkbox changed.
   * @param checked - whether the scope should apply.
   */
  setAutoScope(scope: PromptPresetScope, checked: boolean): void {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    const others = draft.autoScopes.filter(entry => entry !== scope)
    this.patchDraft({ autoScopes: checked ? [...others, scope] : others }, false)
  }

  /**
   * Make the open template run alone when it applies, or stack with others.
   * @param exclusive - whether it runs alone.
   */
  setExclusive(exclusive: boolean): void {
    this.patchDraft({ exclusive })
  }

  /**
   * Replace the open template's match selectors.
   * @param match - the selectors, any one of which applies the template.
   */
  setMatch(match: readonly PromptTemplateSelector[]): void {
    this.patchDraft({ match }, false)
  }

  /**
   * Append one rule of the chosen kind.
   * @param kind - the rule kind to add.
   * @returns the new rule's editor key, or undefined while no draft is open.
   */
  addRule(kind: PromptRuleKind): string | undefined {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return undefined
    const key = mintRuleKey()
    this.patchDraft({ rules: [...draft.rules, { key, rule: emptyRule(kind), fresh: true }] })
    return key
  }

  /**
   * Remove one rule.
   * @param key - the editor key of the rule to remove.
   */
  removeRule(key: string): void {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    this.patchDraft({ rules: draft.rules.filter(entry => entry.key !== key) })
  }

  /**
   * Move one rule to another position of its stack.
   * @param key - the editor key of the rule to move.
   * @param to - its index in the new order.
   */
  moveRule(key: string, to: number): void {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    const index = draft.rules.findIndex(entry => entry.key === key)
    if (index < 0 || to < 0 || to >= draft.rules.length || to === index) return
    const rules = [...draft.rules]
    const [moved] = rules.splice(index, 1)
    // The splice above removed exactly the entry `index` addressed.
    rules.splice(to, 0, moved as (typeof rules)[number])
    this.patchDraft({ rules })
  }

  /**
   * Replace one rule's own fields.
   * @param key - the editor key of the rule to change.
   * @param rule - the rule as it now stands.
   */
  patchRule(key: string, rule: PromptRule): void {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    this.patchDraft({
      rules: draft.rules.map(entry => entry.key === key ? { key, rule } : entry),
    })
  }

  /**
   * Turn one rule on or off without deleting it.
   * @param key - the editor key of the rule to toggle.
   * @param enabled - whether it should participate.
   */
  setRuleEnabled(key: string, enabled: boolean): void {
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    const entry = draft.rules.find(rule => rule.key === key)
    if (entry === undefined) return
    // The switch does not fill in the rule, so an unfinished one stays unfinished.
    this.patchDraft({ rules: draft.rules.map(rule => rule === entry ? { ...entry, rule: { ...entry.rule, enabled } } : rule) })
  }

  /**
   * Store the open draft, creating the preset when it is new, then the layers that use it, and keep it open.
   * 两次写入相互独立：“默认用于”没有保存时，它的改动留在页面上，再次保存只写这一部分。
   * @returns when the write and the re-read have settled.
   */
  async save(): Promise<void> {
    const state = this.store.getSnapshot()
    const draft = state.draft
    if (draft === null || !this.unsaved() || state.saving || this.idBlocker() !== undefined) return
    if (draftBlocker(draft, state.preview.baseline.map(section => section.name), state.protectedSections) !== undefined) return
    if (autoSelectBlocker(draft) !== undefined || matchBlocker(draft.match) !== undefined) return
    this.set({ saving: true, saveError: null, saveConflict: false, targetsUnsaved: false })
    const content = draftInput(draft)
    if (draft.dirty && !await this.saveDocument(draft, content, state.rows)) return
    const { targets } = this
    const layered = this.store.getSnapshot().targets?.dirty !== true || await targets?.editor.save(draft.id) === true
    const dropped = !this.store.getSnapshot().defaultDropped || (await this.ctx.remote.promptPresets.setDefault('')).ok
    if (dropped) this.set({ defaultDropped: false })
    const done = layered && dropped
    this.set({ saving: false, targetsUnsaved: !done })
    await this.load()
    if (done) this.notify(draft.creating ? 'created' : 'saved', content.name)
    if (draft.dirty) this.rosterChanged()
  }

  private async saveDocument(draft: PresetDraft, content: PromptPresetInput, rows: readonly PromptPresetRow[]): Promise<boolean> {
    // An update replaces the whole document; the switch writes `enabled` and the list writes `order`, so send the stored ones back.
    const row = rows.find(entry => entry.promptPreset === draft.id)
    const document: PromptPresetInput = { ...row === undefined ? {} : { enabled: row.enabled, order: row.order }, ...content }
    const result = draft.creating
      ? await this.ctx.remote.promptPresets.create(draft.id, document)
      : await this.ctx.remote.promptPresets.update(draft.id, document, draft.revision)
    if (!result.ok) {
      this.set({
        saving: false, saveError: result.error.message, saveConflict: result.error.code === 'prompt-preset/conflict',
      })
      // The roster is read again, so that giving up the edits shows what changed.
      if (result.error.code === 'prompt-preset/conflict') await this.load()
      return false
    }
    // The page stays on the stored preset; its rule keys stay too, so open rules stay open.
    this.set({ selectedId: draft.id, draft: { ...draft, name: content.name, creating: false, dirty: false } })
    if (this.targets !== undefined) this.targets = { ...this.targets, id: draft.id }
    return true
  }

  /** Name a finished write in the page's toast. */
  private notify(kind: PageNotice['kind'], name: string): void {
    this.set({ notice: { id: (this.store.getSnapshot().notice?.id ?? 0) + 1, kind, name } })
  }

  /** Drop the toast of the last finished write. */
  dismissNotice(): void {
    this.set({ notice: null })
  }

  /**
   * Ask before deleting, or clear the question.
   * @param id - the preset to delete, or null to cancel.
   */
  confirmDelete(id: string | null): void {
    this.set({ pendingDelete: id, deleteRefused: null })
  }

  /**
   * Delete the preset the confirmation names, after the layers that use it; it stays when they could not be changed.
   * @returns when the write and the re-read have settled.
   */
  async remove(): Promise<void> {
    const state = this.store.getSnapshot()
    const id = state.pendingDelete
    if (id === null || state.deleting) return
    this.set({ deleting: true, deleteRefused: null })
    const deleteRefused = await this.ctx.get('defaultTargets')?.forget({ kind: 'prompt-preset', id })
    if (deleteRefused !== undefined) {
      this.set({ deleting: false, deleteRefused })
      return
    }
    const result = await this.ctx.remote.promptPresets.deletePreset(id)
    if (!result.ok) {
      this.set({ deleting: false, pendingDelete: null, error: result.error.message })
      return
    }
    this.set({ deleting: false, pendingDelete: null })
    if (state.selectedId === id) this.shut()
    await this.load()
    this.notify('deleted', state.rows.find(row => row.promptPreset === id)?.name ?? id)
    this.rosterChanged()
  }

  /**
   * Make one preset the default for tasks that name none.
   * @param id - the preset to make default, or `''` to clear it.
   * @returns when the write and the re-read have settled.
   */
  async setDefault(id: string): Promise<void> {
    const { busy, saving } = this.store.getSnapshot()
    if (busy || saving) return
    this.set({ busy: true })
    const result = await this.ctx.remote.promptPresets.setDefault(id)
    this.set({ busy: false, ...result.ok ? {} : { error: result.error.message } })
    if (!result.ok) return
    await this.load()
    this.rosterChanged()
  }

  /**
   * Turn one template on or off for every task, written at once.
   * @param id - the template to switch.
   * @param enabled - whether it can apply.
   * @returns when the write and the re-read have settled.
   */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const state = this.store.getSnapshot()
    const row = state.rows.find(entry => entry.promptPreset === id)
    if (row === undefined || state.busy || state.saving || row.enabled === enabled) return
    this.set({ busy: true, error: null })
    const result = await this.ctx.remote.promptPresets.update(id, { ...rowInput(row), enabled }, state.revision)
    this.set({ busy: false, ...result.ok ? {} : { error: result.error.message } })
    if (!result.ok) return
    await this.load()
    this.rosterChanged()
    if (this.store.getSnapshot().previewScope === 'stack') this.schedulePreview({ immediate: true })
  }

  /**
   * Move one template to a new position in the global order, written at once.
   * The list shows the new order while the write runs; a refused write
   * re-reads the stored order.
   * @param id - the template to move.
   * @param to - its index in the new order.
   * @returns when the write and the re-read have settled.
   */
  async move(id: string, to: number): Promise<void> {
    const state = this.store.getSnapshot()
    const from = state.rows.findIndex(row => row.promptPreset === id)
    if (from < 0 || state.busy) return
    const target = Math.max(0, Math.min(to, state.rows.length - 1))
    if (target === from) return
    const rows = [...state.rows]
    const [moved] = rows.splice(from, 1)
    rows.splice(target, 0, moved as PromptPresetRow)
    this.set({ busy: true, error: null, rows: rows.map((row, order) => ({ ...row, order })) })
    const result = await this.ctx.remote.promptPresets.reorder(rows.map(row => row.promptPreset), state.revision)
    this.set({ busy: false })
    await this.load()
    if (!result.ok) {
      // After the re-read, which clears the page's failure on success.
      this.set({ error: result.error.message })
      return
    }
    this.rosterChanged()
    if (this.store.getSnapshot().previewScope === 'stack') this.schedulePreview({ immediate: true })
  }

  /** Redraw the preview now, ignoring the debounce. */
  refreshPreview(): void {
    this.schedulePreview({ immediate: true })
  }

  /** Queue a preview redraw. */
  private schedulePreview(options: { immediate?: boolean } = {}): void {
    if (this.previewTimer !== undefined) clearTimeout(this.previewTimer)
    const run = (): void => { void this.runPreview() }
    if (options.immediate === true) {
      run()
      return
    }
    this.previewTimer = setTimeout(run, PREVIEW_DEBOUNCE_MS)
  }

  /** Ask the Host what the open draft would produce. */
  private async runPreview(): Promise<void> {
    const generation = ++this.previewGeneration
    const draft = this.store.getSnapshot().draft
    if (draft === null) return
    const session = this.previewSession
    if (session === undefined) {
      this.setPreview({ ...EMPTY_PREVIEW, status: 'ready' })
      return
    }
    this.setPreview({ status: 'loading', error: null })
    // The draft as it stands, not the stored preset, so an unsaved edit is what
    // the person sees.
    const state = this.store.getSnapshot()
    const stack = previewStack(draft, state.rows, state.previewScope === 'stack' ? this.previewActive : [])
    const result = await this.ctx.remote.promptPresets.previewStack(session, stack)
    if (generation !== this.previewGeneration) return
    if (!result.ok) {
      this.setPreview({ status: 'error', error: result.error.message })
      return
    }
    this.setPreview({
      status: 'ready',
      error: null,
      sections: result.value.sections,
      ruleSectionNames: result.value.ruleSectionNames,
      prompt: result.value.prompt,
      baseline: result.value.baselineSections,
      baselinePrompt: result.value.baselinePrompt,
      warnings: result.value.warnings,
      templates: stack.map(item => item.promptPreset),
    })
  }

  /** Stop the pending preview redraw, so nothing fires after teardown. */
  dispose(): void {
    if (this.previewTimer !== undefined) clearTimeout(this.previewTimer)
    this.previewTimer = undefined
    this.leaveTargets()
  }
}

/**
 * 打开的预设是否有未保存的改动，包括它在哪些地方作为默认值。
 * @param state - 页面状态。
 * @returns 有改动时为 true。
 */
export function hasUnsaved(state: Pick<PromptPresetPageState, 'draft' | 'targets' | 'defaultDropped'>): boolean {
  return state.draft?.dirty === true || state.targets?.dirty === true || state.defaultDropped
}

/** The editor's draft of a stored preset. */
function draftOf(row: PromptPresetRow, revision: number | undefined): PresetDraft {
  return {
    id: row.promptPreset,
    name: row.name,
    description: row.description ?? '',
    rules: row.rules.map(rule => ({ key: mintRuleKey(), rule })),
    ...draftAutoSelect(row.autoSelect),
    exclusive: row.exclusive,
    match: row.match ?? [],
    revision,
    creating: false,
    dirty: false,
  }
}

/** An id no stored preset has: the base, or the base with a number. */
function unusedId(rows: readonly PromptPresetRow[], base: string): string {
  const taken = new Set(rows.map(row => row.promptPreset))
  let id = base
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${String(suffix)}`
  return id
}

/**
 * 换掉还没有填好的内容，得到 Host 能够预览的预设：不能使用的 id 换成没有使用的，没写完的规则关闭，不完整的匹配条件去掉。
 * @param rows - 已保存的预设。
 * @param draft - 编辑中的预设。
 * @param unnamed - 没有名称时使用的名称。
 * @returns 预览使用的 id 和文档。
 */
export function previewedPreset(
  rows: readonly PromptPresetRow[], draft: PresetDraft, unnamed: string,
): { readonly id: string; readonly document: PromptPresetInput } {
  const row = draft.creating ? undefined : rows.find(entry => entry.promptPreset === draft.id)
  const unusable = draft.creating && idBlocker(draft.id, rows.map(entry => entry.promptPreset)) !== undefined
  const { autoSelect, match, ...content } = draftInput(draft)
  return {
    id: unusable ? unusedId(rows, 'new-preset') : draft.id,
    document: {
      ...row === undefined ? {} : { enabled: row.enabled, order: row.order },
      ...content,
      name: draft.name.trim() === '' ? unnamed : draft.name,
      rules: wireRules(draft),
      ...autoSelect === undefined || autoSelectBlocker(draft) !== undefined ? {} : { autoSelect },
      ...match === undefined || matchBlocker(match) !== undefined ? {} : { match },
    },
  }
}

/**
 * The writable document of a stored row, for a write that changes one field.
 * @param row - the roster row.
 * @returns the document the row was stored from.
 */
export function rowInput(row: PromptPresetRow): PromptPresetInput {
  return {
    name: row.name,
    ...row.description === undefined ? {} : { description: row.description },
    rules: row.rules,
    ...row.autoSelect === undefined ? {} : { autoSelect: row.autoSelect },
    enabled: row.enabled,
    order: row.order,
    exclusive: row.exclusive,
    ...row.match === undefined ? {} : { match: row.match },
  }
}

/** The document a draft is stored as. Its rules go as written: a save waits until every enabled rule is usable. */
function draftInput(draft: PresetDraft): PromptPresetInput {
  const autoSelect = wireAutoSelect(draft)
  return {
    exclusive: draft.exclusive,
    ...draft.match.length === 0 ? {} : { match: draft.match },
    name: draft.name.trim() === '' ? draft.id : draft.name,
    ...draft.description === '' ? {} : { description: draft.description },
    rules: draft.rules.map(entry => entry.rule),
    ...autoSelect === undefined ? {} : { autoSelect },
  }
}

/** Whether two documents agree in the fields the editor stages; the switch and the list write the others. */
function sameContent(a: PromptPresetInput, b: PromptPresetInput): boolean {
  const fields = ({ name, description, rules, autoSelect, exclusive, match }: PromptPresetInput) =>
    [name, description ?? '', rules, autoSelect ?? null, exclusive === true, match ?? []]
  return deepEqualJson(fields(a), fields(b))
}

/**
 * The stack a preview applies: the draft at its own position among the
 * enabled templates the task runs, ordered as the Host orders them; the first
 * exclusive template among them, when there is one, applies alone.
 * @param draft - the open draft, which stands in for its stored row.
 * @param rows - the roster, in global order.
 * @param active - template ids the previewed task runs; empty previews the draft alone.
 * @returns the stack items in application order.
 */
export function previewStack(
  draft: PresetDraft,
  rows: readonly PromptPresetRow[],
  active: readonly string[],
): PromptPresetStackItem[] {
  const draftItem: PromptPresetStackItem = {
    promptPreset: draft.id,
    document: { name: draft.name, rules: wireRules(draft), exclusive: draft.exclusive },
  }
  const ids = new Set([...active, draft.id])
  const items = rows
    .filter(row => ids.has(row.promptPreset) && (row.promptPreset === draft.id || row.enabled))
    .map(row => row.promptPreset === draft.id ? draftItem : { promptPreset: row.promptPreset, document: rowInput(row) })
  if (!items.includes(draftItem)) items.push(draftItem)
  const exclusive = items.find(item => item.document.exclusive === true)
  return exclusive === undefined ? items : [exclusive]
}
