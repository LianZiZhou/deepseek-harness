/**
 * The template's `match` selectors: chips for what it applies to, one set of
 * agent-scope checkboxes, a vendor > family > version > model tree from the
 * models.dev catalog with search and multi-select, and a form for selectors
 * the tree cannot express, such as a version range.
 *
 * The draft's selector list is the only value; the tree derives its ticks
 * from it, so a selector typed by hand and a tree pick read the same.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconRefreshOutlineRegular, Input, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  ModelCatalogEntry, ModelCatalogFamilyNode, ModelCatalogVendorNode,
} from '@deepseek-ai/dsh-api-remotes/client'
import { PROMPT_PRESET_SCOPES } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type { PromptPresetScope, PromptTemplateSelector } from '@deepseek-ai/dsh-prompt-presets/types'
import {
  catalogSearchIndex, chipParts, familyModelCount, familyName, familyPathOf, familySelector, filterHierarchy,
  modelSelector, nodePick, selectorBlocker, selectorFromFields, sharedScopes, toggleSelector, vendorModels,
  vendorSelector, versionSelector, withScopes, type NodeFacts, type SelectorFields,
} from './match-model.ts'
import type { ModelsDevState } from './models-dev-store.ts'
import css from './MatchEditor.module.css'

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

/** Read-only chips for a template card. */
export function MatchChips({ selectors, limit, t }: {
  selectors: readonly PromptTemplateSelector[]
  /** Most chips shown before a `+N` chip. */
  limit: number
  t: T
}) {
  if (selectors.length === 0) return null
  const shown = selectors.slice(0, limit)
  return (
    <span className={css.chips}>
      {shown.map((selector, index) => (
        <span key={`${String(index)}:${selectorLabel(selector, t)}`} className={css.chip}>{selectorLabel(selector, t)}</span>
      ))}
      {selectors.length > limit
        ? <span className={css.chip}>{t('match.more', { count: String(selectors.length - limit) })}</span>
        : null}
    </span>
  )
}

/** Props of {@link MatchEditor}. */
export interface MatchEditorProps {
  match: readonly PromptTemplateSelector[]
  onChange: (match: readonly PromptTemplateSelector[]) => void
  catalog: ModelsDevState
  /** Read the catalog once, when it has not been read yet. */
  ensure: () => void
  /** Download models.dev now. */
  refresh: () => void
  disabled: boolean
  /** The locale code dates are written in. */
  locale: string | undefined
  t: T
}

/**
 * Render the selector chips, scopes, catalog tree, and custom-selector form.
 * @param props - the draft's selectors, the catalog snapshot, and their actions.
 * @returns the match editor.
 */
