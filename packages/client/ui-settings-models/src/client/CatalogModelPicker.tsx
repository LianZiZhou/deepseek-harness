/** The dialog that adds models with the configuration models.dev lists for them. */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelCatalogEntry } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { ModelsKey } from './locales.ts'
import type { CatalogModelsOutcome, ModelsOperations } from './operations.ts'
import styles from './ModelsSection.module.css'

/** Rows rendered at once; the catalog lists many hundreds of models, and a search reaches the rest. */
const SHOWN = 100

/** Rounds a context window for the list, such as 1M for 1048576; the added row keeps the exact count. */
const ROUNDED = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** Props of {@link CatalogModelPicker}. */
export interface CatalogModelPickerProps {
  /** Ids the list already holds; they show checked and cannot be added again. */
  readonly configured: ReadonlySet<string>
  readonly operations: Pick<ModelsOperations, 'listCatalogModels'>
  readonly t: (key: ModelsKey) => string
  /** Add the chosen models in the order they were checked; it closes the dialog when done. */
  readonly onAdd: (entries: readonly ModelCatalogEntry[]) => Promise<void>
  readonly onClose: () => void
}

/** The context window and image input of one model, as far as models.dev states them. */
function facts({ parameters }: ModelCatalogEntry, t: (key: ModelsKey) => string): string {
  if (parameters === undefined) return ''
  return [ROUNDED.format(parameters.contextWindow), ...parameters.image ? [t('modelInputImage')] : []].join(' · ')
}

/** One model of the list. */
function CatalogOption({ entry, configured, picked, t, onToggle }: {
  readonly entry: ModelCatalogEntry
  readonly configured: boolean
  readonly picked: boolean
  readonly t: (key: ModelsKey) => string
  readonly onToggle: (entry: ModelCatalogEntry) => void
}): ReactNode {
  const toggle = useCallback((): void => { onToggle(entry) }, [entry, onToggle])
  return (
    <li className={styles['candidate']}>
      <label className={styles['candidateLabel']}>
        <input type="checkbox" checked={configured || picked} disabled={configured} onChange={toggle} />
        <span className={styles['catalogText']}>
          <span className={styles['catalogName']}>{entry.name}</span>
          {' '}
          <span className={styles['catalogId']}>{entry.canonicalId ?? entry.id}</span>
        </span>
        {' '}
        <span className={styles['catalogFacts']}>{facts(entry, t)}</span>
      </label>
    </li>
  )
}

/**
 * Render the dialog and read the catalog once.
 * @param props - the configured ids, the catalog read, copy, and the add and close actions.
 * @returns the dialog.
 */
export function CatalogModelPicker({ configured, operations, t, onAdd, onClose }: CatalogModelPickerProps): ReactNode {
  const [answer, setAnswer] = useState<CatalogModelsOutcome | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<readonly ModelCatalogEntry[]>([])
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    let current = true
    void operations.listCatalogModels().then((next) => { if (current) setAnswer(next) })
    return () => { current = false }
  }, [operations])
  const index = useMemo(() => new TextSearchIndex(
    answer?.kind === 'found' ? answer.models : [],
    entry => ({ fuzzy: [entry.name, entry.id, entry.canonicalId] }),
  ), [answer])
  const matches = useMemo(() => index.search(query), [index, query])
  // Two makers can publish one id, and the list holds each id once.
  const toggle = useCallback((entry: ModelCatalogEntry): void => {
    setPicked(current => current.includes(entry)
      ? current.filter(other => other !== entry)
      : [...current.filter(({ id }) => id !== entry.id), entry])
  }, [])
  const add = useCallback((): void => {
    setAdding(true)
    void onAdd(picked)
  }, [onAdd, picked])
  const body = (): ReactNode => {
    if (answer === undefined) return <p className={styles['candidateEmpty']} role="status">{t('catalogLoading')}</p>
    if (answer.kind === 'refused') return <p className={styles['error']} role="alert">{answer.message}</p>
    if (matches.length === 0) return <p className={styles['candidateEmpty']} role="status">{t('fetchNoMatches')}</p>
    return (
      <>
        <ul className={styles['candidateList']}>
          {matches.slice(0, SHOWN).map(entry => (
            <CatalogOption
              key={entry.canonicalId ?? entry.id}
              entry={entry}
              configured={configured.has(entry.id)}
              picked={picked.includes(entry)}
              t={t}
              onToggle={toggle}
            />
          ))}
        </ul>
        {matches.length > SHOWN
          ? (
            <p className={styles['catalogMore']}>
              {t('catalogMore').replace('{shown}', () => String(SHOWN)).replace('{total}', () => String(matches.length))}
            </p>
          )
          : null}
      </>
    )
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={t('catalogChoose')}
      closeLabel={t('close')}
      description={t('catalogDescription')}
      className={styles['fetchDialog'] as string}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="outline" disabled={picked.length === 0 || adding} onClick={add}>
            {picked.length === 0 ? t('catalogAdd') : `${t('catalogAdd')} (${String(picked.length)})`}
          </Button>
        </>
      )}
    >
      <div className={styles['candidateToolbar']}>
        <input
          className={`${styles['input']} ${styles['candidateSearch']}`}
          type="search"
          value={query}
          placeholder={t('fetchSearch')}
          aria-label={t('fetchSearch')}
          onChange={(event) => { setQuery(event.target.value) }}
        />
      </div>
      {body()}
    </Modal>
  )
}
