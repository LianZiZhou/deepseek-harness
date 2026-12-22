/**
 * The dialog that chooses the models a preset applies to: a vendor > family >
 * version > model tree from the models.dev catalog with search and
 * multi-select, and a form for selectors the tree cannot express, such as a
 * version range.
 *
 * The draft's selector list is the only value; the tree derives its ticks
 * from it, so a selector typed by hand and a tree pick read the same.
 */

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import {
  Button, Checkbox, GlyphButton, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular, Input, Modal, SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  ModelCatalogEntry, ModelCatalogFamilyNode, ModelCatalogVendorNode,
} from '@deepseek-ai/dsh-api-remotes/client'
import type { PromptPresetScope, PromptTemplateSelector } from '@deepseek-ai/dsh-prompt-presets/types'
import {
  catalogSearchIndex, chipParts, familyModelCount, familyName, familyPathOf, familySelector, filterHierarchy,
  modelSelector, nodePick, selectorBlocker, selectorFromFields, sharedScopes, toggleSelector, vendorModels,
  vendorSelector, versionSelector, withScopes, type NodeFacts, type SelectorFields,
} from './match-model.ts'
import type { ModelsDevState } from './models-dev-store.ts'
import css from './ModelPicker.module.css'

type T = TranslateNS<'settings.promptPreset'>

/**
 * The text one selector's chip shows.
 * @param selector - the selector.
 * @param t - localized copy.
 * @returns the chip label, its parts joined by spaces, with a scope note when it applies to one agent kind.
 */
export function selectorLabel(selector: PromptTemplateSelector, t: T): string {
  const text = chipParts(selector).map((part) => {
    switch (part.kind) {
      case 'vendor':
      case 'family':
      case 'model':
        return part.value
      case 'version':
        return part.range ? t('match.versionRange', { range: part.value }) : t('match.version', { version: part.value })
      /* v8 ignore next -- the part union is closed. */
      default: return ''
    }
  }).join(' ')
  const scopes = selector.scopes ?? []
  if (scopes.length !== 1) return text
  return t(scopes[0] === 'main' ? 'match.mainOnly' : 'match.subagentOnly', { selector: text })
}

/**
 * Render the draft's selectors as chips that each remove their selector.
 * @param props.match - the selectors.
 * @param props.onChange - receives the remaining selectors.
 * @param props.disabled - whether removal is refused.
 * @param props.t - localized copy.
 * @returns the chip list.
 */
