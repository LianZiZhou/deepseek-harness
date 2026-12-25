/** The idle-context settings page: a preview, the rule to edit, and its cache refresh and idle compaction. */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'
import type { ModelFacts } from '../balance/model-facts.ts'
import page from '../CompactionSettingsPage.module.css'
import type { ModelCatalogState } from '../model-catalog.ts'
import { modelNames } from '../model-names.ts'
import { SelectMenu } from '../SelectMenu.tsx'
import { SettingRow } from '../SettingRow.tsx'
import type { IdleSettingsActions, IdleSettingsState } from './controller.ts'
import { IdlePreview } from './IdlePreview.tsx'
import css from './IdleSettingsPage.module.css'
import type { ValueField } from './labels.ts'
import type { IdleTranslate } from './locales.ts'
import { scopeModel } from './preview-facts.ts'
import { effectiveRule, EVERY_MODEL, inheritedRule, ownRule, ownScopes, scopeKey, type IdleScope } from './rules.ts'
import { ScopePicker } from './ScopePicker.tsx'
import { SwitchChoice } from './SwitchChoice.tsx'
import { ValueChoice } from './ValueChoice.tsx'

/** What the page's registration injects. */
export interface IdleSettingsPageInjected extends IdleSettingsActions {
  hooks: {
    /** Stored settings, bound by the renderer as useIdleSettings. */
    idleSettings: ObservableSnapshot<IdleSettingsState>
    /** Providers and models by name, bound by the renderer as useModelCatalog. */
    modelCatalog: ObservableSnapshot<ModelCatalogState>
    /** Windows and caches of the models read so far, bound by the renderer as useModelFacts. */
    modelFacts: ObservableSnapshot<ModelFacts>
  }
  ensureCatalog: () => void
  retryCatalog: () => void
  /** Reads the models of providers that were not read before. */
  ensureModelFacts: (providers: readonly string[]) => void
}

/** Props the renderer binds for the page. */
export type IdleSettingsPageProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.idle-context'>
  & InjectFace<IdleSettingsPageInjected>

/** Numbers of Sessions that the menu offers; 0 sets no limit. */
const SESSION_COUNTS = [1, 2, 3, 5, 10, 0]

/** Rows of the two cards, in display order. */
const REFRESH_FIELDS = ['cacheLifetime', 'refreshLead', 'refreshFor', 'refreshLimit', 'refreshMinContext'] as const
const COMPACT_FIELDS = ['compactAfter', 'compactMinContext'] as const

/** What every row of the open rule shares. */
interface RuleRowsProps {
  readonly settings: IdleSettingsState
  readonly scope: IdleScope
  readonly disabled: boolean
  readonly t: IdleTranslate
  readonly setField: IdleSettingsActions['setField']
}

/** The on/off row of one feature. */
function FeatureRow({ feature, settings, scope, disabled, t, setField }: RuleRowsProps & { readonly feature: 'refresh' | 'compact' }): ReactNode {
  const change = useCallback((value: boolean | undefined): void => { setField(scope, feature, value) }, [feature, scope, setField])
  const hintId = `idle-${feature}-hint`
  return (
    <SettingRow title={t(`${feature}.label`)} hintId={hintId} hint={t(`${feature}.hint`)}>
      <SwitchChoice
        id={`idle-${feature}`}
        label={t(`${feature}.label`)}
        value={ownRule(settings, scope)[feature]}
        inherited={scope.provider === undefined ? undefined : inheritedRule(settings, scope)[feature]}
        disabled={disabled}
        describedBy={hintId}
        t={t}
        onChange={change}
      />
    </SettingRow>
  )
}

