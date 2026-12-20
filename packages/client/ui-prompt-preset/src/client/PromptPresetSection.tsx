/**
 * The prompt-preset settings page: one card per preset in the global order
 * the presets stack in, in the Models page's list form, where a card is
 * dragged to reorder, switched on or off, and opens in place into its model
 * selectors, rule stack, and live preview.
 *
 * Edits are staged and written only on save, so the page can refuse a broken
 * rule beside the field rather than after a round trip, and a person can
 * abandon a draft without having stored anything.
 */

import { useCallback, useEffect, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import clsx from 'clsx'
import {
  Button, Checkbox, IconDragHandleOutlineRegular, IconPlusOutlineRegular, Input, Menu, Modal, Switch, Tag,
  useRowDragPreview,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PROMPT_PRESET_SCOPES } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type {
  PromptPresetRow, PromptPresetScope, PromptRule, PromptRuleKind, PromptTemplateSelector,
} from '@deepseek-ai/dsh-prompt-presets/types'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { RULE_KINDS, autoSelectBlocker, draftBlocker, isShadowed } from './preset-model.ts'
import { RuleCard } from './RuleCard.tsx'
import { PromptPresetPreview } from './PromptPreview.tsx'
import { TextArea } from './TextArea.tsx'
import type { PreviewScope, PromptPresetSectionState } from './section-store.ts'
import type { ModelCatalogState } from './model-catalog-store.ts'
import type { ModelsDevState } from './models-dev-store.ts'
import { AutoModelCatalog } from './AutoModelCatalog.tsx'
import { MatchChips, MatchEditor } from './MatchEditor.tsx'
import { matchBlocker } from './match-model.ts'
import css from './PromptPresetSection.module.css'

/** Registration-side business face for the settings section. */
export interface PromptPresetSectionInjected {
  hooks: {
    /** Section state bound by the renderer as usePromptPresetSection. */
    promptPresetSection: SnapshotStore<PromptPresetSectionState>
    /** Model catalog bound by the renderer as usePromptPresetModelCatalog. */
    promptPresetModelCatalog: SnapshotStore<ModelCatalogState>
    /** models.dev catalog bound by the renderer as usePromptPresetModelsDev. */
    promptPresetModelsDev: SnapshotStore<ModelsDevState>
    /** Active locale bound by the renderer as useLocale, for dates. */
    locale: ObservableSnapshot<LocaleSnapshot>
  }
  /** Read the roster. */
  load: () => Promise<void>
  /** Open one preset in the editor. */
  select: (id: string) => void
  /**
   * Close the editor, asking first when the draft has unsaved edits. Named
   * apart from the settings shell's own `close`, which closes the whole dialog.
   */
  closeEditor: () => void
  /** Resolve the unsaved-changes question. */
  confirmSwitch: () => void
  cancelSwitch: () => void
  /** Create dialog. */
  beginCreate: () => void
  cancelCreate: () => void
  patchCreate: (patch: { id?: string; name?: string }) => void
  confirmCreate: () => Promise<void>
  /** The localized complaint blocking the create dialog, when there is one. */
  createBlocker: () => { key: string; params?: Record<string, string> } | undefined
  /** Editor. */
  setName: (name: string) => void
  setDescription: (description: string) => void
  /** Replace the model-name patterns, one per line. */
  setAutoModels: (autoModels: string) => void
  /** Read the model catalog once, when it has not been read yet. */
  ensureModelCatalog: () => void
  /** Read the model catalog again now. */
  refreshModelCatalog: () => void
  /** Read the models.dev catalog once, when it has not been read yet. */
  ensureModelsDev: () => void
  /** Ask the Host to download models.dev now. */
  refreshModelsDev: () => void
  /** Turn one preset on or off for every task, written at once. */
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  /** Move one preset to an index of the global order, written at once. */
  move: (id: string, to: number) => Promise<void>
  /** Make the open preset run alone when it applies. */
  setExclusive: (exclusive: boolean) => void
  /** Replace the open preset's model selectors. */
  setMatch: (match: readonly PromptTemplateSelector[]) => void
  /** Preview the draft over the task's other presets, or alone. */
  setPreviewScope: (scope: PreviewScope) => void
  /** Check or uncheck one agent scope of the automatic selection. */
  setAutoScope: (scope: PromptPresetScope, checked: boolean) => void
  addRule: (kind: PromptRuleKind) => void
  removeRule: (key: string) => void
  moveRule: (key: string, direction: -1 | 1) => void
  patchRule: (key: string, rule: PromptRule) => void
  setRuleEnabled: (key: string, enabled: boolean) => void
  save: () => Promise<void>
  /** Roster actions; `''` clears the default. */
  setDefault: (id: string) => Promise<void>
  confirmDelete: (id: string | null) => void
  remove: () => Promise<void>
  /** Redraw the preview now. */
  refreshPreview: () => void
  /** Whether a session is open for the preview to run against. */
  hasSession: () => boolean
}

/** Full component props. */
export type PromptPresetSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.promptPreset'>
  & InjectFace<PromptPresetSectionInjected>

/**
 * Render the prompt-preset settings page.
 * @param props - composed slot props.
 * @returns the page, or null when this deployment stores no presets.
 */
export function PromptPresetSection(props: PromptPresetSectionProps) {
  const { usePromptPresetSection, load, beginCreate, t } = props
  const state = usePromptPresetSection(value => value)

  useEffect(() => { void load() }, [load])

  if (state.status === 'unavailable') return null

  const header = (
    <>
      <h2 className={css.title}>{t('nav')}</h2>
      <p className={css.intro}>{t('intro')}</p>
      <p className={css.intro}>{t('stackIntro')}</p>
    </>
  )

  // A first read that failed has no roster to keep on screen: the notice and
  // its retry are the page.
  if (state.status === 'error' && state.rows.length === 0) {
    return (
      <section className={css.section}>
        {header}
        <p className={css.error} role="alert">{t('error', { message: state.error ?? '' })}</p>
        <Button variant="outline" className={css.retry} onClick={() => { void load() }}>{t('retry')}</Button>
      </section>
    )
  }

  // Until the first answer, the header alone: a roster that is not known yet
  // is neither empty nor addable.
  if (state.status !== 'ready' && state.rows.length === 0) {
    return <section className={css.section}>{header}</section>
  }

  return (
    <section className={css.section}>
      {header}
      {state.writable ? null : <p className={css.notice}>{t('readOnly')}</p>}
      {state.error !== null && (
        <p className={css.error} role="alert">{t('error', { message: state.error })}</p>
      )}

      {state.rows.length === 0 && !state.writable
        ? <p className={css.muted}>{t('rosterEmpty')}</p>
        : null}
      {state.rows.length === 0
        ? null
        : (
          <PresetList {...props} state={state} />
        )}
      {state.writable
        ? (
          <button type="button" className={css.addButton} disabled={state.busy} onClick={beginCreate}>
            <IconPlusOutlineRegular size={14} />
            {t('newPreset')}
          </button>
        )
        : null}

      <CreateDialog {...props} state={state} />
      <SwitchDialog {...props} state={state} />
      <DeleteDialog {...props} state={state} />
    </section>
  )
}

/** Props every internal part shares: the page props plus the read state. */
type PartProps = PromptPresetSectionProps & { state: PromptPresetSectionState }

/** Where a dragged card would land: before or after the card under the pointer. */
type DropSide = 'before' | 'after'

function dropSide(event: DragEvent<HTMLElement>): DropSide {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/** The card list in global order, with drag reordering between cards. */
function PresetList(props: PartProps) {
  const { state, move } = props
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<{ id: string; side: DropSide } | null>(null)
  const end = () => {
    setDragging(null)
    setTarget(null)
  }
  const drop = (id: string, side: DropSide) => {
    if (dragging === null || dragging === id) {
      end()
      return
    }
    const from = state.rows.findIndex(row => row.promptPreset === dragging)
    const over = state.rows.findIndex(row => row.promptPreset === id)
    // The index after removal of the dragged card, so dropping on a neighbor's near edge stays put.
    const to = (side === 'before' ? over : over + 1) - (from < over ? 1 : 0)
    void move(dragging, to)
    end()
  }
  return (
    <ul className={css.rows}>
      {state.rows.map((row, index) => (
        <PresetCard
          key={row.promptPreset}
          {...props}
          row={row}
          position={index}
          order={{
            dragging: dragging === row.promptPreset,
            target: target?.id === row.promptPreset && dragging !== row.promptPreset ? target.side : undefined,
            canDrop: dragging !== null,
            onStart: () => { setDragging(row.promptPreset) },
            onEnd: end,
            onOver: (side) => {
              if (target?.id !== row.promptPreset || target.side !== side) setTarget({ id: row.promptPreset, side })
            },
            onLeave: () => { if (target?.id === row.promptPreset) setTarget(null) },
            onDrop: (side) => { drop(row.promptPreset, side) },
          }}
        />
      ))}
    </ul>
  )
}

/** One card's part in a drag. */
interface CardOrder {
  dragging: boolean
  target: DropSide | undefined
  canDrop: boolean
  onStart: () => void
  onEnd: () => void
  onOver: (side: DropSide) => void
  onLeave: () => void
  onDrop: (side: DropSide) => void
}

/** Every automatic selector a card summarizes: its `match` list, then its model-name patterns. */
function cardSelectors(row: PromptPresetRow): PromptTemplateSelector[] {
  const auto = row.autoSelect
  return [
    ...row.match ?? [],
    ...auto === undefined ? [] : auto.models.map(model => ({ model, scopes: auto.scopes })),
  ]
}

/** One preset: identity, order, switch, roster actions, and the editor when it is open. */
function PresetCard(props: PartProps & { row: PromptPresetRow; position: number; order: CardOrder }) {
  const { state, row, position, order, select, closeEditor, setDefault, confirmDelete, setEnabled, move, t } = props
  const preview = useRowDragPreview(css.dragPreview as string)
  const open = state.selectedId === row.promptPreset && state.draft !== null
  const ruleCount = t('ruleCount', { count: String(row.rules.length) })
  const reorderable = state.writable && !open && !state.busy && state.rows.length > 1
  const switchEnabled = useCallback((enabled: boolean) => { void setEnabled(row.promptPreset, enabled) }, [row.promptPreset, setEnabled])
  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (step === 0) return
    event.preventDefault()
    void move(row.promptPreset, position + step)
  }
  return (
    <li
      className={css.card}
      data-off={row.enabled ? undefined : true}
      data-dragging={order.dragging || undefined}
      data-drop-target={order.target}
      onDragOver={(event) => {
        if (!order.canDrop) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        order.onOver(dropSide(event))
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        order.onLeave()
      }}
      onDrop={(event) => {
        if (!order.canDrop) return
        event.preventDefault()
        order.onDrop(dropSide(event))
      }}
    >
      <div
        className={css.cardHead}
        draggable={reorderable || undefined}
        onDragStart={reorderable
          ? (event) => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('application/x-dsh-prompt-preset-order', row.promptPreset)
            order.onStart()
            preview.start(event, event.currentTarget.closest('li') ?? undefined)
          }
          : undefined}
        onDragEnd={() => { if (preview.clear()) order.onEnd() }}
      >
        <span className={css.identity}>
          {state.writable
            ? (
              <button
                type="button"
                className={css.grip}
                aria-label={t('card.reorder', { name: row.name })}
                title={t('card.reorderHint')}
                disabled={!reorderable}
                onKeyDown={onGripKey}
              >
                <IconDragHandleOutlineRegular size={14} />
              </button>
            )
            : null}
          <span className={css.name} title={row.name}>{row.name}</span>
          {row.isDefault ? <Tag tone="solid">{t('defaultTag')}</Tag> : null}
          {row.exclusive ? <Tag tone="outline">{t('card.exclusive')}</Tag> : null}
          {row.source === 'deployment' ? <Tag tone="outline">{t('builtIn')}</Tag> : null}
          {row.enabled ? null : <Tag tone="quiet">{t('card.disabled')}</Tag>}
        </span>
        <span className={css.cardActions}>
          {state.writable
            ? (
              <Button
                size="sm"
                variant="outline"
                disabled={state.busy}
                onClick={() => { void setDefault(row.isDefault ? '' : row.promptPreset) }}
              >
                {row.isDefault ? t('clearDefault') : t('setDefault')}
              </Button>
            )
            : null}
          <Button
            size="sm"
            variant="outline"
            aria-expanded={open}
            aria-label={`${t('edit')}: ${row.name}`}
            disabled={state.saving}
            onClick={() => { if (open) closeEditor(); else select(row.promptPreset) }}
          >
            {t('edit')}
          </Button>
          {state.writable && row.source === 'user'
            ? (
              <button
                type="button"
                className={css.dangerButton}
                aria-label={`${t('deletePreset')}: ${row.name}`}
                disabled={state.deleting}
                onClick={() => { confirmDelete(row.promptPreset) }}
              >
                {t('deletePreset')}
              </button>
            )
            : null}
          {state.writable
            ? (
              <Switch
                checked={row.enabled}
                label={t('card.enabled', { name: row.name })}
                disabled={state.busy}
                onChange={switchEnabled}
              />
            )
            : null}
        </span>
      </div>
      <p className={css.cardMeta}>
        {row.description === undefined || row.description === '' ? ruleCount : `${row.description} · ${ruleCount}`}
      </p>
      <MatchChips selectors={cardSelectors(row)} limit={4} t={t} />
      {open ? <Editor {...props} /> : null}
    </li>
  )
}