export function SelectorList({ match, onChange, disabled, t }: {
  readonly match: readonly PromptTemplateSelector[]
  readonly onChange: (match: readonly PromptTemplateSelector[]) => void
  readonly disabled: boolean
  readonly t: T
}): ReactNode {
  return (
    <ul className={css.chips} aria-label={t('match.selected')}>
      {match.map((selector, index) => {
        const label = selectorLabel(selector, t)
        return (
          <li key={`${String(index)}:${label}`} className={css.chip}>
            <span>{label}</span>
            <button
              type="button"
              className={css.chipRemove}
              aria-label={t('match.remove', { selector: label })}
              disabled={disabled}
              onClick={() => { onChange(match.filter((_, position) => position !== index)) }}
            >
              <IconCloseOutlineRegular size={12} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** Props of {@link ModelPicker}. */
export interface ModelPickerProps {
  readonly match: readonly PromptTemplateSelector[]
  readonly onChange: (match: readonly PromptTemplateSelector[]) => void
  readonly catalog: ModelsDevState
  /** Read the catalog once, when it has not been read yet. */
  readonly ensure: () => void
  /** Download models.dev now. */
  readonly refresh: () => void
  /** The locale code dates are written in. */
  readonly locale: string | undefined
  readonly onClose: () => void
  readonly t: T
}

/**
 * Render the dialog; every choice changes the draft at once.
 * @param props - the draft's selectors, the catalog snapshot, and their actions.
 * @returns the dialog.
 */
export function ModelPicker(props: ModelPickerProps): ReactNode {
  const { match, onChange, onClose, t } = props
  const [source, setSource] = useState<'catalog' | 'manual'>('catalog')
  const id = useId()
  const scopes = sharedScopes(match)
  const add = useCallback((selector: PromptTemplateSelector) => {
    onChange([...match, withScopes(selector, scopes)])
  }, [match, onChange, scopes])
  return (
    <Modal open title={t('models.add')} closeLabel={t('models.done')} onClose={onClose}
      className={css.dialog as string}
      footer={<Button variant="primary" onClick={onClose}>{t('models.done')}</Button>}
    >
      <div className={css.dialogBody}>
        <SegmentedControl
          id={id} label={t('models.source')} value={source} onChange={setSource}
          options={[{ value: 'catalog', label: t('models.catalog') }, { value: 'manual', label: t('models.manual') }]}
        />
        {match.length === 0 ? null : <SelectorList match={match} onChange={onChange} disabled={false} t={t} />}
        <div role="tabpanel" id={`${id}-${source}-panel`} aria-labelledby={`${id}-${source}`} className={css.panel}>
          {source === 'catalog' ? <CatalogTree {...props} scopes={scopes} /> : <CustomSelector t={t} onAdd={add} />}
        </div>
      </div>
    </Modal>
  )
}

/** One labeled text field of the custom-selector form. */
function SelectorField({ name, value, onField, t }: {
  name: keyof SelectorFields
  value: string
  onField: (name: keyof SelectorFields, value: string) => void
  t: T
}) {
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => { onField(name, event.target.value) }, [name, onField])
  return (
    <label className={css.field}>
      <span className={css.fieldLabel}>{t(`match.field.${name}`)}</span>
      <Input
        value={value}
        placeholder={t(`match.field.${name}Placeholder`)}
        aria-label={t(`match.field.${name}`)}
        spellCheck={false}
        onChange={change}
      />
    </label>
  )
}

/** The form for a selector the tree cannot express. */
function CustomSelector({ onAdd, t }: { onAdd: (selector: PromptTemplateSelector) => void; t: T }) {
  const empty: SelectorFields = { vendor: '', family: '', version: '', model: '' }
  const [fields, setFields] = useState<SelectorFields>(empty)
  const selector = selectorFromFields(fields)
  const blocker = selectorBlocker(selector)
  const touched = [fields.vendor, fields.family, fields.version, fields.model].some(value => value.trim() !== '')
  const setField = useCallback((name: keyof SelectorFields, value: string) => {
    setFields(current => ({ ...current, [name]: value }))
  }, [])
  const field = (name: keyof SelectorFields) => (
    <SelectorField name={name} value={fields[name]} onField={setField} t={t} />
  )
  return (
    <form
      className={css.custom}
      onSubmit={(event) => {
        event.preventDefault()
        if (blocker !== undefined) return
        onAdd(selector)
        setFields(empty)
      }}
    >
      <span className={css.customFields}>
        {field('vendor')}
        {field('family')}
        {field('version')}
        {field('model')}
      </span>
      <span className={css.hint}>{t('match.customHint')}</span>
      {touched && blocker !== undefined ? <span className={css.error} role="alert">{t(blocker.key)}</span> : null}
      <span className={css.actions}>
        <Button size="sm" variant="outline" type="submit" disabled={blocker !== undefined}>{t('match.add')}</Button>
      </span>
    </form>
  )
}

/** Props every tree row shares. */
interface TreeProps {
  readonly match: readonly PromptTemplateSelector[]
  readonly onChange: (match: readonly PromptTemplateSelector[]) => void
  readonly scopes: readonly PromptPresetScope[]
  /** Whether a search is narrowing the tree, which unfolds every branch. */
  readonly searching: boolean
  readonly t: T
}

/** The catalog tree with its status, refresh, and search. */
function CatalogTree(props: ModelPickerProps & { scopes: readonly PromptPresetScope[] }) {
  const { catalog, ensure, refresh, t, locale } = props
  const [query, setQuery] = useState('')
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  useEffect(() => { ensure() }, [ensure])
  const hierarchy = catalog.hierarchy
  const index = useMemo(() => hierarchy === null ? undefined : catalogSearchIndex(hierarchy), [hierarchy])
  const vendors = hierarchy === null || index === undefined ? [] : filterHierarchy(hierarchy, index, query)
  const date = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const status = catalog.catalog
  const tree: TreeProps = {
    match: props.match, onChange: props.onChange, scopes: props.scopes, searching: query.trim() !== '', t,
  }
  return (
    <div className={css.tree}>
      <div className={css.treeHead}>
        <Input
          icon={<IconSearchOutlineRegular size={14} />}
          value={query}
          placeholder={t('match.search')}
          aria-label={t('match.search')}
          className={css.search as string}
          spellCheck={false}
          disabled={catalog.status === 'unavailable'}
          data-modal-autofocus=""
          onChange={search}
        />
        <GlyphButton label={t('match.refresh')} disabled={catalog.refreshing || catalog.status === 'unavailable'} onClick={refresh}>
          <IconRefreshOutlineRegular size={16} />
        </GlyphButton>
      </div>
      {catalog.failure === null ? null : <p className={css.error} role="alert">{t('match.catalogFailed', { message: catalog.failure })}</p>}
      {catalog.status === 'unavailable' ? <p className={css.hint}>{t('match.catalogUnavailable')}</p> : null}
      {catalog.status === 'loading' ? <p className={css.hint} role="status">{t('match.catalogLoading')}</p> : null}
      {hierarchy !== null && vendors.length === 0 ? <p className={css.hint}>{t('match.noResults')}</p> : null}
      {vendors.length === 0
        ? null
        : (
          <ul className={css.level} aria-label={t('match.tree')}>
            {vendors.map(vendor => <VendorRow key={vendor.vendor} vendor={vendor} {...tree} />)}
          </ul>
        )}
      <span className={css.status} role="status">
        {status !== null && t(status.source === 'bundled' ? 'match.statusBundled' : 'match.statusDownloaded', {
          count: String(status.modelCount), checked: date(status.checkedAt),
        })}
        {catalog.refreshed === 'not-modified' ? ` · ${t('match.refreshNotModified')}` : null}
        {catalog.refreshed === 'updated' ? ` · ${t('match.refreshUpdated')}` : null}
      </span>
    </div>
  )
}

/** One tickable node: an optional fold toggle, its checkbox, and its model count. */
function NodeRow({ label, own, facts, count, open, onFold, tree }: {
  label: string
  own: PromptTemplateSelector
  facts: NodeFacts
  count?: number
  /** Fold state; absent for a leaf. */
  open?: boolean
  onFold?: () => void
  tree: TreeProps
}) {
  const { match, onChange, scopes, t } = tree
  const pick = nodePick(own, facts, match)
  const tick = useCallback(() => { onChange(toggleSelector(match, own, scopes)) }, [match, onChange, own, scopes])
  const Chevron = open === true ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const foldLabel = t(open === true ? 'match.collapse' : 'match.expand', { name: label })
  return (
    <span className={css.node}>
      {onFold === undefined
        ? <span className={css.foldSpace} aria-hidden="true" />
        : <button type="button" className={css.fold} aria-expanded={open} aria-label={foldLabel} onClick={onFold}><Chevron size={14} /></button>}
      <Checkbox
        checked={pick !== 'free'}
        disabled={pick === 'covered'}
        title={pick === 'covered' ? t('match.covered') : undefined}
        label={label}
        className={css.nodeCheck}
        onChange={tick}
      />
      {count === undefined ? null : <span className={css.count}>{count}</span>}
    </span>
  )
}

/** A fold state that a search overrides by unfolding every branch. */
function useFold(searching: boolean): [boolean, () => void] {
  const [open, setOpen] = useState(false)
  return [open || searching, () => { setOpen(!(open || searching)) }]
}

function VendorRow({ vendor, ...tree }: TreeProps & { vendor: ModelCatalogVendorNode }) {
  const [open, fold] = useFold(tree.searching)
  const facts: NodeFacts = { vendor: vendor.vendor }
  return (
    <li>
      <NodeRow label={vendor.vendor} own={vendorSelector(vendor.vendor)} facts={facts}
        count={vendorModels(vendor).length} open={open} onFold={fold} tree={tree} />
      {open
        ? (
          <ul className={css.level}>
            {vendor.families.map(family => <FamilyRow key={family.family} vendor={vendor.vendor} family={family} {...tree} />)}
            {vendor.models.map(entry => <ModelRow key={entry.id} facts={{ vendor: vendor.vendor, entry }} entry={entry} tree={tree} />)}
          </ul>
        )
        : null}
    </li>
  )
}

function FamilyRow({ vendor, family, ...tree }: TreeProps & { vendor: string; family: ModelCatalogFamilyNode }) {
  const [open, fold] = useFold(tree.searching)
  const familyPath = familyPathOf(family.family)
  return (
    <li>
      <NodeRow label={familyName(family.family)} own={familySelector(family.family)} facts={{ vendor, familyPath }}
        count={familyModelCount(family)} open={open} onFold={fold} tree={tree} />
      {open
        ? (
          <ul className={css.level}>
            {family.families.map(child => <FamilyRow key={child.family} vendor={vendor} family={child} {...tree} />)}
            {family.versions.map(version => version.version === undefined
              ? version.models.map(entry => (
                <ModelRow key={entry.id} facts={{ vendor, familyPath, entry }} entry={entry} tree={tree} />
              ))
              : <VersionRow key={version.version} vendor={vendor} family={family.family} familyPath={familyPath}
                version={version.version} models={version.models} {...tree} />)}
          </ul>
        )
        : null}
    </li>
  )
}

function VersionRow({ vendor, family, familyPath, version, models, ...tree }: TreeProps & {
  vendor: string
  family: string
  familyPath: readonly string[]
  version: string
  models: readonly ModelCatalogEntry[]
}) {
  const [open, fold] = useFold(tree.searching)
  return (
    <li>
      <NodeRow label={tree.t('match.version', { version })} own={versionSelector(family, version)}
        facts={{ vendor, familyPath, version }} count={models.length} open={open} onFold={fold} tree={tree} />
      {open
        ? (
          <ul className={css.level}>
            {models.map(entry => <ModelRow key={entry.id} facts={{ vendor, familyPath, version, entry }} entry={entry} tree={tree} />)}
          </ul>
        )
        : null}
    </li>
  )
}

function ModelRow({ entry, facts, tree }: { entry: ModelCatalogEntry; facts: NodeFacts; tree: TreeProps }) {
  return (
    <li>
      <span className={css.modelLine}>
        <NodeRow label={entry.name} own={modelSelector(entry)} facts={facts} tree={tree} />
        <code className={css.modelId}>{entry.id}</code>
      </span>
    </li>
  )
}
