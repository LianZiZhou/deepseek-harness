/** The compaction settings page: the balance, the user's own figures, when to compact, what stays, the summary, and its display. */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { SettingsForm } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { BalanceSection } from './balance/BalanceSection.tsx'
import { CompactionTips } from './balance/CompactionTips.tsx'
import { KeepOptions } from './balance/KeepOptions.tsx'
import type { ModelFacts } from './balance/model-facts.ts'
import { ModelSizeSection } from './balance/ModelSizeSection.tsx'
import { estimatedModel, providersWithAdvice, type ModelRoute } from './balance/plan.ts'
import type { BalanceChoice } from './balance/presets.ts'
import { CompactAtChoice } from './CompactAtChoice.tsx'
import { DisplayGallery } from './DisplayGallery.tsx'
import { formLabels } from './locales.ts'
import { modelNames } from './model-names.ts'
import type { CompactionPageFace } from './page-controller.ts'
import { PromptEditor } from './PromptEditor.tsx'
import { SettingRow } from './SettingRow.tsx'
import { SizeList } from './SizeList.tsx'
import { SummaryModelFields } from './SummaryModelFields.tsx'
import type { UsageState } from './usage/usage-reader.ts'
import { UsageSection } from './usage/UsageSection.tsx'
import css from './CompactionSettingsPage.module.css'

/** What the page's registration injects. */
export interface CompactionSettingsPageInjected extends Omit<CompactionPageFace, 'hooks'> {
  hooks: CompactionPageFace['hooks'] & {
    /** Whether the Providers page is registered, bound by the renderer as useProvidersPage. */
    providersPage: ObservableSnapshot<boolean>
    /** Windows and thresholds of the models read so far, bound by the renderer as useModelFacts. */
    modelFacts: ObservableSnapshot<ModelFacts>
    /** Figures of the user's own requests, bound by the renderer as useUsage. */
    usage: ObservableSnapshot<UsageState>
  }
  /** Reads the models of providers that were not read before. */
  ensureModelFacts: (providers: readonly string[]) => void
  /** Reads the figures of the user's own requests. */
  ensureUsage: () => void
  /** Computes those figures again. */
  updateUsage: () => void
  /** Names of the progress displays. */
  progressT: TranslateNS<'compaction.progress'>
  /** Shows the Providers page in the main area. */
  openProviders: () => void
}

/** Props the renderer binds for the page. */
export type CompactionSettingsPageProps =
  PropsRuntime<'settings.section'>
  & PropsRenderFactories
  & PropsLocale<'settings.compaction'>
  & InjectFace<CompactionSettingsPageInjected>

/**
 * Render the page.
 * @param props - copy, the staged form, the model catalog, and their actions.
 * @returns the page.
 */