/** The open draft: metadata, rule stack, preview, actions. */
function Editor(props: PartProps) {
  const {
    state, setName, setDescription, setAutoModels, setAutoScope, addRule, removeRule, moveRule, patchRule, setRuleEnabled,
    save, closeEditor, refreshPreview, hasSession, t,
    usePromptPresetModelCatalog, ensureModelCatalog, refreshModelCatalog,
    usePromptPresetModelsDev, useLocale, ensureModelsDev, refreshModelsDev, setExclusive, setMatch, setPreviewScope,
  } = props
  const catalog = usePromptPresetModelCatalog(value => value)
  const modelsDev = usePromptPresetModelsDev(value => value)
  const locale = useLocale(value => value.active)
  const draft = state.draft
  /* v8 ignore next -- PresetCard renders the editor only while a draft is open. */
  if (draft === null) return null

  const sectionNames = state.preview.baseline.map(section => section.name)
  const blocked = draftBlocker(draft, sectionNames, state.protectedSections)
  const autoBlocked = autoSelectBlocker(draft) ?? matchBlocker(draft.match)
  const names = Object.fromEntries(state.rows.map(row => [row.promptPreset, row.name]))
  // A `replace` rule of this draft that discards what earlier presets in the previewed stack added.
  const replacing = new Set(state.preview.warnings
    .filter(warning => warning.code === 'earlier-templates-replaced' && warning.template === draft.id)
    .map(warning => warning.rule))

  return (
    <div className={css.editor}>
      <div className={css.fields}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('presetName')}</span>
          <Input
            value={draft.name}
            placeholder={t('presetNamePlaceholder')}
            aria-label={t('presetName')}
            onChange={(event) => { setName(event.target.value) }}
          />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('presetDescription')}</span>
          <TextArea
            value={draft.description}
            onChange={setDescription}
            ariaLabel={t('presetDescription')}
            placeholder={t('presetDescriptionPlaceholder')}
            rows={2}
            maxRows={4}
          />
        </label>
      </div>

      <div className={css.group}>
        <Checkbox
          checked={draft.exclusive}
          disabled={state.saving}
          label={t('editor.exclusive')}
          onChange={setExclusive}
        />
        <span className={css.muted}>{t('editor.exclusiveHint')}</span>
      </div>

      <MatchEditor
        match={draft.match}
        onChange={setMatch}
        catalog={modelsDev}
        ensure={ensureModelsDev}
        refresh={refreshModelsDev}
        disabled={state.saving}
        locale={locale}
        t={t}
      />

      <div className={css.group} role="group" aria-label={t('autoSelect.heading')}>
        <span className={css.fieldLabel}>{t('autoSelect.heading')}</span>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('autoSelect.models')}</span>
          <TextArea
            value={draft.autoModels}
            onChange={setAutoModels}
            ariaLabel={t('autoSelect.models')}
            placeholder={t('autoSelect.modelsPlaceholder')}
            rows={2}
            maxRows={6}
          />
          <span className={css.muted}>{t('autoSelect.modelsHint')}</span>
        </label>
        <AutoModelCatalog
          autoModels={draft.autoModels}
          onChange={setAutoModels}
          catalog={catalog}
          ensure={ensureModelCatalog}
          refresh={refreshModelCatalog}
          disabled={state.saving}
          t={t}
        />
        <div className={css.field} role="group" aria-label={t('autoSelect.scope')}>
          <span className={css.fieldLabel}>{t('autoSelect.scope')}</span>
          <span className={css.scopes}>
            {PROMPT_PRESET_SCOPES.map(scope => (
              <Checkbox
                key={scope}
                checked={draft.autoScopes.includes(scope)}
                disabled={state.saving}
                label={t(`autoSelect.${scope}`)}
                onChange={(checked) => { setAutoScope(scope, checked) }}
              />
            ))}
          </span>
          {autoBlocked !== undefined && (
            <span className={css.error} role="alert">{t(autoBlocked.key)}</span>
          )}
        </div>
      </div>

      <div className={css.group}>
        <span className={css.fieldLabel}>{t('rulesHeading')}</span>
        {draft.rules.length === 0 && <p className={css.muted}>{t('rulesEmpty')}</p>}
        {draft.rules.length === 0
          ? null
          : (
            <ul className={css.rules}>
              {draft.rules.map((entry, index) => (
                <RuleCard
                  key={entry.key}
                  entry={entry}
                  position={index + 1}
                  total={draft.rules.length}
                  shadowed={isShadowed(draft.rules, index, state.preview.ruleSectionNames?.[index])}
                  stackBlocker={blocked?.index === index ? blocked.blocker : undefined}
                  stackWarning={replacing.has(index) ? t('rule.replacedEarlier') : undefined}
                  disabled={state.saving}
                  sectionNames={state.preview.ruleSectionNames?.[index] ?? sectionNames}
                  protectedSections={state.protectedSections}
                  onChange={(rule) => { patchRule(entry.key, rule) }}
                  onToggle={(enabled) => { setRuleEnabled(entry.key, enabled) }}
                  onMove={(direction) => { moveRule(entry.key, direction) }}
                  onDelete={() => { removeRule(entry.key) }}
                  t={t}
                />
              ))}
            </ul>
          )}
        <AddRule kinds={RULE_KINDS} disabled={state.saving} onAdd={addRule} t={t} />
      </div>

      <PromptPresetPreview
        preview={state.preview}
        hasSession={hasSession()}
        onRefresh={refreshPreview}
        scope={state.previewScope}
        onScope={setPreviewScope}
        draftId={draft.id}
        names={names}
        t={t}
      />

      <div className={css.editorFoot}>
        {(blocked !== undefined || autoBlocked !== undefined) && <p className={css.error} role="alert">{t('saveBlocked')}</p>}
        {state.saveError !== null && (
          <p className={css.error} role="alert">{t('error', { message: state.saveError })}</p>
        )}
        <span className={css.editorActions}>
          <Button variant="outline" disabled={state.saving} onClick={closeEditor}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={!draft.dirty || state.saving || blocked !== undefined || autoBlocked !== undefined}
            onClick={() => { void save() }}
          >
            {state.saving ? t('saving') : t('save')}
          </Button>
        </span>
      </div>
    </div>
  )
}

