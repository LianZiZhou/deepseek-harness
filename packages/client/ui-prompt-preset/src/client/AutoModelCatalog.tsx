/**
 * The Host model catalog as checkboxes beside the automatic-selection pattern
 * text: a provider row toggles `<provider>/*`, a model row toggles
 * `<provider>/<model>`. The text stays the single draft value, so wildcards
 * typed by hand and catalog choices share one list.
 */

import { useEffect } from 'react'
import { IconRefreshOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { modelRouteMatches } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type { PromptPresetKey } from './locales.ts'
import type { ModelCatalogState } from './model-catalog-store.ts'
import { catalogPattern, listsPattern, togglePattern } from './preset-model.ts'
import css from './AutoModelCatalog.module.css'

/** Props of {@link AutoModelCatalog}. */
export interface AutoModelCatalogProps {
  /** The draft's pattern text, one pattern per line. */
  autoModels: string
  /** Replace the draft's pattern text. */
  onChange: (autoModels: string) => void
  catalog: ModelCatalogState
  /** Read the catalog once, when it has not been read yet. */
  ensure: () => void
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
  const { autoModels, onChange, catalog, ensure, refresh, disabled, t } = props
  useEffect(() => { ensure() }, [ensure])

  const lines = autoModels.split('\n').map(line => line.trim()).filter(line => line !== '')
  const row = (key: string, pattern: string, name: string, detail: string, matched: boolean) => {
    const checked = listsPattern(autoModels, pattern)
    return (
      <label key={key} className={css.model}>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={() => { onChange(togglePattern(autoModels, pattern)) }}
        />
        <span className={css.text}>
          <span className={css.modelName} title={name}>{name}</span>
          <span className={css.route} title={detail}>{detail}</span>
        </span>
        {!checked && matched ? <span className={css.matched}>{t('autoSelect.catalogMatched')}</span> : null}
      </label>
    )
  }

  return (
    <div className={css.catalog}>
      <div className={css.header}>
        <span className={css.label}>{t('autoSelect.catalog')}</span>
        <Tooltip label={t('autoSelect.catalogRefresh')} side="top" portal>
          <button
            type="button"
            className={css.refresh}
            aria-label={t('autoSelect.catalogRefresh')}
            disabled={catalog.status === 'loading'}
            onClick={refresh}
          >
            <IconRefreshOutlineRegular size={14} />
          </button>
        </Tooltip>
      </div>
      {catalog.status === 'loading' && catalog.groups.length === 0
        ? <p className={css.notice} role="status">{t('autoSelect.catalogLoading')}</p>
        : null}
      {catalog.status === 'error'
        ? <p className={css.error} role="alert">{t('autoSelect.catalogFailed')}</p>
        : null}
      {catalog.partial ? <p className={css.notice}>{t('autoSelect.catalogPartial')}</p> : null}
      {catalog.status === 'ready' && catalog.groups.length === 0
        ? <p className={css.notice}>{t('autoSelect.catalogEmpty')}</p>
        : null}
      {catalog.groups.length > 0
        ? (
          <fieldset className={css.models} aria-label={t('autoSelect.catalog')}>
            {catalog.groups.map(group => (
              <div key={group.id} className={css.modelGroup}>
                <div className={css.providerName}>{group.name}</div>
                {row(`${group.id}/*`, catalogPattern(group.id), t('autoSelect.catalogAllModels'),
                  catalogPattern(group.id), false)}
                {group.models.map((model) => {
                  const route = { provider: group.id, model: model.id }
                  const pattern = catalogPattern(group.id, model.id)
                  const matched = lines.some(line => modelRouteMatches(line, route))
                  return row(pattern, pattern, model.name, `${group.name} · ${pattern}`, matched)
                })}
              </div>
            ))}
          </fieldset>
        )
        : null}
    </div>
  )
}
