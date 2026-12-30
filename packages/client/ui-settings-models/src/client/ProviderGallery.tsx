/** The add page: every shipped provider as a card, grouped by kind and searchable, and the custom endpoint. */

import { useCallback, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import {
  Button, IconCheckOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular, Input,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelsKey } from './locales.ts'
import { PROVIDER_CATEGORIES, providerCategory, providerMatches } from './provider-groups.ts'
import type { ProviderCategory } from './provider-groups.ts'
import { providerName, ProviderMark } from './ProviderMark.tsx'
import type { ProviderRow } from './store.ts'
import css from './ProvidersPanel.module.css'

const CATEGORY_LABELS = {
  vendor: 'providerCategoryVendor', subscription: 'providerCategorySubscription', platform: 'providerCategoryPlatform',
} as const satisfies Record<ProviderCategory, ModelsKey>

/** Props of {@link ProviderGallery}. */
export interface ProviderGalleryProps {
  /** Every directory row whose settings this page can write. */
  rows: readonly ProviderRow[]
  /** Whether a provider can be declared by its endpoint. */
  custom: boolean
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Open one provider's page. */
  onOpen: (provider: string) => void
  /** Open the custom endpoint form. */
  onCustom: (name?: string) => void
}

/** The line under a provider's name: its host, or its route key when it has no fixed endpoint. */
function endpointOf(row: ProviderRow): string {
  const address = row.entry.defaultBaseURL
  return address === undefined || !URL.canParse(address) ? row.entry.provider : new URL(address).host
}

/**
 * Render the gallery.
 * @param props - the rows and the navigation callbacks.
 * @returns the add view.
 */
export function ProviderGallery({ rows, custom, t, onOpen, onCustom }: ProviderGalleryProps): ReactNode {
  const [query, setQuery] = useState('')
  const shipped = rows.filter(row => row.entry.declared !== true && row.entry.provider !== 'deepseek-account')
  const shown = shipped.filter(row => providerMatches(row, query))
    .toSorted((left, right) => providerName(left.entry).localeCompare(providerName(right.entry)))
  const search = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.target.value) }, [])
  const addNamed = useCallback((): void => { onCustom(query.trim()) }, [onCustom, query])
  return (
    <>
      <header className={css.head}>
        <h1 className={css.title}>{t('providerAddTitle')}</h1>
        <Input
          className={css.search as string}
          type="search"
          icon={<IconSearchOutlineRegular size={14} />}
          value={query}
          placeholder={t('providerSearch')}
          aria-label={t('providerSearch')}
          onChange={search}
        />
      </header>
      {custom
        ? (
          <section className={css.category} aria-label={t('customTag')}>
            <h2 className={css.categoryTitle}>{t('customTag')}</h2>
            <button type="button" className={`${css.card} ${css.customCard}`} onClick={() => { onCustom() }}>
              <span className={css.customIcon} aria-hidden="true"><IconPlusOutlineRegular size={16} /></span>
              <span className={css.identity}>
                <span className={css.name}>{t('providerCustom')}</span>
                <span className={css.cardMeta}>{t('providerCustomHint')}</span>
              </span>
            </button>
          </section>
        )
        : null}
      {PROVIDER_CATEGORIES.map((category) => {
        const members = shown.filter(row => providerCategory(row.entry.provider) === category)
        return members.length === 0
          ? null
          : (
            <section key={category} className={css.category} aria-label={t(CATEGORY_LABELS[category])}>
              <h2 className={css.categoryTitle}>{t(CATEGORY_LABELS[category])}</h2>
              <ul className={css.cards}>
                {members.map(row => (
                  <li key={row.entry.provider}>
                    <button
                      type="button"
                      className={css.card}
                      data-added={row.configured || undefined}
                      onClick={() => { onOpen(row.entry.provider) }}
                    >
                      <ProviderMark entry={row.entry} />
                      <span className={css.identity}>
                        <span className={css.name}>{providerName(row.entry)}</span>
                        <span className={css.cardMeta}>{endpointOf(row)}</span>
                      </span>
                      {row.configured
                        ? <span className={css.added} role="img" aria-label={t('providerAlreadyAdded')} title={t('providerAlreadyAdded')}><IconCheckOutlineRegular size={14} /></span>
                        : null}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
      })}
      {shown.length === 0 && (
        <div className={css.noMatch}>
          <p>{t('providerNoMatch')}</p>
          {custom && (
            <Button variant="outline" size="sm" onClick={addNamed}>
              {t('providerCustomNamed').replace('{name}', () => query.trim())}
            </Button>
          )}
        </div>
      )}
    </>
  )
}
