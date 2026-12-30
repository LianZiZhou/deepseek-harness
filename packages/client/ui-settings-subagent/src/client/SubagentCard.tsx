/** One settings card for Subagent delegation limits and model authorization. */

import { useId } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { SettingsForm } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formLabels } from './locales.ts'
import { SubagentLimitsFields } from './SubagentLimitsFields.tsx'
import { SubagentModelSelectionFields } from './SubagentModelSelectionFields.tsx'
import { subagentCardShell, type SubagentCardFace } from './subagent-card-controller.ts'
import type { SubagentLimitsCardState } from './subagent-limits-card-controller.ts'
import type { SubagentModelSelectionCardState } from './subagent-model-selection-card-controller.ts'
import css from './SubagentCard.module.css'

/** Framework-derived props for the shared Subagent settings card. */
export type SubagentCardProps = PropsRuntime<'plugins.item'>
  & PropsLocale<'settings.subagent'> & InjectFace<SubagentCardFace>

/** What the save bar says: why a save would not go through, else what it would change. */
function unsavedText(t: SubagentCardProps['t'], limits: SubagentLimitsCardState, models: SubagentModelSelectionCardState): string {
  if (models.available && models.dirty && models.conflicted) return t('subagentModelSelectionConflict')
  if (models.available && models.invalid) return t('subagentModelSelectionRequired')
  const added = String([...models.selectedKeys].filter(key => !models.savedKeys.has(key)).length)
  const removed = String([...models.savedKeys].filter(key => !models.selectedKeys.has(key)).length)
  if (limits.dirty || !models.enabled || (added === '0' && removed === '0')) return t('unsaved')
  if (removed === '0') return t('subagentModelListAdded', { count: added })
  if (added === '0') return t('subagentModelListRemoved', { count: removed })
  return t('subagentModelListAddedAndRemoved', { added, removed })
}

/**
 * Render the available Subagent settings with one configuration page and save bar.
 * @param props - Locale, both form snapshots, and their shared actions.
 * @returns The summary or the available settings form.
 */
export function SubagentCard(props: SubagentCardProps) {
  const { t } = props
  const limits = props.useSubagentLimitsCard(snapshot => snapshot)
  const models = props.useSubagentModelSelectionCard(snapshot => snapshot)
  const headingId = useId()
  if (props.view === 'summary') return t('subagentDescription')
  const state = subagentCardShell(limits, models)
  return (
    <SettingsForm flushStart labels={formLabels(t)}
      state={state} onSave={props.save} onDiscard={props.discard}
      saveBar={{ unsaved: unsavedText(t, limits, models), discard: t('discard') }}>
      {limits.available
        ? (
          <section className={css.section} aria-labelledby={`${headingId}-limits`}>
            <h3 className={css.heading} id={`${headingId}-limits`}>{t('subagentLimitsTitle')}</h3>
            <SubagentLimitsFields t={t} state={{ ...limits, saving: state.saving }}
              edit={props.editLimit} resetField={props.resetLimit} />
          </section>
        )
        : null}
      {models.available
        ? (
          <section className={css.section} aria-labelledby={`${headingId}-models`}>
            <h3 className={css.heading} id={`${headingId}-models`}>{t('subagentModelSelectionTitle')}</h3>
            <SubagentModelSelectionFields t={t} state={{ ...models, saving: state.saving }}
              toggleEnabled={props.toggleEnabled} selectModels={props.selectModels} retryCatalog={props.retryCatalog}
              selectDefault={props.selectDefault} />
          </section>
        )
        : null}
    </SettingsForm>
  )
}
