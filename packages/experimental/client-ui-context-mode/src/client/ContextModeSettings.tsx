/** The context-mode bundle's configuration form on the Plugins page. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useCallback, useId } from 'react'
import { SettingsForm, SettingsSwitchField, SettingsValueField, type SettingsFieldState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS, formLabels, type ContextModeKey } from './locales.ts'
import type { ContextModeFormInjected } from './settings-form.ts'
import { ContextModeStatus, type ContextModeStatusInjected } from './ContextModeStatus.tsx'

/** Props of the bundle configuration entry. */
export type ContextModeSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS>
  & InjectFace<ContextModeFormInjected> & InjectFace<ContextModeStatusInjected>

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
 * Render the one-line summary, or the staged switches and threshold with their save control.
 * @param props - the page's view, the form's drafts and actions, and the translator.
 * @returns the summary text or the form.
 */
export function ContextModeSettings(props: ContextModeSettingsProps) {
  const { t, edit, resetField } = props
  const state = props.useContextModeForm(value => value)
  const view = props.useContextModeStatus(value => value)
  const directory = props.useContextModeProject(value => value)
  const bytesId = useId()
  const disabled = !state.writable || state.saving
  const onBytes = useCallback((text: string): void => { edit('replaceTriggerBytes', text) }, [edit])
  const onResetBytes = useCallback((): void => { resetField('replaceTriggerBytes') }, [resetField])
  if (props.view === 'summary') return t('summary')
  const toggle = { disabled, t, edit, resetField }
  return <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
    <ToggleField field="enabledByDefault" hint="defaultHint" state={state.enabledByDefault} {...toggle} />
    <ToggleField field="gate" hint="gateHint" state={state.gate} {...toggle} />
    <ToggleField field="executionTools" hint="executionToolsHint" state={state.executionTools} {...toggle} />
    <ToggleField field="instructions" hint="instructionsHint" state={state.instructions} {...toggle} />
    <SettingsValueField id={bytesId} label={t('replaceTriggerBytes')} hint={t('replaceTriggerBytesHint')} numeric
      text={state.replaceTriggerBytes.text} overridden={state.replaceTriggerBytes.overridden} invalid={state.replaceTriggerBytes.invalid}
      overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('invalidBytes')} disabled={disabled}
      onEdit={onBytes} onReset={onResetBytes} />
    <ContextModeStatus view={view} t={t} refresh={props.refresh} report={props.report} purge={props.purge}
      directory={directory} selectProject={props.selectProject}
      overrides={state.projectOverrides} disabled={disabled} edit={edit} />
  </SettingsForm>
}
