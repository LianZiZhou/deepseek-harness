/** The compaction settings page: when to compact, which model writes, what it is told, and what the conversation shows. */

import { useCallback, useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import { SettingsForm } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ProgressTranslate } from '../contract/progress.ts'
import { CompactAtChoice } from './CompactAtChoice.tsx'
import { DisplayGallery } from './DisplayGallery.tsx'
import { formLabels } from './locales.ts'
import { modelNames } from './model-names.ts'
import type { CompactionPageFace } from './page-controller.ts'
import { PromptEditor } from './PromptEditor.tsx'
import { SettingRow } from './SettingRow.tsx'
import { SizeList } from './SizeList.tsx'
import { SummaryModelFields } from './SummaryModelFields.tsx'
import css from './CompactionSettingsPage.module.css'

/** What the page's registration injects. */
export interface CompactionSettingsPageInjected extends Omit<CompactionPageFace, 'hooks'> {
  hooks: CompactionPageFace['hooks'] & {
    /** Whether the Providers page is registered, bound by the renderer as useProvidersPage. */
    providersPage: ObservableSnapshot<boolean>
  }
  /** Copy of the progress displays. */
  progressT: ProgressTranslate
  /** Shows the Providers page in the main area. */
  openProviders: () => void
}

/** Props the renderer binds for the page. */
export type CompactionSettingsPageProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.compaction'>
  & InjectFace<CompactionSettingsPageInjected>

/**
 * Render the page.
 * @param props - copy, the staged form, the model catalog, and their actions.
 * @returns the page.
 */
export function CompactionSettingsPage(props: CompactionSettingsPageProps): ReactNode {
  const { t, close, ensureCatalog, openProviders, editCompactAt } = props
  const { useCompactionPage, useModelCatalog, useProvidersPage, useMediaQuery } = props
  const state = useCompactionPage(snapshot => snapshot)
  const catalog = useModelCatalog(snapshot => snapshot)
  const providersPage = useProvidersPage(registered => registered)
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  const names = useMemo(() => modelNames(catalog.groups), [catalog.groups])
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
              global={state.compactAt.invalid ? '' : state.compactAt.text}
              names={names}
              disabled={disabled}
              t={t}
              onChange={props.editSize}
              unsaved={state.dirty}
              onOpenProviders={providersPage ? showProviders : undefined}
            />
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
            onChange={props.editDisplay}
          />
        </section>
      </SettingsForm>
    </div>
  )
}
