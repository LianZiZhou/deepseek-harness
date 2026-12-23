/**
 * Stage edits until explicit save. A field is overridden whenever the user layer contains it, even when
 * its value equals the composition default.
 * @see [Component catalog](../../../README.md#component-catalog)
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** What the model reads of one Host entry's form. */
export interface SettingsFormScopeSnapshot<T> {
  /** `ready` while the Host serves the entry to this client; the form renders nothing otherwise. */
  status: 'loading' | 'ready' | 'unavailable'
  /** Last accepted schema-resolved section; undefined before the first acceptance. */
  value: T | undefined
  /** Composition layer the value resolves over: what a field reverts to once cleared. */
  base: unknown
  /** Raw user layer as stored; a field's PRESENCE here is what marks it overridden. */
  user: unknown
  /** Whether the Host document accepts writes. */
  writable: boolean
  /** Revision the snapshot was read at; a save fences its mutation with the revision its drafts were checked against. */
  revision: number | undefined
}

/** One path edit a save sends, as the shared configuration form's `mutate` accepts it. */
export type SettingsFormPathOp =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] }

/** The entry form the model stages over: the reads and the atomic write of the form `ui-settings` shares per Host entry. */
export interface SettingsFormScope<T> {
  /** @returns the current sync snapshot. */
  getSnapshot(): SettingsFormScopeSnapshot<T>
  /**
   * Observe snapshot replacements.
   * @param listener - invoked after each snapshot change.
   * @returns the disposer removing this listener.
   */
  subscribe(listener: () => void): () => void
  /**
   * Apply ordered field edits in one revision-fenced write.
   * @param ops - the edits, in staging order.
   * @param expectedRevision - the revision the drafts were checked against, when known.
   * @returns true for Host acceptance, false for refusal, after any recovery read.
   */
  mutate(ops: readonly SettingsFormPathOp[], expectedRevision?: number): Promise<boolean>
}

/** The write one field's staged text performs when the card is saved. */
export type SettingsFieldWrite =
  | { kind: 'set'; value: unknown }
  | { kind: 'clear' }
  /**
   * Edits to single members of the field's value, so members that another writer changes stay as they are. The
   * field reports no override.
   */
  | { kind: 'members'; members: readonly SettingsMemberWrite[] }

/** The edits one staged value sends. */
export interface SettingsMemberWrite {
  /** Path of the value inside the section; a save compares it to find what another writer changed. */
  path: readonly string[]
  /** The edits that store the draft, in order; none when it is stored already. */
  ops: readonly SettingsFormPathOp[]
}

/** How one section field converts between its stored value and its draft text. */
export interface SettingsFieldSpec {
  /** Field name inside the namespace section. */
  field: string
  /** Render a stored value as draft text; the empty string when the section carries none. */
  format: (value: unknown) => string
  /**
   * The write this draft text stages, or undefined when the text is not a
   * value this field accepts — which blocks the save rather than discarding it.
   */
  parse: (text: string) => SettingsFieldWrite | undefined
}

/**
 * A control whose value is written outside the settings section. A credential
 * literal never rides a response, so its draft has nothing to seed from: it is
 * blank until typed, and a blank draft writes nothing.
 */
export interface SettingsSecretSpec {
  /** Field name addressing this control inside the card's form. */
  field: string
  /** Write the staged text; resolves to whether the Host accepted it. */
  write: (text: string) => Promise<boolean>
}

/** One field as a card's control renders it. */
export interface SettingsFieldState {
  /** Draft text the control renders. */
  text: string
  /**
   * Whether saving would leave a user-layer entry for this field. A staged
   * edit answers for itself, so the badge previews the save rather than
   * reporting a state the pending edit already contradicts.
   */
  overridden: boolean
  /** Whether the draft is not a value this field accepts, which blocks saving. */
  invalid: boolean
}

/** Form state every plugin card shares. */
export interface SettingsFormShell {
  /** False while the namespace is not served to this client; the card renders nothing. */
  available: boolean
  /** Whether the Host document accepts writes. */
  writable: boolean
  /** Whether the form holds edits that a save would write. */
  dirty: boolean
  /** Whether any staged draft is invalid, which blocks the save. */
  invalid: boolean
  /** Whether a save is crossing the wire. */
  saving: boolean
  /** Whether the last save did not land as staged; cleared by the next edit or save. */
  failed: boolean
  /**
   * Set with {@link failed} when the save sent nothing because another writer changed a value it would write.
   * The next save overwrites that change.
   */
  conflict?: boolean
}

