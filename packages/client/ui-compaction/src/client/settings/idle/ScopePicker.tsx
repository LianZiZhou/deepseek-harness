/** Chooses which rule the page edits: the one of every model, or that of one provider or model. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useRetryMenu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { ModelCatalogState } from '../model-catalog.ts'
import type { ModelNames } from '../model-names.ts'
import { SelectMenu } from '../SelectMenu.tsx'
import type { IdleTranslate } from './locales.ts'
import { EVERY_MODEL, scopeKey, type IdleScope } from './rules.ts'
import css from './ScopePicker.module.css'

/** Props of {@link ScopePicker}. */
export interface ScopePickerProps {
  readonly scope: IdleScope
  /** Providers and models with a rule of their own. */
  readonly scopes: readonly IdleScope[]
  readonly catalog: ModelCatalogState
  readonly names: ModelNames
  readonly t: IdleTranslate
  readonly onSelect: (scope: IdleScope) => void
  readonly retryCatalog: () => void
}

/** Name a provider, or a model with its provider. */
function scopeName({ provider, model }: IdleScope, names: ModelNames, t: IdleTranslate): string {
  if (provider === undefined) return t('scope.every')
  return model === undefined ? names.provider(provider) : `${names.model(provider, model)} · ${names.provider(provider)}`
}

/** One rule that can be opened. */
function ScopeButton({ scope, label, active, onSelect }: {
  readonly scope: IdleScope
  readonly label: string
  readonly active: boolean
  readonly onSelect: (scope: IdleScope) => void
}): ReactNode {
  const select = useCallback((): void => { onSelect(scope) }, [onSelect, scope])
  return <button type="button" className={css.scope} aria-pressed={active} title={label} onClick={select}>{label}</button>
}

/** The menu with every provider and model of the catalog. */
function AddMenu({ scope, catalog, names, t, onSelect, retryCatalog }: Omit<ScopePickerProps, 'scopes'>): ReactNode {
  const [query, setQuery] = useState('')
  const { groups, status } = catalog
  const targets = useMemo(() => new Map(groups.flatMap(({ id: provider, models }): (readonly [string, IdleScope])[] => [
    { provider }, ...models.map(({ id: model }) => ({ provider, model })),
  ].map(target => [scopeKey(target), target]))), [groups])
  const index = useMemo(() => new TextSearchIndex([...targets.values()], ({ provider = '', model }) => ({
    fuzzy: model === undefined ? [names.provider(provider), provider] : [names.model(provider, model), model, names.provider(provider)],
  })), [names, targets])
  const items = useMemo((): MenuEntry[] => {
    const found = new Set(index.search(query))
    return groups.flatMap(({ id, name }): MenuEntry[] => {
      const rows = [...targets].filter(([, target]) => target.provider === id && found.has(target))
      return rows.length === 0 ? [] : [
        { type: 'label', id: `group:${id}`, text: name },
        ...rows.map(([key, { model }]) => ({ id: key, label: model === undefined ? t('scope.allOf', { name }) : names.model(id, model) })),
      ]
    })
  }, [groups, index, names, query, t, targets])
  const select = useCallback((key: string): void => {
    const target = targets.get(key)
    if (target !== undefined) onSelect(target)
  }, [onSelect, targets])
  const menu = useRetryMenu(items, select, {
    failed: status === 'error',
    loading: status === 'loading' && groups.length === 0,
    message: t('scope.loadFailed'),
    retryLabel: t('scope.retry'),
    loadingLabel: t('scope.loading'),
    onRetry: retryCatalog,
  })
  return (
    <SelectMenu
      id="idle-scope-add"
      label={t('scope.heading')}
      value={t('scope.add')}
      items={menu.items}
      selected={scopeKey(scope)}
      disabled={false}
      search={{ label: t('scope.search'), value: query, emptyMessage: t('scope.empty'), onChange: setQuery }}
      footer={menu.footer}
      onSelect={menu.onSelect}
      onFooter={menu.onSelect}
    />
  )
}

/**
 * Render the picker.
 * @param props - the open rule, the others, and the catalog.
 * @returns one button for each rule and the menu that opens another.
 */
export function ScopePicker(props: ScopePickerProps): ReactNode {
  const { scope, scopes, names, t, onSelect } = props
  const open = scopeKey(scope)
  // A rule that was just opened sets nothing yet, so the settings do not list it.
  const added = scope.provider === undefined || scopes.some(other => scopeKey(other) === open) ? [] : [scope]
  return (
    <div className={css.picker} role="group" aria-label={t('scope.heading')}>
      {[EVERY_MODEL, ...scopes, ...added].map((other) => {
        const key = scopeKey(other)
        return <ScopeButton key={key} scope={other} label={scopeName(other, names, t)} active={key === open} onSelect={onSelect} />
      })}
      <AddMenu {...props} />
    </div>
  )
}
