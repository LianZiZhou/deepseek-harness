/** The bundle's page: who writes interfaces, and whether interfaces may use DeepSeek Harness. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useCallback, useId, useMemo, useState } from 'react'
import {
  RiskConfirmation, SegmentedControl, SettingsForm, SettingsSwitchField, type SettingsFieldState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Generator } from '@deepseek-ai/dsh-answer-ui/types'
import { formLabels, type NS } from '../locales.ts'
import { generatorOf, type AnswerUiFormInjected } from '../settings-form.ts'
import css from './AnswerUiSettings.module.css'

/** Props of the bundle configuration entry. */
export type AnswerUiSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS> & InjectFace<AnswerUiFormInjected>

type T = AnswerUiSettingsProps['t']

const GENERATORS = ['auto', 'agent', 'subagent'] as const satisfies readonly Generator[]

/** The access switch. Turning it on stages the change only after the user accepts what it allows. */
function HarnessAccess({ state, disabled, t, edit, resetField }: {
  readonly state: SettingsFieldState
  readonly disabled: boolean
  readonly t: T
  readonly edit: AnswerUiFormInjected['edit']
  readonly resetField: AnswerUiFormInjected['resetField']
}) {
  const id = useId()
  const [asking, setAsking] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const onEdit = useCallback((text: string): void => {
    if (text === 'true') setAsking(true)
    else edit('harnessAccess', text)
  }, [edit])
  const onReset = useCallback((): void => { resetField('harnessAccess') }, [resetField])
  const close = useCallback((): void => { setAsking(false); setAcknowledged(false) }, [])
  const confirm = useCallback((): void => { edit('harnessAccess', 'true'); close() }, [edit, close])
  return <section className={css.section} aria-label={t('harnessTitle')}>
    <h4 className={css.title}>{t('harnessTitle')}</h4>
    <div className={css.card}>
      <SettingsSwitchField id={id} label={t('harnessAccess')} hint={t('harnessAccessHint')} text={state.text}
        overridden={state.overridden} overriddenLabel={t('overridden')} resetLabel={t('reset')} disabled={disabled}
        onEdit={onEdit} onReset={onReset} />
      {state.text === 'true' && <p className={css.caution}>{t('harnessActive')}</p>}
    </div>
    <RiskConfirmation open={asking} title={t('risk.title')} description={t('risk.description')} acknowledgeLabel={t('risk.acknowledge')}
      cancelLabel={t('risk.cancel')} closeLabel={t('risk.close')} confirmLabel={t('risk.confirm')} acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged} onCancel={close} onConfirm={confirm} />
  </section>
}

/**
 * Render the one-line summary, or the page with its staged edits.
 * @param props - the page's view, the form's drafts and actions, and the translator.
 * @returns the summary text or the page.
 */
export function AnswerUiSettings(props: AnswerUiSettingsProps) {
  const { t, edit, resetField } = props
  const state = props.useAnswerUiForm(value => value)
  const writerId = useId()
  const generator = generatorOf(state.generator.text)
  const onWriter = useCallback((next: Generator): void => { edit('generator', next) }, [edit])
  const saveBar = useMemo(() => ({ unsaved: t('unsaved'), discard: t('discard') }), [t])
  if (props.view === 'summary') return t(`summary.${generator}`)
  const disabled = !state.writable || state.saving
  return (
    <SettingsForm labels={formLabels(t)} state={state} saveBar={saveBar} onSave={props.save} onDiscard={props.discard}>
      <div className={css.page}>
        <section className={css.section} aria-label={t('writer')}>
          <h4 className={css.title}>{t('writer')}</h4>
          <div className={css.card}>
            <div className={css.writer}>
              <SegmentedControl id={writerId} kind="radio" label={t('writer')} value={generator} disabled={disabled}
                options={GENERATORS.map(value => ({ value, label: t(`writer.${value}`) }))} onChange={onWriter} />
              <p className={css.hint}>{t(`writerHint.${generator}`)}</p>
            </div>
          </div>
        </section>
        <HarnessAccess state={state.harnessAccess} disabled={disabled} t={t} edit={edit} resetField={resetField} />
      </div>
    </SettingsForm>
  )
}
