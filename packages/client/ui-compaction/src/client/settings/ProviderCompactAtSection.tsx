/** Automatic compaction on a provider's page: the provider's own size, and where each of its models compacts. */

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import type { ChangeEvent, CSSProperties, ReactNode } from 'react'
import {
  FailureNotice, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconSearchOutlineRegular, Input, useRetryNotice,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
// Type-only: the SlotMap row this section registers into.
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { CompactAtChoice } from './CompactAtChoice.tsx'
import type { CompactionSettingsTranslate } from './locales.ts'
import type { ProviderSizesFace } from './provider-sizes.ts'
import { effectiveSize, isBlank, isLargeWindow, ownSizes, sizeAt, sizeLabel, tokenLabel, type EffectiveSize } from './sizes.ts'
import css from './ProviderCompactAtSection.module.css'

/** Props the renderer binds for the section. */
export type ProviderCompactAtSectionProps =
  PropsRuntime<'settings.models.provider-section'>
  & PropsLocale<'settings.compaction'>
  & InjectFace<ProviderSizesFace>

/** Longest model list that opens by itself. */
const OPEN_MODELS = 6

/** Model count from which the list has a filter. */
const FILTER_MODELS = 10

/** Stands in for the list until the first one arrives. */
const NO_MODELS: readonly CompactionModelFacts[] = []

/** Store one size and remember whether the Host refused it. */
function useSizeWrite(storeSize: ProviderSizesFace['storeSize'], provider: string, model: string | undefined): {
  readonly failed: boolean
  readonly change: (value: string) => void
} {
  const [failed, setFailed] = useState(false)
  const change = useCallback((value: string): void => {
    setFailed(false)
    void storeSize(provider, model, value).then((stored) => { setFailed(!stored) })
  }, [model, provider, storeSize])
  return { failed, change }
}

/** What the provider's models follow while the provider has no size of its own. */
function inheritHint(global: string, models: readonly CompactionModelFacts[], t: CompactionSettingsTranslate): string {
  if (!isBlank(global)) return t('provider.hint.global', { size: sizeLabel(global) })
  const sizes = models.flatMap(model => model.defaultThresholdTokens ?? [])
  if (sizes.length === 0) return t('provider.hint.default')
  const from = tokenLabel(Math.min(...sizes))
  const to = tokenLabel(Math.max(...sizes))
  return from === to ? t('provider.hint.single', { size: from }) : t('provider.hint.range', { from, to })
}

/** What a reader must know about a model's size beyond the number. */
function sizeNote(facts: CompactionModelFacts, size: EffectiveSize, t: CompactionSettingsTranslate): string | undefined {
  switch (size.kind) {
    case 'unknown': return t('model.unknown')
    // A model with room for some size only misses one because the shipped policy does not compact at so small a size.
    case 'never': return t(facts.maxThresholdTokens === undefined ? 'model.never' : 'model.neverDefault')
    case 'at': return size.loweredFrom === undefined
      ? undefined
      : t('model.lowered', { from: tokenLabel(size.loweredFrom), to: tokenLabel(size.tokens) })
  }
}

/** The model's window as a bar with a tick where it compacts. */
function WindowBar({ size, window, t }: {
  readonly size: EffectiveSize
  readonly window: number | undefined
  readonly t: CompactionSettingsTranslate
}): ReactNode {
  if (window === undefined) return <span className={css.window} />
  const label = tokenLabel(window)
  if (size.kind !== 'at') {
    return (
      <span className={css.window}>
        <span className={css.bar} aria-hidden="true" />
        <span className={css.amount}><span className={css.none}>—</span>{` / ${label}`}</span>
      </span>
    )
  }
  const tokens = tokenLabel(size.tokens)
  return (
    <span className={css.window} role="img" aria-label={t('model.ofWindow', { tokens, window: label })}>
      <span className={css.bar} style={{ '--compact-at': `${String(Math.min(100, size.tokens / window * 100))}%` } as CSSProperties}>
        <span className={css.used} />
        <span className={css.tick} />
      </span>
      <span className={css.amount}><span className={css.at}>{tokens}</span>{` / ${label}`}</span>
    </span>
  )
}

/** One model with its window and own size. */
function ModelSizeRow({ provider, facts, listed, own, inherited, disabled, t, storeSize }: {
  readonly provider: string
  readonly facts: CompactionModelFacts
  /** Whether the provider still lists the model. */
  readonly listed: boolean
  readonly own: string
  readonly inherited: { readonly provider: string; readonly global: string }
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly storeSize: ProviderSizesFace['storeSize']
}): ReactNode {
  const { failed, change } = useSizeWrite(storeSize, provider, facts.model)
  const id = useId()
  const name = facts.name ?? facts.model
  const size = effectiveSize(facts, { model: own, ...inherited })
  const note = listed ? sizeNote(facts, size, t) : t('model.missing')
  return (
    <li className={css.model} data-model={facts.model}>
      <span className={css.modelName}>
        <span className={css.modelTitle} title={facts.model}>{name}</span>
        {note === undefined ? null : <span id={`${id}-note`} className={css.note}>{note}</span>}
        {failed ? <span className={css.failed} role="alert">{t('provider.saveFailed')}</span> : null}
      </span>
      <WindowBar size={size} window={listed ? facts.contextWindow : undefined} t={t} />
      <span className={css.modelControl}>
        <CompactAtChoice
          id={id}
          label={t('sizes.name', { name })}
          value={own}
          inherit={t('model.inheritProvider')}
          disabled={disabled}
          quiet
          large={isLargeWindow(facts)}
          describedBy={note === undefined ? undefined : `${id}-note`}
          t={t}
          onChange={change}
        />
      </span>
    </li>
  )
}

/**
 * Render the section.
 * @param props - the provider, its models, the stored sizes, and the writer.
 * @returns the section; nothing while the Host does not serve the settings.
 */
export function ProviderCompactAtSection(props: ProviderCompactAtSectionProps): ReactNode {
  const { t, provider: entry, readOnly, showProvider, retryModels, storeSize, useStoredSizes, useProviderModels } = props
  const { provider } = entry
  const stored = useStoredSizes(snapshot => snapshot)
  const shown = useProviderModels(snapshot => snapshot)
  useEffect(() => { showProvider(provider) }, [provider, showProvider])
  const loaded = shown.provider === provider
  const status = loaded ? shown.status : 'loading'
  // A list that is read again stays, with the rows built from it, so a size being typed keeps its field.
  const listed = loaded ? shown.models : undefined
  const models = listed ?? NO_MODELS
  const { failed, change } = useSizeWrite(storeSize, provider, undefined)
  const [opened, setOpened] = useState<boolean | undefined>(undefined)
  const [query, setQuery] = useState('')
  const filter = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.target.value) }, [])
  const notice = useRetryNotice(status === 'error' ? t('model.loadFailed') : undefined, status === 'loading', retryModels)
  const id = useId()

  const own = sizeAt(stored.providers, provider)
  const modelSizes = useMemo(() => ownSizes(stored.providers).flatMap(size =>
    size.provider === provider && size.model !== undefined ? [size.model] : []), [provider, stored.providers])
  // A stored size outlives its model, so it stays visible and removable. Until the list arrived nothing is known to be missing.
  const missing = useMemo(() => {
    if (listed === undefined) return []
    const offered = new Set(listed.map(model => model.model))
    return modelSizes.filter(model => !offered.has(model)).map(model => ({ model }))
  }, [listed, modelSizes])
  const index = useMemo(() => new TextSearchIndex(models, model => ({ fuzzy: [model.name, model.model] })), [models])
  if (!stored.available) return null

  const count = models.length + missing.length
  // The first list decides whether the section starts open; later lists and stored sizes leave it as it is.
  if (opened === undefined && listed !== undefined) setOpened(count <= OPEN_MODELS)
  const open = opened ?? true
  const disabled = readOnly || !stored.writable
  const inherited = { provider: own, global: stored.global }
  const searching = query.trim() !== ''
  const visible = index.search(query)
  // The filter covers listed models only.
  const unlisted = searching ? [] : missing
  const ownOf = (model: string): string => sizeAt(stored.providers, provider, model)
  const row = { provider, inherited, disabled, t, storeSize }
  return (
    <section className={css.section} aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className={css.heading}>{t('provider.heading')}</h3>
      <div className={css.card}>
        <div className={css.field}>
          <div className={css.text}>
            <div className={css.label}>{t('compactAt.label')}</div>
            <p id={`${id}-hint`} className={css.hint}>{isBlank(own) ? inheritHint(stored.global, models, t) : t('provider.hint.own')}</p>
            {failed ? <p className={css.failed} role="alert">{t('provider.saveFailed')}</p> : null}
          </div>
          <CompactAtChoice
            id={`${id}-provider`}
            label={t('compactAt.label')}
            value={own}
            inherit={t('provider.inherit')}
            disabled={disabled}
            describedBy={`${id}-hint`}
            t={t}
            onChange={change}
          />
        </div>
        <div className={css.models}>
          <div className={css.modelsHead}>
            <button
              type="button"
              className={css.toggle}
              aria-expanded={open}
              aria-controls={`${id}-models`}
              onClick={() => { setOpened(!open) }}
            >
              {t('provider.models')}
              {open ? <IconChevronDownOutlineRegular /> : <IconChevronRightOutlineRegular />}
            </button>
            {modelSizes.length === 0 ? null : <span className={css.meta}>{t('provider.modelsOwn', { count: modelSizes.length })}</span>}
          </div>
          <div id={`${id}-models`} hidden={!open}>
            {notice.message === undefined
              ? null
              : (
                <FailureNotice
                  message={notice.message}
                  retryLabel={t('model.retry')}
                  retryBusy={notice.retryBusy}
                  retryFailed={notice.retryFailed}
                  onRetry={notice.onRetry}
                />
              )}
            {status === 'loading' && listed === undefined && notice.message === undefined
              ? <p className={css.state} role="status">{t('model.loading')}</p>
              : null}
            {listed !== undefined && count === 0 ? <p className={css.state}>{t('provider.empty')}</p> : null}
            {models.length < FILTER_MODELS
              ? null
              : (
                <div className={css.filter}>
                  <Input icon={<IconSearchOutlineRegular size={14} />} value={query} placeholder={t('provider.filter')}
                    aria-label={t('provider.filter')} onChange={filter} />
                </div>
              )}
            {count === 0
              ? null
              : (
                <ul className={css.list}>
                  {visible.map(facts => <ModelSizeRow key={facts.model} {...row} facts={facts} listed own={ownOf(facts.model)} />)}
                  {unlisted.map(facts => <ModelSizeRow key={facts.model} {...row} facts={facts} listed={false} own={ownOf(facts.model)} />)}
                </ul>
              )}
            {searching && visible.length === 0 ? <p className={css.state} role="status">{t('model.searchEmpty')}</p> : null}
          </div>
        </div>
      </div>
    </section>
  )
}
