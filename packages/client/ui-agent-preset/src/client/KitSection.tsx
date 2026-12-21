/**
 * The Scenario kits settings page: one card per kit with its merged parts, an editor dialog for creating and changing
 * a kit, and YAML export and import. Edits are staged and written on save, so an abandoned draft stores nothing.
 */

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconCloseOutlineRegular,
  IconFullscreenOutlineRegular, IconHubOutlineRegular, IconLayersOutlineRegular, IconPlusOutlineRegular,
  IconSettingsOutlineRegular, IconSkillOutlineRegular, Input, Menu, Modal, SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ScenarioKitExpansion, ScenarioKitList, ScenarioKitPreview, ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import { documentOf, includedKits } from './kit-store.ts'
import type { KitDraft, KitDraftBlocker, KitListDraft, KitOption, KitResource, KitSectionState } from './kit-store.ts'
import { KitResourcePicker } from './KitResourcePicker.tsx'
import type { ScenarioKitKey } from './kit-locales.ts'
import { KIT_ICONS, KitIcon } from './KitIcon.tsx'
import { kitWarnings, missingNames } from './KitSeat.tsx'
import css from './KitSection.module.css'

/** Registration-side business face for the settings page. */
export interface KitSectionInjected {
  hooks: {
    /** Page state bound by the renderer as useKitSection. */
    kitSection: SnapshotStore<KitSectionState>
  }
  load: () => Promise<void>
  loadResources: () => Promise<void>
  beginCreate: () => void
  edit: (kit: string) => void
  patch: (patch: Partial<Omit<KitDraft, 'creating'>>) => void
  /** Close the editor without saving; named apart from the settings shell's own `close`. */
  cancelEdit: () => void
  /** The reason the open draft cannot be saved yet. */
  blocker: () => KitDraftBlocker | undefined
  preview: () => Promise<void>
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
  & PropsRenderFactories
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
  const parents = includedKits(row.document)
  const warning = kitWarnings(row, t, 'missingTitle')
  const exportKit = useCallback((): void => { void download([row.kit]) }, [download, row.kit])
  const editKit = useCallback((): void => { edit(row.kit) }, [edit, row.kit])
  return (
    <li className={css.card}>
      <div className={css.cardHead}>
        <span className={css.identity}>
          <KitIcon icon={row.document.icon} size={16} className={css.cardIcon} />
          <span className={css.name} title={row.document.name}>{row.document.name}</span>
          <Tag tone="outline">{row.source === 'deployment' ? t('shipped') : t('custom')}</Tag>
          {parents.map(parent => (
            <Tag key={parent} tone="outline">{t('extendsTag', { name: state.rows.find(other => other.kit === parent)?.document.name ?? parent })}</Tag>
          ))}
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
      {warning !== undefined && <p className={css.warn} role="status">{warning}</p>}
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

function ListField({ label, list, options, onChange, t, expanded, expand, renderFactorySlot }: PropsRenderFactories & {
  expanded: boolean
  expand: () => void
  label: string
  list: KitListDraft
  options: readonly KitResource[] | undefined
  onChange: (next: KitListDraft) => void
  t: T
}) {
  const setMode = useCallback((mode: KitListDraft['mode']): void => { onChange({ ...list, mode }) }, [list, onChange])
  const setItems = useCallback((items: readonly string[]): void => { onChange({ ...list, items }) }, [list, onChange])
  return (
    <div className={css.field}>
      <div className={css.listHeading}>
        <span className={expanded ? css.pageTitle : css.fieldLabel}>{label}</span>
        {!expanded && (
          <Button size="sm" onClick={expand} icon={<IconFullscreenOutlineRegular size={14} aria-hidden="true" />}>
            {t('editor.expand', { label })}
          </Button>
        )}
      </div>
      <SegmentedControl
        id={`kit-list-${label}`}
        className={css.listMode}
        label={label}
        value={list.mode}
        options={[
          { value: 'unset', label: t('mode.unset') },
          { value: 'add', label: t('mode.add') },
          { value: 'only', label: t('mode.only') },
        ]}
        onChange={setMode}
      />
      {expanded && list.mode === 'unset' && <p className={css.muted}>{t('editor.inheritHint')}</p>}
      {list.mode !== 'unset' && options !== undefined && (
        <KitResourcePicker label={label} options={options} selected={list.items} onChange={setItems} t={t}
          expanded={expanded} renderFactorySlot={renderFactorySlot} />
      )}
      {list.mode !== 'unset' && options === undefined && list.items.length > 0 && (
        <span className={css.muted}>{list.items.join(', ')}</span>
      )}
    </div>
  )
}

function IncludedKits({ draft, rows, patch, t }: Pick<PartProps, 'patch' | 't'> & { draft: KitDraft; rows: readonly ScenarioKitRow[] }) {
  const { includes } = draft
  const candidates = rows.filter(row => !includes.includes(row.kit) && !row.expansion.chain.includes(draft.id))
  const add = useCallback((id: string): void => {
    if (id !== '') patch({ includes: [...includes, id] })
  }, [includes, patch])
  return (
    <div className={css.field}>
      <span className={css.fieldLabel}>{t('field.includes')}</span>
      {includes.map((id, index) => (
        <IncludedKit
          key={id}
          name={rows.find(row => row.kit === id)?.document.name ?? id}
          index={index}
          includes={includes}
          patch={patch}
          t={t}
        />
      ))}
      {candidates.length > 0 && (
        <Choice
          label={t('field.addKit')}
          value=""
          options={[{ id: '', name: t('field.addKit') }, ...candidates.map(row => ({ id: row.kit, name: row.document.name }))]}
          onChange={add}
        />
      )}
      {includes.length > 1 && <span className={css.muted}>{t('field.modeHint')}</span>}
    </div>
  )
}

function IncludedKit({ name, index, includes, patch, t }: Pick<PartProps, 'patch' | 't'> & {
  name: string
  index: number
  includes: readonly string[]
}) {
  const move = useCallback((target?: number): void => {
    const next = [...includes]
    const removed = next.splice(index, 1)
    if (target !== undefined) next.splice(target, 0, ...removed)
    patch({ includes: next })
  }, [includes, index, patch])
  const up = useCallback(() => { move(index - 1) }, [index, move])
  const down = useCallback(() => { move(index + 1) }, [index, move])
  const remove = useCallback(() => { move() }, [move])
  return (
    <div className={css.cardHead}>
      <span className={css.includedName}>{name}</span>
      <span className={css.cardActions}>
        <Button size="sm" disabled={index === 0} aria-label={`${t('up')}: ${name}`} onClick={up}>{t('up')}</Button>
        <Button size="sm" disabled={index === includes.length - 1} aria-label={`${t('down')}: ${name}`} onClick={down}>{t('down')}</Button>
        <Button size="sm" aria-label={`${t('remove')}: ${name}`} onClick={remove}>{t('remove')}</Button>
      </span>
    </div>
  )
}

function Preview({ draft, value, state, t }: Pick<PartProps, 'state' | 't'> & { draft: KitDraft; value: ScenarioKitPreview }) {
  const order = [...value.expansion.chain].reverse()
  const warning = kitWarnings(value, t, 'missingTitle')
  const documents = new Map(state.rows.map(row => [row.kit, row.document]))
  documents.set(draft.id, documentOf(draft))
  const sources = new Map<string, { label: ScenarioKitKey; name: string; ids: string[] }>()
  for (const id of order) {
    const document = documents.get(id)
    if (document === undefined) continue
    const groups: [ScenarioKitKey, readonly string[] | undefined][] = [
      ['field.includes', includedKits(document)], ['part.templates', document.promptTemplates],
      ['part.skills', document.skills?.items], ['part.mcp', document.mcp?.items],
    ]
    for (const [label, items] of groups) {
      for (const name of items ?? []) {
        const key = `${label}:${name}`
        const source = sources.get(key)
        if (source === undefined) sources.set(key, { label, name, ids: [id] })
        else source.ids.push(id)
      }
    }
  }
  return (
    <div className={css.card} role="status">
      <span className={css.fieldLabel}>{t('order')}: {order.join(' → ')}</span>
      <Parts expansion={value.expansion} state={state} t={t} />
      {[...sources].map(([key, { label, name, ids }]) => ids.length > 1 && (
        <span className={css.muted} key={key}>{t('merged', { item: `${t(label)}: ${name}`, names: ids.join(', ') })}</span>
      ))}
      {warning !== undefined && <p className={css.warn}>{warning}</p>}
    </div>
  )
}

function EditDialog(props: PartProps) {
  return props.state.draft === null ? null : <EditForm {...props} draft={props.state.draft} />
}

type EditorPage = 'dialog' | 'details' | 'skills' | 'mcp' | 'preview'

function selectedCount(list: KitListDraft): number {
  return list.mode === 'unset' ? 0 : list.items.length
}

function EditForm({
  state, draft, patch, cancelEdit, blocker, preview, save, loadResources, renderFactorySlot, t,
}: PartProps & { draft: KitDraft }) {
  const [page, setPage] = useState<EditorPage>('dialog')
  const expanded = page !== 'dialog'
  const scroll = useRef<HTMLFormElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const navigate = useCallback((next: EditorPage) => {
    if (scroll.current) scroll.current.scrollTop = 0
    setPage(next)
  }, [])
  const switchView = useCallback(() => {
    navigate(expanded ? 'dialog' : 'details')
    toggle.current?.focus({ preventScroll: true })
  }, [expanded, navigate])
  const openSkills = useCallback(() => { navigate('skills') }, [navigate])
  const openServers = useCallback(() => { navigate('mcp') }, [navigate])
  const openDetails = useCallback(() => { navigate('details') }, [navigate])
  const showPreview = useCallback(() => {
    if (expanded) navigate('preview')
    void preview()
  }, [expanded, navigate, preview])
  const resources = state.resources?.status === 'ready' ? state.resources : undefined
  const retry = useCallback(() => { void loadResources() }, [loadResources])
  const submit = useCallback((): void => { void save() }, [save])
  const setId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ id: event.target.value }) }, [patch])
  const setName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ name: event.target.value }) }, [patch])
  const setDescription = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    patch({ description: event.target.value })
  }, [patch])
  const setPreset = useCallback((id: string): void => { patch({ agentPreset: id }) }, [patch])
  const setSkills = useCallback((skills: KitListDraft): void => { patch({ skills }) }, [patch])
  const setMcp = useCallback((mcp: KitListDraft): void => { patch({ mcp }) }, [patch])
  const blocked = blocker()
  const idComplaint = blocked === 'field.idInvalid' || blocked === 'field.idTaken' ? blocked : undefined
  const presets: KitOption[] = [{ id: '', name: t('field.agentPresetNone') }, ...state.agentPresets]
  const title = draft.creating ? t('createTitle') : t('editTitle', { name: draft.name })
  const previewDisabled = state.saving || blocked !== undefined || state.preview === 'loading'
  const ViewIcon = expanded ? IconChevronLeftOutlineRegular : IconFullscreenOutlineRegular
  return (
    <Modal
      open headless title={title}
      className={`${css.editDialog} ${expanded ? css.fullPage : css.kitDialog}`}
      onClose={expanded ? switchView : cancelEdit}
    >
      <header className={css.editorHeader}>
        <h2>{title}</h2>
        <Button ref={toggle} size="sm" onClick={switchView} icon={<ViewIcon size={16} aria-hidden="true" />}>
          {t(expanded ? 'editor.back' : 'editor.full')}
        </Button>
        {!expanded && (
          <Button size="sm" aria-label={t('close')} onClick={cancelEdit}>
            <IconCloseOutlineRegular size={16} aria-hidden="true" />
          </Button>
        )}
      </header>
      <div className={css.editorBody}>
        {expanded && (
          <nav className={css.editorRail} aria-label={t('nav')}>
            <Button onClick={openDetails} aria-current={page === 'details' ? 'page' : undefined}>
              <IconSettingsOutlineRegular size={16} aria-hidden="true" />{t('editor.details')}
            </Button>
            <Button onClick={openSkills} aria-current={page === 'skills' ? 'page' : undefined}>
              <IconSkillOutlineRegular size={16} aria-hidden="true" />{t('part.skills')}<span>{selectedCount(draft.skills)}</span>
            </Button>
            <Button onClick={openServers} aria-current={page === 'mcp' ? 'page' : undefined}>
              <IconHubOutlineRegular size={16} aria-hidden="true" />{t('part.mcp')}<span>{selectedCount(draft.mcp)}</span>
            </Button>
            <Button disabled={previewDisabled} onClick={showPreview} aria-current={page === 'preview' ? 'page' : undefined}>
              <IconLayersOutlineRegular size={16} aria-hidden="true" />{t('preview')}
            </Button>
          </nav>
        )}
        <form
          ref={scroll} className={css.kitContent} aria-label={expanded ? title : undefined}
          onSubmit={(event) => {
            event.preventDefault()
            if (blocked === undefined) void save()
          }}
        >
          <div className={css.editorPage}>
            <div hidden={expanded && page !== 'details'}>
              <div className={css.fields}>
                {expanded && <h3 className={css.pageTitle}>{t('editor.details')}</h3>}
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
                <IncludedKits draft={draft} rows={state.rows} patch={patch} t={t} />
                <div className={css.field}>
                  <span className={css.fieldLabel}>{t('field.agentPreset')}</span>
                  <Choice label={t('field.agentPreset')} value={draft.agentPreset} options={presets} onChange={setPreset} />
                </div>
                <div className={css.field}>
                  <span className={css.fieldLabel}>{t('field.templates')}</span>
                  {state.promptTemplates.length === 0
                    ? <span className={css.muted}>{t('field.templatesEmpty')}</span>
                    : state.promptTemplates.map(template => (
                      <TemplateToggle key={template.id} template={template} chosen={draft.promptTemplates} patch={patch} />
                    ))}
                </div>
              </div>
            </div>
            {state.resources?.status === 'loading' && <div className={css.resourceSkeleton} aria-busy="true" />}
            {state.resources?.status === 'error' && (
              <div className={css.field}>
                <span role="alert" className={css.error}>
                  {state.resources.message === undefined
                    ? t('picker.unavailable')
                    : t('picker.error', { message: state.resources.message })}
                </span>
                <Button variant="outline" size="sm" className={css.retry} onClick={retry}>{t('retry')}</Button>
              </div>
            )}
            <div hidden={expanded && page !== 'skills'}>
              <ListField label={t('part.skills')} list={draft.skills} options={resources?.skills} onChange={setSkills}
                t={t} expanded={expanded} expand={openSkills} renderFactorySlot={renderFactorySlot} />
            </div>
            <div hidden={expanded && page !== 'mcp'}>
              <ListField label={t('part.mcp')} list={draft.mcp} options={resources?.mcp} onChange={setMcp}
                t={t} expanded={expanded} expand={openServers} renderFactorySlot={renderFactorySlot} />
            </div>
            {!expanded && <Button variant="outline" disabled={previewDisabled} onClick={showPreview}>{t('preview')}</Button>}
            {page === 'preview' && <h3 className={css.pageTitle}>{t('preview')}</h3>}
            {(!expanded || page === 'preview') && state.preview !== null && state.preview !== 'loading' && (
              <Preview draft={draft} value={state.preview} state={state} t={t} />
            )}
            {page === 'preview' && state.preview === 'loading' && <div className={css.resourceSkeleton} aria-busy="true" />}
            <button type="submit" hidden />
          </div>
        </form>
      </div>
      <footer className={css.editorFooter}>
        {state.draftError !== null && <p className={css.error} role="alert">{t('draftFailed', { message: state.draftError })}</p>}
        <Button variant="outline" onClick={cancelEdit}>{t('cancel')}</Button>
        <Button variant="primary" disabled={state.saving || blocked !== undefined} onClick={submit}>{t('save')}</Button>
      </footer>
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
  const children = state.rows.filter(row => includedKits(row.document).includes(kit)).map(row => row.kit)
  return (
    <Modal
      open
      className={css.kitDialog as string}
      contentClassName={css.kitContent as string}
      onClose={dismiss}
      title={t('deleteTitle', { name })}
      description={children.length === 0 ? t('deleteDescription') : t('inUse', { names: children.join(', ') })}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={dismiss}>{t('cancel')}</Button>
          <Button variant="outline" className={css.dangerConfirm} disabled={state.saving || children.length > 0} onClick={confirm}>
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
      className={css.kitDialog as string}
      contentClassName={css.kitContent as string}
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
