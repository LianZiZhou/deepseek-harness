/** The context-mode bundle's page: usage, projects, data sync, and behavior settings behind one staged save. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useCallback, useId, useMemo } from 'react'
import {
  fileSizeText, SettingsForm, SettingsSwitchField, SettingsValueField, type SettingsFieldState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS, formLabels, type ContextModeKey } from './locales.ts'
import type { ContextModeFormInjected } from './settings-form.ts'
import { ContextModeStatus, type ContextModeStatusInjected } from './ContextModeStatus.tsx'
import { SyncSection } from './SyncSection.tsx'
import type { ContextModeSyncInjected } from './sync.ts'
import css from './ContextMode.module.css'

/** Props of the bundle configuration entry. */
export type ContextModeSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS>
  & InjectFace<ContextModeFormInjected> & InjectFace<ContextModeStatusInjected> & InjectFace<ContextModeSyncInjected>

type SwitchName = 'enabledByDefault' | 'gate' | 'executionTools' | 'instructions'

/** One staged switch with its hint. */
function ToggleField({ field, hint, state, disabled, t, edit, resetField }: {
  readonly field: SwitchName
  readonly hint: ContextModeKey
  readonly state: SettingsFieldState
  readonly disabled: boolean
  readonly t: ContextModeSettingsProps['t']
  readonly edit: ContextModeFormInjected['edit']
  readonly resetField: ContextModeFormInjected['resetField']
}) {
  const id = useId()
  const onEdit = useCallback((text: string): void => { edit(field, text) }, [edit, field])
  const onReset = useCallback((): void => { resetField(field) }, [resetField, field])
  return <SettingsSwitchField id={id} label={t(field)} hint={t(hint)} text={state.text} overridden={state.overridden}
    overriddenLabel={t('overridden')} resetLabel={t('reset')} disabled={disabled} onEdit={onEdit} onReset={onReset} />
}

/**
 * Render the one-line summary, or the page with its staged edits.
 * @param props - the page's view, the form's drafts and actions, and the translator.
 * @returns the summary text or the page.
 */
export function ContextModeSettings(props: ContextModeSettingsProps) {
  const { t, edit, resetField } = props
  const state = props.useContextModeForm(value => value)
  const view = props.useContextModeStatus(value => value)
  const directory = props.useContextModeProject(value => value)
  const shared = props.useContextModeSync(value => value)
  const focus = props.useContextModeSyncFocus(value => value)
  const bytesId = useId()
  const disabled = !state.writable || state.saving
  const onBytes = useCallback((text: string): void => { edit('replaceTriggerBytes', text) }, [edit])
  const onResetBytes = useCallback((): void => { resetField('replaceTriggerBytes') }, [resetField])
  const saveBar = useMemo(() => ({ unsaved: t('unsaved'), discard: t('discard') }), [t])
  if (props.view === 'summary') return t('summary')
  const toggle = { disabled, t, edit, resetField }
  const bytes = state.replaceTriggerBytes
  const hint = bytes.text === '' || bytes.invalid ? undefined : t('replaceTriggerBytesHint', { size: fileSizeText(Number(bytes.text)) })
  return (
    <SettingsForm labels={formLabels(t)} state={state} saveBar={saveBar} onSave={props.save} onDiscard={props.discard}>
      <div className={css.page}>
        <ContextModeStatus view={view} t={t} refresh={props.refresh} report={props.report} purge={props.purge}
          directory={directory} selectProject={props.selectProject}
          overrides={state.projectOverrides} enabledByDefault={state.enabledByDefault.text === 'true'} disabled={disabled} edit={edit}>
          <ToggleField field="enabledByDefault" hint="defaultHint" state={state.enabledByDefault} {...toggle} />
        </ContextModeStatus>
        <SyncSection view={shared} focus={focus} settled={view.phase !== 'loading'} form={state} disabled={disabled} edit={edit}
          resetField={resetField} t={t} refreshSync={props.refreshSync} syncNow={props.syncNow} readConflicts={props.readConflicts}
          resolveConflicts={props.resolveConflicts} deleteShared={props.deleteShared} syncFocused={props.syncFocused} />
        <section className={css.section} aria-label={t('behavior')}>
          <h4 className={css.title}>{t('behavior')}</h4>
          <div className={css.card}>
            <ToggleField field="gate" hint="gateHint" state={state.gate} {...toggle} />
            <ToggleField field="executionTools" hint="executionToolsHint" state={state.executionTools} {...toggle} />
            <ToggleField field="instructions" hint="instructionsHint" state={state.instructions} {...toggle} />
            <SettingsValueField id={bytesId} label={t('replaceTriggerBytes')} {...hint === undefined ? {} : { hint }} numeric unit={t('bytes')}
              text={bytes.text} overridden={bytes.overridden} invalid={bytes.invalid}
              overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('invalidBytes')} disabled={disabled}
              onEdit={onBytes} onReset={onResetBytes} />
          </div>
        </section>
      </div>
    </SettingsForm>
  )
}
