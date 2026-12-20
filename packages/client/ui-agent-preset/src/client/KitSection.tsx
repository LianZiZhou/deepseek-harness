/**
 * The Scenario kits settings page: one card per kit with its merged parts, an editor dialog for creating and changing
 * a kit, and YAML export and import. Edits are staged and written on save, so an abandoned draft stores nothing.
 */

import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconPlusOutlineRegular, Input, Menu, Modal, SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ScenarioKitExpansion, ScenarioKitList, ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import type { KitDraft, KitDraftBlocker, KitListDraft, KitOption, KitSectionState } from './kit-store.ts'
import type { ScenarioKitKey } from './kit-locales.ts'
import { KIT_ICONS, KitIcon } from './KitIcon.tsx'
import { missingNames } from './KitSeat.tsx'
import css from './KitSection.module.css'

/** Registration-side business face for the settings page. */
export interface KitSectionInjected {
  hooks: {
    /** Page state bound by the renderer as useKitSection. */
    kitSection: SnapshotStore<KitSectionState>
  }
  load: () => Promise<void>
  beginCreate: () => void
  edit: (kit: string) => void
  patch: (patch: Partial<Omit<KitDraft, 'creating'>>) => void
  /** Close the editor without saving; named apart from the settings shell's own `close`. */
  cancelEdit: () => void
  /** The reason the open draft cannot be saved yet. */
  blocker: () => KitDraftBlocker | undefined
  save: () => Promise<void>
  confirmDelete: (kit: string | null) => void
  remove: () => Promise<void>
  /** Download kits as one YAML file; empty downloads every kit. */
  download: (kits: readonly string[]) => Promise<void>
  beginImport: () => void
  patchImport: (patch: { yaml?: string; replace?: boolean }) => void
  runImport: () => Promise<void>
  closeImport: () => void
}

/** Full component props. */
export type KitSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.scenarioKit'>
  & InjectFace<KitSectionInjected>

type T = (key: ScenarioKitKey, params?: Record<string, string>) => string

/**
 * Render the Scenario kits settings page.
 * @param props - composed slot props.
 * @returns the page, or null when this deployment composes no kit store.
 */