/** The add-rule menu, anchored on the Models page's compact add control. */
function AddRule({ kinds, disabled, onAdd, t }: {
  kinds: readonly PromptRuleKind[]
  disabled: boolean
  onAdd: (kind: PromptRuleKind) => void
  t: PromptPresetSectionProps['t']
}) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      align="start"
      portal
      anchor={(
        <button
          type="button"
          className={css.addRule}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => { setOpen(value => !value) }}
        >
          <IconPlusOutlineRegular size={14} />
          {t('addRule')}
        </button>
      )}
      items={kinds.map(kind => ({
        id: kind,
        label: (
          <span className={css.menuItem}>
            <span className={css.menuItemName}>{t(`rule.${kind}.name`)}</span>
            <span className={css.menuItemDesc}>{t(`rule.${kind}.hint`)}</span>
          </span>
        ),
      }))}
      onSelect={(id) => {
        onAdd(id as PromptRuleKind)
        setOpen(false)
      }}
      onClose={() => { setOpen(false) }}
    />
  )
}

/** The create dialog. */
function CreateDialog({ state, cancelCreate, patchCreate, confirmCreate, createBlocker, t }: PartProps) {
  const create = state.create
  if (create === null) return null
  const blocker = createBlocker()
  // An empty id is not wrong yet, only unfinished: the field turns red once
  // there is something in it to be wrong about.
  const complaint = create.id === '' ? undefined : blocker
  return (
    <Modal
      open
      onClose={cancelCreate}
      title={t('createTitle')}
      description={t('createIntro')}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={cancelCreate}>{t('cancel')}</Button>
          <Button
            variant="primary"
            disabled={create.saving || blocker !== undefined}
            onClick={() => { void confirmCreate() }}
          >
            {create.saving ? t('creating') : t('create')}
          </Button>
        </>
      )}
    >
      <form
        className={css.fields}
        onSubmit={(event) => {
          event.preventDefault()
          if (blocker === undefined) void confirmCreate()
        }}
      >
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('presetId')}</span>
          <Input
            value={create.id}
            placeholder={t('presetIdPlaceholder')}
            aria-label={t('presetId')}
            aria-invalid={complaint !== undefined}
            className={clsx(complaint !== undefined && css.invalid)}
            data-modal-autofocus
            spellCheck={false}
            onChange={(event) => { patchCreate({ id: event.target.value }) }}
          />
          {complaint !== undefined && (
            <span className={css.error} role="alert">{t(complaint.key as 'idInvalid', complaint.params)}</span>
          )}
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('displayName')}</span>
          <Input
            value={create.name}
            placeholder={t('displayNamePlaceholder')}
            aria-label={t('displayName')}
            onChange={(event) => { patchCreate({ name: event.target.value }) }}
          />
        </label>
        {create.error !== null && (
          <p className={css.error} role="alert">{t('error', { message: create.error })}</p>
        )}
        {/* Enter in either field submits; the footer button stays the visible action. */}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

/** The unsaved-changes question. */
function SwitchDialog({ state, confirmSwitch, cancelSwitch, t }: PartProps) {
  if (state.pendingSwitch === null) return null
  return (
    <Modal
      open
      onClose={cancelSwitch}
      title={t('unsavedTitle')}
      description={t('unsavedDescription')}
      closeLabel={t('unsavedKeep')}
      footer={(
        <>
          <Button variant="outline" onClick={cancelSwitch}>{t('unsavedKeep')}</Button>
          <Button variant="outline" className={css.dangerConfirm} onClick={confirmSwitch}>{t('unsavedDiscard')}</Button>
        </>
      )}
    />
  )
}

/** The delete confirmation, worded and colored like the Models page's. */
function DeleteDialog({ state, confirmDelete, remove, t }: PartProps) {
  if (state.pendingDelete === null) return null
  return (
    <Modal
      open
      onClose={() => { confirmDelete(null) }}
      title={t('deleteTitle')}
      description={t('deleteDescription')}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={() => { confirmDelete(null) }}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={css.dangerConfirm}
            disabled={state.deleting}
            onClick={() => { void remove() }}
          >
            {state.deleting ? t('deleting') : t('deleteConfirm')}
          </Button>
        </>
      )}
    />
  )
}