export function MatchEditor(props: MatchEditorProps) {
  const { match, onChange, disabled, t } = props
  const [picker, setPicker] = useState<'none' | 'tree' | 'custom'>('none')
  const scopes = sharedScopes(match)
  const setScope = useCallback((scope: PromptPresetScope, checked: boolean) => {
    const next = checked ? [...new Set([...scopes, scope])] : scopes.filter(entry => entry !== scope)
    onChange(match.map(selector => withScopes(selector, next)))
  }, [match, onChange, scopes])
  const toggleTree = useCallback(() => { setPicker(value => value === 'tree' ? 'none' : 'tree') }, [])
  const toggleCustom = useCallback(() => { setPicker(value => value === 'custom' ? 'none' : 'custom') }, [])
  const add = useCallback((selector: PromptTemplateSelector) => {
    onChange([...match, withScopes(selector, scopes)])
  }, [match, onChange, scopes])
  return (
    <div className={css.root} role="group" aria-label={t('match.heading')}>
      <span className={css.label}>{t('match.heading')}</span>
      <span className={css.hint}>{t('match.hint')}</span>
      {match.length === 0
        ? <p className={css.hint}>{t('match.empty')}</p>
        : (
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
        )}
      <span className={css.scopes} role="group" aria-label={t('autoSelect.scope')}>
        {PROMPT_PRESET_SCOPES.map(scope => (
          <ScopeCheckbox
            key={scope}
            scope={scope}
            checked={scopes.includes(scope)}
            // The last checked scope stays: no scope at all would read as every agent.
            disabled={disabled || match.length === 0 || (scopes.length === 1 && scopes[0] === scope)}
            label={t(`autoSelect.${scope}`)}
            onScope={setScope}
          />
        ))}
      </span>
      <span className={css.actions}>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={picker === 'tree'}
          disabled={disabled}
          onClick={toggleTree}
        >
          {t('match.browse')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={picker === 'custom'}
          disabled={disabled}
          onClick={toggleCustom}
        >
          {t('match.custom')}
        </Button>
      </span>
      {picker === 'tree' ? <CatalogTree {...props} scopes={scopes} /> : null}
      {picker === 'custom'
        ? <CustomSelector disabled={disabled} t={t} onAdd={add} />
        : null}
    </div>
  )
}

/** One scope checkbox, reporting its scope with the new checked state. */
function ScopeCheckbox({ scope, checked, disabled, label, onScope }: {
  scope: PromptPresetScope
  checked: boolean
  disabled: boolean
  label: string
  onScope: (scope: PromptPresetScope, checked: boolean) => void
}) {
  const change = useCallback((value: boolean) => { onScope(scope, value) }, [onScope, scope])
  return <Checkbox checked={checked} disabled={disabled} label={label} onChange={change} />
}

/** One labeled text field of the custom-selector form. */
function SelectorField({ name, value, disabled, onField, t }: {
  name: keyof SelectorFields
  value: string
  disabled: boolean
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
        disabled={disabled}
        onChange={change}
      />
    </label>
  )
}

/** The form for a selector the tree cannot express. */
function CustomSelector({ disabled, onAdd, t }: { disabled: boolean; onAdd: (selector: PromptTemplateSelector) => void; t: T }) {
  const empty: SelectorFields = { vendor: '', family: '', version: '', model: '' }
  const [fields, setFields] = useState<SelectorFields>(empty)
  const selector = selectorFromFields(fields)
  const blocker = selectorBlocker(selector)
  const touched = [fields.vendor, fields.family, fields.version, fields.model].some(value => value.trim() !== '')
  const setField = useCallback((name: keyof SelectorFields, value: string) => {
    setFields(current => ({ ...current, [name]: value }))
  }, [])
  const field = (name: keyof SelectorFields) => (
    <SelectorField name={name} value={fields[name]} disabled={disabled} onField={setField} t={t} />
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
        <Button size="sm" variant="primary" type="submit" disabled={disabled || blocker !== undefined}>{t('match.add')}</Button>
      </span>
    </form>
  )
}

/** Props every tree row shares. */
interface TreeProps {
  readonly match: readonly PromptTemplateSelector[]
  readonly onChange: (match: readonly PromptTemplateSelector[]) => void
  readonly scopes: readonly PromptPresetScope[]
  readonly disabled: boolean
  /** Whether a search is narrowing the tree, which unfolds every branch. */
  readonly searching: boolean
  readonly t: T
}

/** The catalog tree with its status, refresh, and search. */
function CatalogTree(props: MatchEditorProps & { scopes: readonly PromptPresetScope[] }) {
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
    match: props.match, onChange: props.onChange, scopes: props.scopes, disabled: props.disabled,
    searching: query.trim() !== '', t,
  }
  return (
    <div className={css.tree}>
      <div className={css.treeHead}>
        <span className={css.status} role="status">
          {status === null
            ? null
            : t(status.source === 'bundled' ? 'match.statusBundled' : 'match.statusDownloaded', {
              count: String(status.modelCount), checked: date(status.checkedAt),
            })}
          {catalog.refreshed === 'not-modified' ? ` · ${t('match.refreshNotModified')}` : null}
          {catalog.refreshed === 'updated' ? ` · ${t('match.refreshUpdated')}` : null}
        </span>
        <Tooltip label={t('match.refresh')} side="top" portal>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('match.refresh')}
            disabled={catalog.refreshing || catalog.status === 'unavailable'}
            onClick={refresh}
          >
            <IconRefreshOutlineRegular size={14} />
          </button>
        </Tooltip>
      </div>
      {catalog.failure === null ? null : <p className={css.error} role="alert">{t('match.catalogFailed', { message: catalog.failure })}</p>}
      {catalog.status === 'unavailable' ? <p className={css.hint}>{t('match.catalogUnavailable')}</p> : null}
      {catalog.status === 'loading' ? <p className={css.hint} role="status">{t('match.catalogLoading')}</p> : null}
      {hierarchy === null
        ? null
        : (
          <>
            <Input
              value={query}
              placeholder={t('match.search')}
              aria-label={t('match.search')}
              spellCheck={false}
              onChange={search}
            />
            {vendors.length === 0
              ? <p className={css.hint}>{t('match.noResults')}</p>
              : (
                <ul className={css.level} aria-label={t('match.tree')}>
                  {vendors.map(vendor => <VendorRow key={vendor.vendor} vendor={vendor} {...tree} />)}
                </ul>
              )}
          </>
        )}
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
  const { match, onChange, scopes, disabled, t } = tree
  const pick = nodePick(own, facts, match)
  const tick = useCallback(() => { onChange(toggleSelector(match, own, scopes)) }, [match, onChange, own, scopes])
  return (
    <span className={css.node}>
      {onFold === undefined
        ? <span className={css.foldSpace} aria-hidden="true" />
        : (
          <button
            type="button"
            className={css.fold}
            aria-expanded={open}
            aria-label={t(open === true ? 'match.collapse' : 'match.expand', { name: label })}
            onClick={onFold}
          >
            {open === true ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          </button>
        )}
      <Checkbox
        checked={pick !== 'free'}
        disabled={disabled || pick === 'covered'}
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