export function KitSection(props: KitSectionProps) {
  const { useKitSection, load, beginCreate, beginImport, download, t } = props
  const state = useKitSection(value => value)
  const retry = useCallback((): void => { void load() }, [load])
  const exportAll = useCallback((): void => { void download([]) }, [download])

  useEffect(() => { void load() }, [load])

  if (state.status === 'unavailable') return null

  const header = (
    <>
      <h2 className={css.title}>{t('nav')}</h2>
      <p className={css.intro}>{t('intro')}</p>
    </>
  )
  if (state.status === 'error' && state.rows.length === 0) {
    return (
      <section className={css.section}>
        {header}
        <p className={css.error} role="alert">{t('error', { message: state.error ?? '' })}</p>
        <Button variant="outline" className={css.retry} onClick={retry}>{t('retry')}</Button>
      </section>
    )
  }
  if (state.status !== 'ready' && state.rows.length === 0) return <section className={css.section}>{header}</section>

  return (
    <section className={css.section}>
      {header}
      <div className={css.toolbar}>
        {state.writable
          ? <Button size="sm" variant="outline" onClick={beginImport}>{t('importKits')}</Button>
          : null}
        {state.rows.length === 0
          ? null
          : <Button size="sm" variant="outline" onClick={exportAll}>{t('exportAll')}</Button>}
      </div>
      {state.writable ? null : <p className={css.notice}>{t('readOnly')}</p>}
      {state.error !== null && <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      {state.rows.length === 0
        ? <p className={css.muted}>{t('empty')}</p>
        : (
          <ul className={css.rows}>
            {state.rows.map(row => <KitCard key={row.kit} {...props} state={state} row={row} />)}
          </ul>
        )}
      {state.writable
        ? (
          <button type="button" className={css.addButton} disabled={state.saving} onClick={beginCreate}>
            <IconPlusOutlineRegular size={14} />
            {t('newKit')}
          </button>
        )
        : null}
      <EditDialog {...props} state={state} />
      <DeleteDialog {...props} state={state} />
      <ImportDialog {...props} state={state} />
    </section>
  )
}

type PartProps = KitSectionProps & { state: KitSectionState }

function nameOf(options: readonly KitOption[], id: string): string {
  return options.find(option => option.id === id)?.name ?? id
}

function listSummary(list: ScenarioKitList | undefined, t: T): string {
  if (list === undefined) return t('part.none')
  return `${t(`mode.${list.mode}`)}: ${list.items.length === 0 ? t('part.none') : list.items.join(', ')}`
}

/** The merged parts of one kit, one line each. */
function Parts({ expansion, state, t }: { expansion: ScenarioKitExpansion; state: KitSectionState; t: T }) {
  const templates = expansion.promptTemplates.map(id => nameOf(state.promptTemplates, id))
  const rows: readonly [ScenarioKitKey, string][] = [
    ['part.agentPreset', expansion.agentPreset === undefined ? t('part.none') : nameOf(state.agentPresets, expansion.agentPreset)],
    ['part.templates', templates.length === 0 ? t('part.none') : templates.join(', ')],
    ['part.skills', listSummary(expansion.skills, t)],
    ['part.mcp', listSummary(expansion.mcp, t)],
  ]
  return (
    <dl className={css.parts}>
      {rows.map(([key, value]) => (
        <div key={key} className={css.part}>
          <dt>{t(key)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function KitCard(props: PartProps & { row: ScenarioKitRow }) {
  const { state, row, edit, confirmDelete, download, t } = props
  const parent = row.document.extends
  const exportKit = useCallback((): void => { void download([row.kit]) }, [download, row.kit])
  const editKit = useCallback((): void => { edit(row.kit) }, [edit, row.kit])
  return (
    <li className={css.card}>
      <div className={css.cardHead}>
        <span className={css.identity}>
          <KitIcon icon={row.document.icon} size={16} className={css.cardIcon} />
          <span className={css.name} title={row.document.name}>{row.document.name}</span>
          <Tag tone="outline">{row.source === 'deployment' ? t('shipped') : t('custom')}</Tag>
          {parent === undefined
            ? null
            : <Tag tone="outline">{t('extendsTag', { name: state.rows.find(other => other.kit === parent)?.document.name ?? parent })}</Tag>}
        </span>
        <span className={css.cardActions}>
          <Button size="sm" variant="outline" onClick={exportKit}>{t('exportKit')}</Button>
          {state.writable
            ? (
              <Button size="sm" variant="outline" aria-label={`${t('edit')}: ${row.document.name}`} onClick={editKit}>
                {t('edit')}
              </Button>
            )
            : null}
          {state.writable && row.source === 'user'
            ? (
              <button type="button" className={css.dangerButton} disabled={state.saving} onClick={() => { confirmDelete(row.kit) }}>
                {t('deleteKit')}
              </button>
            )
            : null}
        </span>
      </div>
      <p className={css.cardMeta}>{row.document.description ?? t('noDescription')}</p>
      {row.missing.length > 0 && (
        <p className={css.warn} role="status">{t('missingTitle', { names: missingNames(row.missing, t) })}</p>
      )}
      <Parts expansion={row.expansion} state={state} t={t} />
    </li>
  )
}

/** A one-of-several choice drawn as a Menu with a button anchor. */
function Choice({ label, value, options, onChange }: {
  label: string
  value: string
  options: readonly KitOption[]
  onChange: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const choose = useCallback((id: string): void => {
    setOpen(false)
    onChange(id)
  }, [onChange])
  return (
    <Menu
      open={open}
      align="start"
      portal
      anchor={(
        <button
          type="button"
          className={css.choice}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label}
          onClick={() => { setOpen(current => !current) }}
        >
          <span className={css.choiceLabel}>{nameOf(options, value)}</span>
          <IconChevronDownOutlineRegular size={14} />
        </button>
      )}
      selectedId={value}
      items={options.map(option => ({ id: option.id, label: option.name }))}
      onSelect={choose}
      onClose={close}
    />
  )
}

function ListField({ label, list, onChange, t }: { label: string; list: KitListDraft; onChange: (next: KitListDraft) => void; t: T }) {
  const setMode = useCallback((mode: KitListDraft['mode']): void => { onChange({ ...list, mode }) }, [list, onChange])
  return (
    <div className={css.field}>
      <span className={css.fieldLabel}>{label}</span>
      <SegmentedControl
        id={`kit-list-${label}`}
        label={label}
        value={list.mode}
        options={[
          { value: 'unset', label: t('mode.unset') },
          { value: 'add', label: t('mode.add') },
          { value: 'only', label: t('mode.only') },
        ]}
        onChange={setMode}
      />
      {list.mode === 'unset'
        ? null
        : (
          <textarea
            className={css.textarea}
            rows={3}
            spellCheck={false}
            aria-label={`${label}: ${t('field.items')}`}
            placeholder={t('field.items')}
            value={list.text}
            onChange={(event) => { onChange({ ...list, text: event.target.value }) }}
          />
        )}
    </div>
  )
}

function EditDialog(props: PartProps) {
  return props.state.draft === null ? null : <EditForm {...props} draft={props.state.draft} />
}

function EditForm({ state, draft, patch, cancelEdit, blocker, save, t }: PartProps & { draft: KitDraft }) {
  const submit = useCallback((): void => { void save() }, [save])
  const setId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ id: event.target.value }) }, [patch])
  const setName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ name: event.target.value }) }, [patch])
  const setDescription = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    patch({ description: event.target.value })
  }, [patch])
  const setParent = useCallback((id: string): void => { patch({ extends: id }) }, [patch])
  const setPreset = useCallback((id: string): void => { patch({ agentPreset: id }) }, [patch])
  const setSkills = useCallback((skills: KitListDraft): void => { patch({ skills }) }, [patch])
  const setMcp = useCallback((mcp: KitListDraft): void => { patch({ mcp }) }, [patch])
  const blocked = blocker()
  const idComplaint = blocked === 'field.idInvalid' || blocked === 'field.idTaken' ? blocked : undefined
  const parents: KitOption[] = [
    { id: '', name: t('field.extendsNone') },
    ...state.rows.filter(row => row.kit !== draft.id).map(row => ({ id: row.kit, name: row.document.name })),
  ]
  const presets: KitOption[] = [{ id: '', name: t('field.agentPresetNone') }, ...state.agentPresets]
  return (
    <Modal
      open
      onClose={cancelEdit}
      title={draft.creating ? t('createTitle') : t('editTitle', { name: draft.name })}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={cancelEdit}>{t('cancel')}</Button>
          <Button variant="primary" disabled={state.saving || blocked !== undefined} onClick={submit}>{t('save')}</Button>
        </>
      )}
    >
      <form
        className={css.fields}
        onSubmit={(event) => {
          event.preventDefault()
          if (blocked === undefined) void save()
        }}
      >
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('field.id')}</span>
          <Input
            value={draft.id}
            disabled={!draft.creating}
            placeholder={t('field.idHint')}
            aria-label={t('field.id')}
            aria-invalid={draft.id !== '' && idComplaint !== undefined}
            spellCheck={false}
            data-modal-autofocus
            onChange={setId}
          />
          {draft.id !== '' && idComplaint !== undefined && <span className={css.error} role="alert">{t(idComplaint)}</span>}
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('field.name')}</span>
          <Input value={draft.name} aria-label={t('field.name')} onChange={setName} />
        </label>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('field.description')}</span>
          <Input value={draft.description} aria-label={t('field.description')} onChange={setDescription} />
        </label>
        <div className={css.field}>
          <span className={css.fieldLabel}>{t('field.icon')}</span>
          <div className={css.icons} role="radiogroup" aria-label={t('field.icon')}>
            {KIT_ICONS.map(icon => (
              <button
                key={icon}
                type="button"
                role="radio"
                aria-checked={(draft.icon === '' ? 'layers' : draft.icon) === icon}
                aria-label={t(`icon.${icon}`)}
                title={t(`icon.${icon}`)}
                className={(draft.icon === '' ? 'layers' : draft.icon) === icon ? `${css.iconButton} ${css.iconSelected}` : css.iconButton}
                onClick={() => { patch({ icon }) }}
              >
                <KitIcon icon={icon} size={16} />
              </button>
            ))}
          </div>
        </div>
        <div className={css.row}>
          <div className={css.field}>
            <span className={css.fieldLabel}>{t('field.extends')}</span>
            <Choice label={t('field.extends')} value={draft.extends} options={parents} onChange={setParent} />
          </div>
          <div className={css.field}>
            <span className={css.fieldLabel}>{t('field.agentPreset')}</span>
            <Choice label={t('field.agentPreset')} value={draft.agentPreset} options={presets} onChange={setPreset} />
          </div>
        </div>
        <div className={css.field}>
          <span className={css.fieldLabel}>{t('field.templates')}</span>
          {state.promptTemplates.length === 0
            ? <span className={css.muted}>{t('field.templatesEmpty')}</span>
            : state.promptTemplates.map(template => (
              <TemplateToggle key={template.id} template={template} chosen={draft.promptTemplates} patch={patch} />
            ))}
        </div>
        <ListField label={t('part.skills')} list={draft.skills} onChange={setSkills} t={t} />
        <ListField label={t('part.mcp')} list={draft.mcp} onChange={setMcp} t={t} />
        {state.draftError !== null && <p className={css.error} role="alert">{t('error', { message: state.draftError })}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

/** One prompt template's checkbox; a checked template is numbered by the position it applies in. */
function TemplateToggle({ template, chosen, patch }: {
  template: KitOption
  chosen: readonly string[]
  patch: KitSectionInjected['patch']
}) {
  const position = chosen.indexOf(template.id)
  const toggle = useCallback((on: boolean): void => {
    const rest = chosen.filter(id => id !== template.id)
    patch({ promptTemplates: on ? [...rest, template.id] : rest })
  }, [chosen, patch, template.id])
  return (
    <Checkbox
      checked={position >= 0}
      label={position >= 0 ? `${String(position + 1)}. ${template.name}` : template.name}
      onChange={toggle}
    />
  )
}

function DeleteDialog({ state, confirmDelete, remove, t }: PartProps) {
  const dismiss = useCallback((): void => { confirmDelete(null) }, [confirmDelete])
  const confirm = useCallback((): void => { void remove() }, [remove])
  const kit = state.pendingDelete
  if (kit === null) return null
  const name = state.rows.find(row => row.kit === kit)?.document.name ?? kit
  return (
    <Modal
      open
      onClose={dismiss}
      title={t('deleteTitle', { name })}
      description={t('deleteDescription')}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={dismiss}>{t('cancel')}</Button>
          <Button variant="outline" className={css.dangerConfirm} disabled={state.saving} onClick={confirm}>
            {t('deleteKit')}
          </Button>
        </>
      )}
    />
  )
}

