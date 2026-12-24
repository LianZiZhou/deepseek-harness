/** How well the user's own requests use the window: a score, the price of each compact-at size, and what compactions did. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { parseCompactAt } from '@deepseek-ai/dsh-compaction/compact-at'
import type {
  CompactionInsights, InsightCompactions, InsightSize, InsightSizes, ModelInsight,
} from '@deepseek-ai/dsh-compaction-insights/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { costEffect } from '../balance/effects.ts'
import { Fact, FactList } from '../balance/FactList.tsx'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelNames } from '../model-names.ts'
import { SelectMenu } from '../SelectMenu.tsx'
import { tokenLabel, type OwnSize } from '../sizes.ts'
import { CostCurve } from './CostCurve.tsx'
import { ScoreMeters } from './ScoreMeters.tsx'
import { updatedText } from './score.ts'
import type { UsageState } from './usage-reader.ts'
import css from './UsageSection.module.css'

/** Props of {@link UsageSection}. */
export interface UsageSectionProps {
  readonly usage: UsageState
  /** Staged sizes of single providers and models. */
  readonly sizes: readonly OwnSize[]
  readonly names: ModelNames
  /** Whether the settings cannot be changed now. */
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  /** Stage a size for one model. */
  readonly onChange: (provider: string, model: string, value: string) => void
  /** Compute the figures again. */
  readonly onUpdate: () => void
}

/** Key of a model in the menu: ids can hold any character. */
function modelKey({ provider, model }: ModelInsight): string {
  return JSON.stringify([provider, model])
}

/** Spell a size as the settings store it. */
function storedSize(tokens: number): string {
  return tokens % 1_000 === 0 ? `${String(tokens / 1_000)}k` : String(tokens)
}

/** The model that the figures are of, with a menu of the others. */
function ModelChoice({ models, shown, names, t, onSelect }: {
  readonly models: readonly ModelInsight[]
  readonly shown: ModelInsight
  readonly names: ModelNames
  readonly t: CompactionSettingsTranslate
  readonly onSelect: (key: string) => void
}): ReactNode {
  const several = models.some(({ provider }) => provider !== models[0]?.provider)
  const nameOf = ({ provider, model }: ModelInsight): string =>
    several ? `${names.model(provider, model)} · ${names.provider(provider)}` : names.model(provider, model)
  if (models.length === 1) return <span className={css.model}>{nameOf(shown)}</span>
  return (
    <SelectMenu
      id="compaction-usage-model"
      label={t('usage.model')}
      value={nameOf(shown)}
      items={models.map(model => ({ id: modelKey(model), label: nameOf(model) }))}
      selected={modelKey(shown)}
      disabled={false}
      quiet
      onSelect={onSelect}
    />
  )
}

/** What the sentence about a better size needs. */
type BetterSizeProps = { readonly insight: ModelInsight } & Pick<UsageSectionProps, 'sizes' | 'names' | 'disabled' | 't' | 'onChange'>

/** The cheaper size, or that the one in use is fine. */
function BetterSize({ compared, ...props }: BetterSizeProps & { readonly compared: InsightSizes }): ReactNode {
  const better = compared.compared.find(size => size.tokens === compared.betterTokens)
  const current = compared.compared.find(size => size.tokens === compared.currentTokens)
  if (better === undefined || current === undefined) return <p className={css.tip}>{props.t('usage.better.none')}</p>
  return <SizeOffer better={better} current={current} {...props} />
}

