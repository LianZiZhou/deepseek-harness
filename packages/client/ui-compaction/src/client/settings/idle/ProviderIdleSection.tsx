/** Idle features on a provider's page: whether the provider's models use each of them. */

import { useCallback, useId } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
// Type-only: the SlotMap row this section registers into.
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import section from '../ProviderCompactAtSection.module.css'
import type { IdleSettingsActions, IdleSettingsState } from './controller.ts'
import { inheritedRule, ownRule } from './rules.ts'
import css from './ProviderIdleSection.module.css'
import { SwitchChoice } from './SwitchChoice.tsx'

/** What the section's registration injects. */
export interface ProviderIdleSectionInjected {
  hooks: {
    /** Stored settings, bound by the renderer as useIdleSettings. */
    idleSettings: ObservableSnapshot<IdleSettingsState>
  }
  setField: IdleSettingsActions['setField']
}

/** Props the renderer binds for the section. */
export type ProviderIdleSectionProps =
  PropsRuntime<'settings.models.provider-section'>
  & PropsLocale<'settings.idle-context'>
  & InjectFace<ProviderIdleSectionInjected>

/** The features that a provider turns on or off. */
const FEATURES = ['refresh', 'compact'] as const

/**
 * Render the section.
 * @param props - the provider, the stored rules, and the writer.
 * @returns the section; nothing while the Host does not serve the settings.
 */
export function ProviderIdleSection(props: ProviderIdleSectionProps): ReactNode {
  const { t, provider: { provider }, readOnly, setField, useIdleSettings } = props
  const settings = useIdleSettings(snapshot => snapshot)
  const id = useId()
  const setRefresh = useCallback((value: boolean | undefined): void => { setField({ provider }, 'refresh', value) }, [provider, setField])
  const setCompact = useCallback((value: boolean | undefined): void => { setField({ provider }, 'compact', value) }, [provider, setField])
  if (!settings.available) return null
  const own = ownRule(settings, { provider })
  const inherited = inheritedRule(settings, { provider })
  return (
    <section className={section.section} aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className={section.heading}>{t('provider.heading')}</h3>
      <div className={clsx(section.card, css.rows)}>
        {FEATURES.map(feature => (
          <div key={feature} className={section.field}>
            <div className={section.text}>
              <div className={section.label}>{t(`${feature}.label`)}</div>
              <p id={`${id}-${feature}-hint`} className={section.hint}>{t(`provider.${feature}Hint`)}</p>
            </div>
            <SwitchChoice
              id={`${id}-${feature}`}
              label={t(`${feature}.label`)}
              value={own[feature]}
              inherited={inherited[feature]}
              disabled={readOnly || !settings.writable}
              describedBy={`${id}-${feature}-hint`}
              t={t}
              onChange={feature === 'refresh' ? setRefresh : setCompact}
            />
          </div>
        ))}
      </div>
      <p className={section.hint}>{t('provider.hint')}</p>
      {settings.failed ? <p className={section.failed} role="alert">{t('saveFailed')}</p> : null}
    </section>
  )
}
