/** The bundle's page: which model writes interfaces, and the local model's fit, preparation, and connection. */
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  Button, RiskConfirmation, SettingsForm, SettingsSwitchField, SettingsValueField, Tag, TextShimmer, type SettingsFieldState, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LocalModelStatus } from '@deepseek-ai/dsh-answer-ui/types'
import { formLabels, NS, type AnswerUiKey } from '../locales.ts'
import type { AnswerUiFormInjected } from '../settings-form.ts'
import css from './AnswerUiSettings.module.css'

/** Latest local-model state read by the page. */
export type LocalModelView =
  | { readonly phase: 'loading' | 'unreachable' }
  | { readonly phase: 'ready'; readonly status: LocalModelStatus }

/** Registration-side local-model state and actions. */
export interface LocalModelInjected {
  readonly hooks: { readonly localModel: SnapshotStore<LocalModelView> }
  readonly refresh: () => Promise<void>
  readonly prepareLocal: () => Promise<void>
  readonly stopLocal: () => Promise<void>
}

/** Props of the bundle configuration entry. */
export type AnswerUiSettingsProps = PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS>
  & InjectFace<AnswerUiFormInjected> & InjectFace<LocalModelInjected>

type T = AnswerUiSettingsProps['t']

/** Preparation takes minutes; this is often enough to show its progress. */
const REFRESH_MS = 2_000

const PLACEMENT_TONES: Readonly<Record<LocalModelStatus['placement'], TagTone>> = {
  gpu: 'success', mixed: 'info', cpu: 'warning', insufficient: 'danger', unknown: 'neutral',
}

const gigabytes = (bytes: number): string => (bytes / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })

interface FieldProps {
  readonly state: SettingsFieldState
  readonly disabled: boolean
  readonly t: T
  readonly edit: AnswerUiFormInjected['edit']
  readonly resetField: AnswerUiFormInjected['resetField']
}

/** One staged text or number field with its hint. */
function ValueField({ field, hint, numeric = false, unit, placeholder, state, disabled, t, edit, resetField }: FieldProps & {
  readonly field: 'localModel' | 'localServer' | 'localEndpoint' | 'idleMinutes'
  readonly hint: AnswerUiKey
  readonly numeric?: boolean
  readonly unit?: string
  readonly placeholder?: string
}) {
  const id = useId()
  const onEdit = useCallback((text: string): void => { edit(field, text) }, [edit, field])
  const onReset = useCallback((): void => { resetField(field) }, [resetField, field])
  return <SettingsValueField id={id} label={t(field)} hint={t(hint)} numeric={numeric} {...unit === undefined ? {} : { unit }}
    {...placeholder === undefined ? {} : { placeholder }}
    text={state.text} overridden={state.overridden} invalid={state.invalid} overriddenLabel={t('overridden')} resetLabel={t('reset')}
    invalidLabel={t('invalidMinutes')} disabled={disabled} onEdit={onEdit} onReset={onReset} />
}

/** What the machine offers, whether the weights fit, and the one action that applies now. */
function LocalModelCard({ view, saved, t, prepareLocal, stopLocal }: {
  readonly view: LocalModelView
  /** Whether the shown state belongs to the saved settings. */
  readonly saved: boolean
  readonly t: T
  readonly prepareLocal: () => Promise<void>
  readonly stopLocal: () => Promise<void>
}) {
  const onPrepare = useCallback((): void => { void prepareLocal() }, [prepareLocal])
  const onStop = useCallback((): void => { void stopLocal() }, [stopLocal])
  if (view.phase !== 'ready') return <p className={css.muted}>{t(view.phase)}</p>
  const { status } = view
  const { machine, choice, phase, placement } = status
  const missing = phase !== 'external' && machine.serverPath === undefined
  return <div className={css.machine}>
    <dl className={css.facts}>
      <div><dt>{t('memory')}</dt><dd>{t('gigabytes', { size: gigabytes(machine.memoryBytes) })}</dd></div>
      <div><dt>{t('gpuMemory')}</dt><dd>{machine.gpuBytes === undefined
        ? t(machine.platform === 'darwin' && machine.arch === 'arm64' ? 'gpuShared' : 'gpuNone')
        : t('gigabytes', { size: gigabytes(machine.gpuBytes) })}</dd></div>
      <div><dt>{t('serverFound')}</dt><dd title={machine.serverPath}>{t(machine.serverPath === undefined ? 'missing' : 'found')}</dd></div>
    </dl>
    {choice !== undefined && <div className={css.model}>
      <div className={css.modelName}>
        <span>{choice.model}</span>
        <span className={css.muted}>{[
          choice.bytes === undefined ? undefined : t('gigabytes', { size: gigabytes(choice.bytes) }),
          choice.automatic ? t('automatic') : undefined,
        ].filter(Boolean).join(' · ')}</span>
      </div>
      <Tag tone={PLACEMENT_TONES[placement]}>{t(`placement.${placement}`)}</Tag>
    </div>}
    <p className={css.muted}>{t(phase === 'external' ? 'external' : `speed.${placement}`)}</p>
    {missing && <p className={css.warning}>{t('serverMissing')}</p>}
    {phase === 'failed' && <p className={css.failure}>{t('prepareFailed', { reason: status.error ?? '' })}</p>}
    {phase !== 'external' && <div className={css.actions}>
      {phase === 'preparing'
        ? <TextShimmer active>{t('preparing', { done: gigabytes(status.downloadedBytes ?? 0), total: choice?.bytes === undefined ? '?' : gigabytes(choice.bytes) })}</TextShimmer>
        : phase === 'running'
          ? <><span>{t('running')}</span><Button size="sm" variant="outline" onClick={onStop}>{t('stop')}</Button></>
          : phase === 'standby'
            ? <span>{t('standby')}</span>
            : <Button size="sm" variant="outline" disabled={missing || placement === 'insufficient' || !saved} onClick={onPrepare}>
              {t(phase === 'failed' ? 'prepareAgain' : 'prepare')}</Button>}
      {!saved && <span className={css.muted}>{t('saveFirst')}</span>}
    </div>}
  </div>
}