function ImportDialog({ state, patchImport, runImport, closeImport, t }: PartProps) {
  const run = useCallback((): void => { void runImport() }, [runImport])
  const setReplace = useCallback((replace: boolean): void => { patchImport({ replace }) }, [patchImport])
  const importer = state.importer
  if (importer === null) return null
  const report = importer.report
  return (
    <Modal
      open
      onClose={closeImport}
      title={t('importTitle')}
      description={t('importHint')}
      closeLabel={t('close')}
      footer={(
        <>
          <Button variant="outline" onClick={closeImport}>{t('close')}</Button>
          <Button variant="primary" disabled={importer.busy || importer.yaml.trim() === ''} onClick={run}>
            {t('importConfirm')}
          </Button>
        </>
      )}
    >
      <div className={css.fields}>
        <textarea
          className={`${css.textarea} ${css.mono}`}
          rows={10}
          spellCheck={false}
          aria-label={t('importTitle')}
          value={importer.yaml}
          data-modal-autofocus
          onChange={(event) => { patchImport({ yaml: event.target.value }) }}
        />
        <Checkbox checked={importer.replace} label={t('importReplace')} onChange={setReplace} />
        {importer.error !== null && <p className={css.error} role="alert">{t('error', { message: importer.error })}</p>}
        {report === null
          ? null
          : (
            <div className={css.report} role="status">
              <p>{t('importDone', { count: String(report.imported.length) })}</p>
              {report.skipped.map(entry => (
                <p key={`skip-${entry.kit}`} className={css.muted}>{t('importSkipped', { kit: entry.kit, reason: entry.reason })}</p>
              ))}
              {report.missing.map(entry => (
                <p key={`missing-${entry.kit}`} className={css.warn}>
                  {t('importMissing', { kit: entry.kit, names: missingNames(entry.referents, t) })}
                </p>
              ))}
            </div>
          )}
      </div>
    </Modal>
  )
}