export function CompactionSettingsPage(props: CompactionSettingsPageProps): ReactNode {
  const { t, close, ensureCatalog, ensureModelFacts, ensureUsage, openProviders, editCompactAt } = props
  const { useCompactionPage, useModelCatalog, useModelFacts, useUsage, useProvidersPage, useMediaQuery } = props
  const state = useCompactionPage(snapshot => snapshot)
  const catalog = useModelCatalog(snapshot => snapshot)
  const providersPage = useProvidersPage(registered => registered)
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const usage = useUsage(snapshot => snapshot)
  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  useEffect(() => { ensureUsage() }, [ensureUsage])
  const names = useMemo(() => modelNames(catalog.groups), [catalog.groups])
  const facts = useModelFacts(snapshot => snapshot)
  const [picked, setPicked] = useState<ModelRoute | undefined>(undefined)
  const route = picked ?? catalog.default
  const estimated = useMemo(() => estimatedModel(route, facts), [facts, route])
  useEffect(() => {
    // 单独设置过的模型也要知道窗口，菜单才能列出适合它的大小。
    const sized = state.sizes.flatMap(({ provider, model }) => model === undefined ? [] : [provider])
    ensureModelFacts([...route === undefined ? [] : [route.provider], ...sized, ...providersWithAdvice(catalog.groups)])
  }, [catalog.groups, ensureModelFacts, route, state.sizes])
  // A size that is not valid yet estimates like none.
  const compactAt = state.compactAt.invalid ? '' : state.compactAt.text
  const { keepRecent, keepUserMessages, background, trimToolResults } = state.balance
  const choice = useMemo((): BalanceChoice => ({ compactAt, keepRecent, keepUserMessages, background, trimToolResults }),
    [background, compactAt, keepRecent, keepUserMessages, trimToolResults])
  const disabled = !state.writable || state.saving
  const showProviders = useCallback((): void => {
    close()
    openProviders()
  }, [close, openProviders])
  return (
    <div className={css.page}>
      <div className={css.head}>
        <h2 className={css.heading}>{t('title')}</h2>
        <p className={css.intro}>{t('intro')}</p>
      </div>
      <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}
        saveBar={{ unsaved: t('unsaved'), discard: t('discard') }}
      >
        <section className={css.group} aria-labelledby="compaction-balance">
          <h3 id="compaction-balance" className={css.groupHeading}>{t('balance.heading')}</h3>
          <p className={css.groupIntro}>{t('balance.hint')}</p>
          <BalanceSection
            choice={choice}
            sizes={state.sizes}
            estimated={estimated}
            catalog={catalog}
            names={names}
            disabled={disabled}
            t={t}
            onChange={props.editBalance}
            onEstimate={setPicked}
          />
        </section>
        {usage.busy || usage.failed || usage.insights !== undefined
          ? (
            <section className={css.group} aria-labelledby="compaction-usage">
              <h3 id="compaction-usage" className={css.groupHeading}>{t('usage.heading')}</h3>
              {usage.insights === undefined
                ? null
                : <p className={css.groupIntro}>{t('usage.hint', { days: usage.insights.historyDays })}</p>}
              <UsageSection
                usage={usage}
                sizes={state.sizes}
                names={names}
                disabled={disabled}
                t={t}
                onChange={props.editSize}
                onUpdate={props.updateUsage}
              />
            </section>
          )
          : null}
        <section className={css.group} aria-labelledby="compaction-when">
          <h3 id="compaction-when" className={css.groupHeading}>{t('when.heading')}</h3>
          <div className={css.card}>
            <SettingRow title={t('compactAt.label')} hintId="compaction-compact-at-hint" hint={t('compactAt.hint')}>
              <CompactAtChoice
                id="compaction-compact-at"
                label={t('compactAt.label')}
                value={state.compactAt.text}
                inherit={t('compactAt.inherit')}
                disabled={disabled}
                live
                describedBy="compaction-compact-at-hint"
                t={t}
                onChange={editCompactAt}
              />
            </SettingRow>
            <SizeList
              sizes={state.sizes}
              global={compactAt}
              names={names}
              facts={facts}
              disabled={disabled}
              t={t}
              onChange={props.editSize}
              unsaved={state.dirty}
              onOpenProviders={providersPage ? showProviders : undefined}
            />
            <ModelSizeSection
              route={route} facts={facts} choice={choice} sizes={state.sizes} catalog={catalog} names={names}
              disabled={disabled} t={t} onChange={props.editSize} onSelect={setPicked}
            />
          </div>
        </section>
        <section className={css.group} aria-labelledby="compaction-keep">
          <h3 id="compaction-keep" className={css.groupHeading}>{t('keep.heading')}</h3>
          <p className={css.groupIntro}>{t('keep.hint')}</p>
          <div className={css.card}>
            <KeepOptions choice={choice} sizes={state.sizes} estimated={estimated} disabled={disabled} t={t} onChange={props.editBalance} />
          </div>
        </section>
        <section className={css.group} aria-labelledby="compaction-model">
          <h3 id="compaction-model" className={css.groupHeading}>{t('model.heading')}</h3>
          <div className={css.card}>
            <SummaryModelFields
              state={state}
              catalog={catalog}
              names={names}
              disabled={disabled}
              t={t}
              editSummaryModel={props.editSummaryModel}
              editSummaryEffort={props.editSummaryEffort}
              editSummaryFallback={props.editSummaryFallback}
              retryCatalog={props.retryCatalog}
            />
          </div>
        </section>
        <section className={css.group} aria-labelledby="compaction-prompt">
          <h3 id="compaction-prompt" className={css.groupHeading}>{t('prompt.heading')}</h3>
          <div className={css.card}>
            <PromptEditor prompt={state.prompt.text} tooLong={state.prompt.invalid} disabled={disabled} t={t} onChange={props.editPrompt} />
          </div>
        </section>
        <section className={css.group} aria-labelledby="compaction-display">
          <h3 id="compaction-display" className={css.groupHeading}>{t('display.heading')}</h3>
          <p className={css.groupIntro}>{t('display.hint')}</p>
          <DisplayGallery
            display={state.display}
            summaryModel={state.summaryModel}
            disabled={disabled}
            still={still}
            t={t}
            progressT={props.progressT}
            renderFactorySlot={props.renderFactorySlot}
            onChange={props.editDisplay}
          />
        </section>
        <section className={css.group} aria-labelledby="compaction-tips">
          <h3 id="compaction-tips" className={css.groupHeading}>{t('tips.heading')}</h3>
          <div className={css.card}><CompactionTips t={t} /></div>
        </section>
      </SettingsForm>
    </div>
  )
}