/** The access switch. Turning it on stages the change only after the user accepts what it allows. */
function HarnessAccess({ state, disabled, t, edit, resetField }: FieldProps) {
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
  const { t, edit, resetField, refresh } = props
  const state = props.useAnswerUiForm(value => value)
  const view = props.useLocalModel(value => value)
  const switchId = useId()
  const local = state.generator.text === 'true'
  const summary = props.view === 'summary'
  const preparing = view.phase === 'ready' && view.status.phase === 'preparing'
  const { dirty } = state
  useEffect(() => {
    if (summary || !local) return
    void refresh()
    const timer = preparing ? setInterval(() => { void refresh() }, REFRESH_MS) : undefined
    return () => { clearInterval(timer) }
    // Saving changes which model runs, so the status is read again once no edit is pending.
  }, [summary, local, refresh, preparing, dirty])
  const onSwitch = useCallback((text: string): void => { edit('generator', text) }, [edit])
  const onResetSwitch = useCallback((): void => { resetField('generator') }, [resetField])
  const saveBar = useMemo(() => ({ unsaved: t('unsaved'), discard: t('discard') }), [t])
  if (summary) return t(local ? 'summaryLocal' : 'summaryAgent')
  const disabled = !state.writable || state.saving
  const field = { disabled, t, edit, resetField }
  const automatic = view.phase === 'ready' && view.status.choice?.automatic === true ? view.status.choice.model : t('localModelPlaceholder')
  return (
    <SettingsForm labels={formLabels(t)} state={state} saveBar={saveBar} onSave={props.save} onDiscard={props.discard}>
      <div className={css.page}>
        <section className={css.section} aria-label={t('writer')}>
          <h4 className={css.title}>{t('writer')}</h4>
          <div className={css.card}>
            <SettingsSwitchField id={switchId} label={t('useLocal')} hint={t('useLocalHint')} text={state.generator.text}
              overridden={state.generator.overridden} overriddenLabel={t('overridden')} resetLabel={t('reset')} disabled={disabled}
              onEdit={onSwitch} onReset={onResetSwitch} />
          </div>
        </section>
        {local && <section className={css.section} aria-label={t('localTitle')}>
          <h4 className={css.title}>{t('localTitle')}</h4>
          <div className={css.card}>
            <LocalModelCard view={view} saved={!dirty} t={t} prepareLocal={props.prepareLocal} stopLocal={props.stopLocal} />
            <ValueField field="localModel" hint="localModelHint" placeholder={automatic} state={state.localModel} {...field} />
            <ValueField field="localServer" hint="localServerHint" state={state.localServer} {...field} />
            <ValueField field="localEndpoint" hint="localEndpointHint" placeholder={t('localEndpointPlaceholder')} state={state.localEndpoint} {...field} />
            <ValueField field="idleMinutes" hint="idleMinutesHint" numeric unit={t('minutes')} state={state.idleMinutes} {...field} />
          </div>
        </section>}
        <HarnessAccess state={state.harnessAccess} {...field} />
      </div>
    </SettingsForm>
  )
}