/** The cheaper size with a button that stages it. */
function SizeOffer({ insight, better, current, sizes, names, disabled, t, onChange }:
BetterSizeProps & { readonly better: InsightSize; readonly current: InsightSize }): ReactNode {
  const { provider, model } = insight
  const use = useCallback((): void => {
    onChange(provider, model, storedSize(better.tokens))
  }, [better.tokens, model, onChange, provider])
  const size = tokenLabel(better.tokens)
  const staged = parseCompactAt(sizes.find(own => own.provider === provider && own.model === model)?.value ?? '')
  return (
    <div className={css.better}>
      <span className={css.betterText}>
        {t('usage.better', { size, cost: costEffect(t, better.cost, current.cost), to: better.summaries, from: current.summaries })}
      </span>
      {staged?.kind === 'tokens' && staged.tokens === better.tokens
        ? <span className={css.staged}>{t('advice.used', { size })}</span>
        : (
          <Button
            variant="outline" size="sm" disabled={disabled} onClick={use}
            aria-label={t('advice.useFor', { size, name: names.model(provider, model) })}
          >
            {t('advice.use', { size })}
          </Button>
        )}
    </div>
  )
}

/** Say what the recorded compactions did, as far as they recorded it. */
function compactionNote(t: CompactionSettingsTranslate, { beforeTokens, afterTokens, waitMs }: InsightCompactions): string {
  const time = waitMs === undefined ? undefined : { seconds: Math.max(1, Math.round(waitMs / 1_000)) }
  if (beforeTokens === undefined || afterTokens === undefined) return time === undefined ? '' : t('usage.compactions.wait', time)
  const change = { before: tokenLabel(beforeTokens), after: tokenLabel(afterTokens) }
  return time === undefined ? t('usage.compactions.change', change) : t('usage.compactions.both', { ...change, ...time })
}

/** Everything about one model. */
function ModelFigures(props: { readonly insight: ModelInsight; readonly insights: CompactionInsights } & Omit<UsageSectionProps, 'usage' | 'onUpdate'>): ReactNode {
  const { insight, insights, t } = props
  const { score, sizes, compactions, requests, sessions } = insight
  return (
    <>
      {score === undefined
        ? (
          <p className={css.note}>
            {insight.contextWindow === undefined ? t('usage.unknown') : t('usage.few', { count: requests, needed: insights.minRequests })}
          </p>
        )
        : <ScoreMeters insight={insight} score={score} t={t} />}
      {sizes === undefined
        ? null
        : (
          <div className={css.curve}>
            <h5 className={css.curveTitle}>{t('usage.curve')}</h5>
            <p className={css.note}>{t('usage.curve.hint', { size: tokenLabel(sizes.roomyTokens) })}</p>
            <CostCurve sizes={sizes} t={t} />
            <BetterSize {...props} compared={sizes} />
          </div>
        )}
      <FactList>
        <Fact label={t('usage.requests')} value={String(requests)} note={t('usage.requests.note', { count: sessions })} />
        <Fact label={t('usage.compactions')} value={String(compactions.count)} note={compactionNote(t, compactions)} />
      </FactList>
    </>
  )
}

/**
 * Render the section's card.
 * @param props - the figures, the staged sizes, and the actions.
 * @returns the card.
 */
export function UsageSection({ usage, onUpdate, ...rest }: UsageSectionProps): ReactNode {
  const { t, names } = rest
  const { busy, failed, insights } = usage
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const models = useMemo(() => insights?.models ?? [], [insights])
  const shown = models.find(model => modelKey(model) === picked) ?? models[0]
  const updated = insights === undefined ? '' : updatedText(t, insights.computedAt, Date.now())
  return (
    <div className={css.card} role="group" aria-labelledby="compaction-usage-score" aria-busy={busy}>
      <div className={css.head}>
        <h4 id="compaction-usage-score" className={css.title}>{t('usage.score')}</h4>
        {shown === undefined ? null : <ModelChoice models={models} shown={shown} names={names} t={t} onSelect={setPicked} />}
      </div>
      {insights === undefined
        ? null
        : shown === undefined
          ? <p className={css.note}>{t('usage.empty')}</p>
          : <ModelFigures {...rest} insight={shown} insights={insights} />}
      <div className={css.foot}>
        <span className={css.status} role="status">{busy ? t('usage.updating') : failed ? t('usage.failed') : updated}</span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onUpdate}>{t('usage.update')}</Button>
      </div>
      <p className={css.note}>{t('usage.privacy')}</p>
    </div>
  )
}