/** One duration, size, or count of the open rule. */
function ValueRow({ field, settings, scope, disabled, t, setField }: RuleRowsProps & { readonly field: ValueField }): ReactNode {
  const change = useCallback((name: ValueField, value: string | undefined): void => {
    if (name === 'refreshLimit') setField(scope, name, value === undefined ? undefined : Number(value))
    else setField(scope, name, value)
  }, [scope, setField])
  const inherited = scope.provider === undefined ? undefined : String(inheritedRule(settings, scope)[field])
  const own = (scope.provider === undefined ? effectiveRule(settings, scope) : ownRule(settings, scope))[field]
  const hintId = `idle-${field}-hint`
  return (
    <SettingRow title={t(`${field}.label`)} hintId={hintId} hint={t(`${field}.hint`)}>
      <ValueChoice
        // Text typed for one rule must not move to another.
        key={scopeKey(scope)}
        id={`idle-${field}`}
        field={field}
        label={t(`${field}.label`)}
        value={own === undefined ? undefined : String(own)}
        inherited={inherited}
        disabled={disabled}
        describedBy={hintId}
        t={t}
        onChange={change}
      />
    </SettingRow>
  )
}

/** What follows a refresh that found no cache. */
function AfterMissRow({ settings, scope, disabled, t, setField }: RuleRowsProps): ReactNode {
  const text = (value: ResolvedIdleRule['afterMiss']): string => t(`afterMiss.${value}`)
  const inherit = t('inherit', { value: text(inheritedRule(settings, scope).afterMiss) })
  const own = scope.provider === undefined ? effectiveRule(settings, scope).afterMiss : ownRule(settings, scope).afterMiss
  const select = useCallback((row: string): void => {
    setField(scope, 'afterMiss', row === 'stop' || row === 'continue' ? row : undefined)
  }, [scope, setField])
  return (
    <SettingRow title={t('afterMiss.label')} hintId="idle-afterMiss-hint" hint={t('afterMiss.hint')}>
      <SelectMenu
        id="idle-afterMiss"
        label={t('afterMiss.label')}
        value={own === undefined ? inherit : text(own)}
        items={[
          ...scope.provider === undefined ? [] : [{ id: 'inherit', label: inherit }, { type: 'separator' as const, id: 'values' }],
          { id: 'stop', label: text('stop') },
          { id: 'continue', label: text('continue') },
        ]}
        selected={own ?? 'inherit'}
        disabled={disabled}
        describedBy="idle-afterMiss-hint"
        onSelect={select}
      />
    </SettingRow>
  )
}

/** The settings that hold for every rule. */
function OtherRows({ settings, disabled, t, setMaxSessions, setShowStatus }: Omit<RuleRowsProps, 'scope' | 'setField'>
  & Pick<IdleSettingsActions, 'setMaxSessions' | 'setShowStatus'>): ReactNode {
  const { maxRefreshedSessions: count, showStatus } = settings
  const text = (value: number): string => value === 0 ? t('refreshFor.unlimited') : t('maxSessions.count', { count: value })
  const offered = SESSION_COUNTS.includes(count) ? SESSION_COUNTS : [count, ...SESSION_COUNTS]
  const select = useCallback((row: string): void => { setMaxSessions(Number(row)) }, [setMaxSessions])
  return (
    <>
      <SettingRow title={t('maxSessions.label')} hintId="idle-sessions-hint" hint={t('maxSessions.hint')}>
        <SelectMenu
          id="idle-sessions"
          label={t('maxSessions.label')}
          value={text(count)}
          items={offered.map(value => ({ id: String(value), label: text(value) }))}
          selected={String(count)}
          disabled={disabled}
          describedBy="idle-sessions-hint"
          onSelect={select}
        />
      </SettingRow>
      <SettingRow title={t('showStatus.label')} hintId="idle-status-hint" hint={t('showStatus.hint')}>
        <Switch checked={showStatus} label={t('showStatus.label')} disabled={disabled} describedBy="idle-status-hint" onChange={setShowStatus} />
      </SettingRow>
    </>
  )
}

/**
 * Render the page. Every change is stored at once.
 * @param props - copy, the stored settings, the model catalog, and the writers.
 * @returns the page.
 */