/** The write actions every plugin card's slot entry injects. */
export interface SettingsFormActions {
  /** Stage draft text for one field. */
  edit: (field: string, text: string) => void
  /** Stage a clear, so saving lets the field re-inherit the composition layer. */
  resetField: (field: string) => void
  /** Write every staged edit, then re-seed from what the Host accepted. */
  save: () => void
  /** Drop every staged edit. */
  discard: () => void
}

/** One field's staged edit. */
interface StagedEdit {
  /** Draft text the control renders. */
  text: string
  /** True when this edit clears the field whatever text it shows. */
  clear: boolean
  /** The accepted section the draft was last checked against; a value that differs from it was changed elsewhere. */
  from: unknown
}

/** One staged edit resolved into the write a save performs. */
interface PlannedWrite {
  /** Field this entry writes. */
  field: string
  /** Write a secret, and report whether the Host holds it afterwards. */
  run?: () => Promise<boolean>
  /** Edits of the section; undefined together with {@link run} when the draft is not a value the field accepts. */
  writes?: readonly SettingsMemberWrite[]
}

/** Whether a draft is not a value its field accepts, which blocks the save. */
function isRefused(item: PlannedWrite): boolean {
  return item.run === undefined && item.writes === undefined
}

/** Read the value at a path of the section through own members. */
function valueAt(section: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (node, key) => typeof node === 'object' && node !== null && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined,
    section,
  )
}

/** Whether a value differs between two accepted sections; key order counts, as it does in the stored document. */
function changed(before: unknown, after: unknown, path: readonly string[]): boolean {
  return JSON.stringify(valueAt(before, path)) !== JSON.stringify(valueAt(after, path))
}

/**
 * A whole-number field. An empty draft clears the field; any other draft that
 * is not a finite number blocks the save.
 * @param field - field name inside the namespace section.
 * @returns the field's conversion spec.
 */
export function settingsNumberField(field: string): SettingsFieldSpec {
  return {
    field,
    // A section that carries no number for this field renders empty rather
    // than as a value nobody chose.
    format: value => typeof value === 'number' ? String(value) : '',
    parse: (text) => {
      const trimmed = text.trim()
      if (trimmed === '') return { kind: 'clear' }
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) ? { kind: 'set', value: parsed } : undefined
    },
  }
}

/**
 * A free-text field. An empty draft clears the field, so emptying the control
 * and saving is the same gesture as resetting it.
 * @param field - field name inside the namespace section.
 * @returns the field's conversion spec.
 */
export function settingsTextField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'string' ? value : '',
    parse: (text) => {
      const trimmed = text.trim()
      return trimmed === '' ? { kind: 'clear' } : { kind: 'set', value: trimmed }
    },
  }
}

/**
 * An on/off field. Its draft text is `'true'` or `'false'`; an empty draft
 * clears the field, and any other text blocks the save.
 * @param field - field name inside the namespace section.
 * @returns the field's conversion spec.
 */
export function settingsBooleanField(field: string): SettingsFieldSpec {
  return {
    field,
    format: value => typeof value === 'boolean' ? String(value) : '',
    parse: (text) => {
      if (text === '') return { kind: 'clear' }
      if (text === 'true' || text === 'false') return { kind: 'set', value: text === 'true' }
      return undefined
    },
  }
}

/**
 * Stages one card's edits over one settings namespace and writes them on save.
 *
 * The form publishes through a snapshot store because slot components read
 * through a snapshot selector, while both the scope and the local drafts
 * change underneath; every projection is rebuilt from the two together.
 */
export class SettingsFormModel<T> {
  private readonly specs: Map<string, SettingsFieldSpec>
  private readonly secretSpecs: Map<string, SettingsSecretSpec>
  private readonly staged = new Map<string, StagedEdit>()
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribe: () => void
  private saving = false
  private failed = false
  private conflict = false

