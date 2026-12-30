/**
 * The Host model catalog as checkboxes beside the automatic-selection pattern
 * text: a provider row toggles `<provider>/*`, a model row toggles
 * `<provider>/<model>`. The text stays the single draft value, so wildcards
 * typed by hand and catalog choices share one list.
 */

import { useCallback, type ReactNode } from 'react'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { Checkbox, GlyphButton, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { modelRouteMatches } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type { PromptPresetKey } from './locales.ts'
import { catalogPattern, draftPatterns, listsPattern, togglePattern } from './preset-model.ts'
import css from './AutoModelCatalog.module.css'

/** Props of {@link AutoModelCatalog}. */
export interface AutoModelCatalogProps {
  /** The draft's pattern text, one pattern per line. */
  autoModels: string
  /** Replace the draft's pattern text. */
  onChange: (autoModels: string) => void
  /** Status and failures of the catalog read. */
  catalog: ModelCatalogState
  /** Provider groups of the latest successful read, in display order. */
  groups: readonly ModelProviderGroup[]
  /** Read the catalog again now. */
  refresh: () => void
  disabled: boolean
  t: (key: PromptPresetKey) => string
}

/**
 * Render the provider-grouped model checkboxes and their refresh action.
 * @param props - the draft text, the catalog snapshot, and its actions.
 * @returns the catalog fieldset.
 */
export function AutoModelCatalog(props: AutoModelCatalogProps) {
  const { autoModels, onChange, catalog, groups, refresh, disabled, t } = props

  const lines = draftPatterns({ autoModels })
  const toggle = useCallback((pattern: string): void => {
    onChange(togglePattern(autoModels, pattern))
  }, [autoModels, onChange])

  return (
    <div className={css.catalog}>
      <div className={css.header}>
        <span className={css.label}>{t('autoSelect.catalog')}</span>
        <GlyphButton label={t('autoSelect.catalogRefresh')} disabled={catalog.status === 'loading'} onClick={refresh}>
          <IconRefreshOutlineRegular size={14} />
        </GlyphButton>
      </div>
      {catalog.status === 'loading' && groups.length === 0
        ? <p className={css.notice} role="status">{t('autoSelect.catalogLoading')}</p>
        : null}
      {catalog.status === 'error'
        ? <p className={css.error} role="alert">{t('autoSelect.catalogFailed')}</p>
        : null}
      {(catalog.value?.failures.length ?? 0) > 0 ? <p className={css.notice}>{t('autoSelect.catalogPartial')}</p> : null}
      {catalog.status === 'ready' && groups.length === 0
        ? <p className={css.notice}>{t('autoSelect.catalogEmpty')}</p>
        : null}
      {groups.length > 0
        ? (
          <fieldset className={css.models} aria-label={t('autoSelect.catalog')}>
            {groups.map(group => (
              <div key={group.id} className={css.modelGroup} role="group" aria-label={group.name}>
                <div className={css.providerName} aria-hidden="true">{group.name}</div>
                <PatternRow name={t('autoSelect.catalogAllModels')} pattern={catalogPattern(group.id)} disabled={disabled}
                  checked={listsPattern(autoModels, catalogPattern(group.id))} onToggle={toggle} />
                {group.models.map((model) => {
                  const pattern = catalogPattern(group.id, model.id)
                  const matched = lines.some(line => modelRouteMatches(line, { provider: group.id, model: model.id }))
                  return (
                    <PatternRow key={pattern} name={model.name} pattern={pattern} disabled={disabled}
                      checked={listsPattern(autoModels, pattern)} onToggle={toggle}
                      note={matched ? t('autoSelect.catalogMatched') : undefined} />
                  )
                })}
              </div>
            ))}
          </fieldset>
        )
        : null}
    </div>
  )
}

/** One checkbox with the pattern it writes; the note says that another pattern already matches the model. */
function PatternRow({ name, pattern, checked, disabled, note, onToggle }: {
  readonly name: string
  readonly pattern: string
  readonly checked: boolean
  readonly disabled: boolean
  readonly note?: string | undefined
  readonly onToggle: (pattern: string) => void
}): ReactNode {
  const change = useCallback((): void => { onToggle(pattern) }, [onToggle, pattern])
  return (
    <div className={css.model}>
      <Checkbox className={css.check} checked={checked} disabled={disabled} label={name} title={name} onChange={change} />
      <code className={css.route} title={pattern}>{pattern}</code>
      {checked || note === undefined ? null : <span className={css.matched}>{note}</span>}
    </div>
  )
}