export function IdleSettingsPage(props: IdleSettingsPageProps): ReactNode {
  const { t, useIdleSettings, useModelCatalog, useModelFacts, useMediaQuery } = props
  const { ensureCatalog, ensureModelFacts, retryCatalog, setField, clearScope } = props
  const settings = useIdleSettings(snapshot => snapshot)
  const catalog = useModelCatalog(snapshot => snapshot)
  const facts = useModelFacts(snapshot => snapshot)
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [scope, setScope] = useState<IdleScope>(EVERY_MODEL)
  const { provider } = scope
  useEffect(() => { ensureCatalog() }, [ensureCatalog])
  useEffect(() => { if (provider !== undefined) ensureModelFacts([provider]) }, [ensureModelFacts, provider])
  const names = useMemo(() => modelNames(catalog.groups), [catalog.groups])
  const model = useMemo(() => scopeModel(scope, provider === undefined ? undefined : facts.get(provider)), [facts, provider, scope])
  const clear = useCallback((): void => {
    clearScope(scope)
    setScope(EVERY_MODEL)
  }, [clearScope, scope])

  const disabled = !settings.available || !settings.writable
  const rows = { settings, scope, disabled, t, setField }
  return (
    <div className={page.page}>
      <div className={page.head}>
        <h2 className={page.heading}>{t('title')}</h2>
        <p className={page.intro}>{t('intro')}</p>
      </div>
      {settings.available && !settings.writable ? <p className={page.groupIntro} role="status">{t('readOnly')}</p> : null}
      <div>
        <section className={page.group} aria-labelledby="idle-preview">
          <h3 id="idle-preview" className={page.groupHeading}>{t('preview.heading')}</h3>
          <p className={page.groupIntro}>{t('preview.hint')}</p>
          <div className={page.card}>
            <IdlePreview key={scopeKey(scope)} rule={effectiveRule(settings, scope)} model={model} still={still} t={t} />
          </div>
        </section>
        <section className={page.group} aria-labelledby="idle-scope">
          <h3 id="idle-scope" className={page.groupHeading}>{t('scope.heading')}</h3>
          <p className={page.groupIntro}>{t('scope.hint')}</p>
          <div className={css.scopes}>
            <ScopePicker
              scope={scope}
              scopes={ownScopes(settings)}
              catalog={catalog}
              names={names}
              t={t}
              onSelect={setScope}
              retryCatalog={retryCatalog}
            />
            {provider === undefined ? null : <Button size="sm" disabled={disabled} onClick={clear}>{t('scope.clear')}</Button>}
          </div>
          {settings.failed ? <p className={css.failed} role="alert">{t('saveFailed')}</p> : null}
        </section>
        <section className={page.group} aria-labelledby="idle-refresh-heading">
          <h3 id="idle-refresh-heading" className={page.groupHeading}>{t('refresh.heading')}</h3>
          <div className={page.card}>
            <FeatureRow {...rows} feature="refresh" />
            {REFRESH_FIELDS.map(field => <ValueRow key={field} {...rows} field={field} />)}
            <AfterMissRow {...rows} />
          </div>
        </section>
        <section className={page.group} aria-labelledby="idle-compact-heading">
          <h3 id="idle-compact-heading" className={page.groupHeading}>{t('compact.heading')}</h3>
          <div className={page.card}>
            <FeatureRow {...rows} feature="compact" />
            {COMPACT_FIELDS.map(field => <ValueRow key={field} {...rows} field={field} />)}
          </div>
        </section>
        <section className={page.group} aria-labelledby="idle-other">
          <h3 id="idle-other" className={page.groupHeading}>{t('other.heading')}</h3>
          <div className={page.card}>
            <OtherRows
              settings={settings}
              disabled={disabled}
              t={t}
              setMaxSessions={props.setMaxSessions}
              setShowStatus={props.setShowStatus}
            />
          </div>
        </section>
      </div>
    </div>
  )
}