  /**
   * @param scope - the shared configuration form for this card's namespace.
   * @param specs - the section fields this card edits.
   * @param secrets - the card's write-only controls, written outside the section.
   */
  constructor(
    private readonly scope: SettingsFormScope<T>,
    specs: SettingsFieldSpec[],
    secrets: SettingsSecretSpec[] = [],
  ) {
    this.specs = new Map(specs.map(spec => [spec.field, spec]))
    this.secretSpecs = new Map(secrets.map(spec => [spec.field, spec]))
    this.unsubscribe = scope.subscribe(() => {
      this.followSection()
      this.publish()
    })
  }

  /**
   * Publish a projection of this form, rebuilt whenever the scope or a draft changes.
   * @param project - build the card's state from the form's current reads.
   * @returns the store the card's component reads through its bound selector.
   */
  bind<S>(project: () => S): SnapshotStore<S> {
    const store = createSnapshotStore(project())
    this.listeners.add(() => { store.set(project()) })
    return store
  }

  /**
   * Read the card-level state: what the Host serves, and what a save would do.
   * @returns the form state every card shares.
   */
  shell(): SettingsFormShell {
    const snapshot = this.scope.getSnapshot()
    const plan = this.plan()
    return {
      available: snapshot.status === 'ready',
      writable: snapshot.writable,
      dirty: plan.length > 0,
      invalid: plan.some(isRefused),
      saving: this.saving,
      failed: this.failed,
      ...this.conflict ? { conflict: true } : {},
    }
  }

  /**
   * Read one control's state.
   * @param field - field name of a section field or of a write-only control.
   * @returns the draft text, whether a save would leave an override, and whether it is invalid.
   */
  field(field: string): SettingsFieldState {
    const staged = this.staged.get(field)
    if (this.secretSpecs.has(field)) {
      return { text: staged?.text ?? '', overridden: false, invalid: false }
    }
    const spec = this.spec(field)
    if (staged === undefined) {
      return { text: spec.format(this.sectionValue(field)), overridden: this.stored(field), invalid: false }
    }
    const write = staged.clear ? { kind: 'clear' as const } : spec.parse(staged.text)
    return {
      text: staged.text,
      overridden: write?.kind === 'set',
      invalid: write === undefined,
    }
  }

  /**
   * Build the edit, reset, save, and discard actions bound to this form.
   * @returns the actions a card's slot entry injects.
   */
  actions(): SettingsFormActions {
    return {
      edit: (field, text) => { this.stage(field, { text, clear: false }) },
      resetField: (field) => {
        this.stage(field, { text: this.spec(field).format(this.baseValue(field)), clear: true })
      },
      save: () => { void this.save() },
      discard: () => {
        if (this.staged.size === 0 && !this.failed) return
        this.staged.clear()
        this.clearFailure()
        this.publish()
      },
    }
  }

  /**
   * Write every staged edit, then re-seed from what the Host accepted.
   *
   * The Host is the only authority on whether a value was accepted — its
   * validators own the constraints no schema can express — so the outcome is
   * read back from the section rather than predicted here. A save that did not
   * land keeps its drafts, so the user can correct them instead of retyping.
   *
   * Values without a draft keep what other writers stored meanwhile. A save
   * that would overwrite such a change sends nothing and reports a conflict;
   * the next save overwrites it.
   * @returns settlement after every write and the read-back.
   */
  async save(): Promise<void> {
    const plan = this.plan()
    if (!plan.length || this.saving || !this.scope.getSnapshot().writable || plan.some(isRefused)) return
    this.saving = true
    this.clearFailure()
    this.publish()
    try {
      let landed = false
      while (!landed) {
        const { revision } = this.snapshotOf()
        if (this.reportConflict()) { this.failed = true; return }
        const ops = this.plan().flatMap(item => item.writes ?? []).flatMap(write => write.ops)
        landed = ops.length === 0 || await this.scope.mutate(ops, revision)
        // Another writer was faster when the refusal came with a newer section; the write is then built again on that one.
        if (!landed && this.snapshotOf().revision === revision) { this.failed = true; return }
      }
      for (const [field] of this.sectionDrafts()) this.staged.delete(field)
      for (const item of plan) if (item.run) landed = await item.run() && landed
      if (landed) this.staged.clear()
      this.failed = !landed
    } catch (_error) {
      this.failed = true
    } finally {
      this.saving = false
      this.publish()
    }
  }

  /** Release the form's accepted-value subscription. */
  dispose(): void { this.unsubscribe(); this.listeners.clear() }

  /**
   * Every staged edit a save would write. An entry whose draft is not a value
   * its field accepts carries no write: the form is still dirty, and the save
   * refuses rather than dropping the edit.
   * @returns the planned writes, in the order the fields were staged.
   */
  private plan(): PlannedWrite[] {
    const plan: PlannedWrite[] = []
    for (const [field, staged] of this.staged) {
      const secret = this.secretSpecs.get(field)
      if (secret !== undefined) {
        const value = staged.text.trim()
        if (value !== '') plan.push({ field, run: () => secret.write(value) })
        continue
      }
      const writes = this.writesOf(field, staged)
      if (writes === undefined) plan.push({ field })
      else if (writes.length > 0) plan.push({ field, writes })
    }
    return plan
  }

  /** The section edits one draft stages; undefined when the draft is not a value its field accepts. */
  private writesOf(field: string, staged: StagedEdit): readonly SettingsMemberWrite[] | undefined {
    const path = [field]
    if (staged.clear) return this.stored(field) ? [{ path, ops: [{ op: 'unset', path }] }] : []
    const spec = this.spec(field)
    if (staged.text === spec.format(this.sectionValue(field))) return []
    const write = spec.parse(staged.text)
    if (write === undefined) return undefined
    switch (write.kind) {
      case 'clear': return [{ path, ops: [{ op: 'unset', path }] }]
      case 'set': return [{ path, ops: [{ op: 'set', path, value: write.value }] }]
      case 'members': return write.members.filter(member => member.ops.length > 0)
    }
  }

  /** The drafts of section fields, without the secrets. */
  private sectionDrafts(): [string, StagedEdit][] {
    return [...this.staged].filter(([field]) => !this.secretSpecs.has(field))
  }

  /** Whether a draft would overwrite a value that changed since the draft was last checked. */
  private overwrites(field: string, staged: StagedEdit): boolean {
    const section = this.snapshotOf().value
    // A draft that is no value yet still belongs to its whole field.
    const writes = this.writesOf(field, staged) ?? [{ path: [field] }]
    return writes.some(write => changed(staged.from, section, write.path))
  }

  /**
   * Stop a save that would overwrite another writer's change, and check the drafts against the current section, so
   * the next save goes through.
   */
  private reportConflict(): boolean {
    const drafts = this.sectionDrafts()
    if (!drafts.some(([field, staged]) => this.overwrites(field, staged))) return false
    const section = this.snapshotOf().value
    for (const [, staged] of drafts) staged.from = section
    this.conflict = true
    return true
  }

  /**
   * Check the drafts against a replaced section. A draft that had settled back on the stored value ends, so that it
   * does not undo another writer's change. A draft whose value changed keeps its older section for the next save.
   */
  private followSection(): void {
    const section = this.snapshotOf().value
    for (const [field, staged] of this.sectionDrafts()) {
      if (!staged.clear && staged.text === this.spec(field).format(valueAt(staged.from, [field]))) this.staged.delete(field)
      else if (!this.overwrites(field, staged)) staged.from = section
    }
  }

  private stage(field: string, edit: Omit<StagedEdit, 'from'>): void {
    const held = this.staged.get(field)
    this.staged.set(field, { ...edit, from: held === undefined ? this.snapshotOf().value : held.from })
    this.clearFailure()
    this.publish()
  }

  private clearFailure(): void {
    this.failed = false
    this.conflict = false
  }

  private spec(field: string): SettingsFieldSpec {
    const spec = this.specs.get(field)
    // Every call site names a field this card declared; a missing one is a
    // wiring mistake that must not degrade into a silently inert control.
    if (spec === undefined) throw new Error(`plugin card has no field ${field}`)
    return spec
  }

  private snapshotOf(): SettingsFormScopeSnapshot<T> {
    return this.scope.getSnapshot()
  }

  private sectionValue(field: string): unknown {
    return (this.snapshotOf().value as Record<string, unknown> | undefined)?.[field]
  }

  private baseValue(field: string): unknown {
    return (this.snapshotOf().base as Record<string, unknown> | undefined)?.[field]
  }

  private userLayer(): Record<string, unknown> | undefined {
    return this.snapshotOf().user as Record<string, unknown> | undefined
  }

  private stored(field: string): boolean {
    const user = this.userLayer()
    return user !== undefined && Object.hasOwn(user, field)
  }

  private publish(): void {
    for (const listener of this.listeners) listener()
  }
}
