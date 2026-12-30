/** General settings rows for the Host `user-questions` wait and subagent-question preferences. */
import { useCallback, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './QuestionSettingsRows.module.css'

/** The Host `user-questions` fields these rows edit. */
export interface QuestionSettings {
  /** Seconds a timed question waits; `-1` waits until answered; absent defers to the tool's own default. */
  timeout?: number
  allowSubagentQuestions: boolean
}

/** Wait choices offered by the selector, in seconds; `-1` waits until the user answers. */
export const WAIT_CHOICES = [60, 120, 300, 600, 1800, -1] as const

/** Accepted settings and writers supplied by the plugin. */
export interface QuestionSettingsInjected {
  hooks: { questionSettings: HostObservable<ConfigFormSnapshot<QuestionSettings>> }
  /**
   * Write the wait.
   * @param seconds - chosen wait, or `undefined` to clear the user value and use the tool's own default.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setTimeout(seconds: number | undefined): Promise<boolean>
  /**
   * Write the subagent-question switch.
   * @param allowed - requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setAllowSubagentQuestions(allowed: boolean): Promise<boolean>
}

type RowProps = PropsRuntime<'settings.general.group.interaction.item'> & PropsLocale<'question'> & InjectFace<QuestionSettingsInjected>
type T = RowProps['t']

/** Menu id of the choice that clears the user value. */
const DEFAULT_ID = 'default'

function waitLabel(t: T, seconds: number | undefined): string {
  if (seconds === undefined) return t('settings.wait.default')
  if (seconds === -1) return t('settings.wait.unlimited')
  if (seconds % 60 === 0) return t('settings.wait.minutes', { minutes: seconds / 60 })
  return t('settings.wait.seconds', { seconds })
}

/**
 * Track one in-flight write and whether the Host refused it.
 * @returns the busy and failed flags plus the runner that maintains them.
 */
function useWrite() {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = useCallback((write: () => Promise<boolean>) => {
    setFailed(false)
    setBusy(true)
    void write().then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
      .finally(() => { setBusy(false) })
  }, [])
  return { busy, failed, run }
}

/**
 * Render the timed-question wait selector. A value outside the offered
 * choices, written by another editor, is listed as its own choice.
 * @param props - settings hook, writer and localized copy.
 * @returns the General settings row.
 */
export function QuestionWaitRow({ useQuestionSettings, setTimeout, t }: RowProps) {
  const settings = useQuestionSettings(value => value)
  const write = useWrite()
  const { run } = write
  const [open, setOpen] = useState(false)
  const selectorRef = useRef<HTMLButtonElement>(null)
  const current = settings.value?.timeout
  const choices: readonly number[] = current === undefined || (WAIT_CHOICES as readonly number[]).includes(current)
    ? WAIT_CHOICES : [...WAIT_CHOICES, current]
  const disabled = write.busy || settings.status !== 'ready' || !settings.writable
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    selectorRef.current?.focus({ preventScroll: true })
    setOpen(false)
    run(() => setTimeout(id === DEFAULT_ID ? undefined : Number(id)))
  }, [run, setTimeout])
  const selector = (
    <button ref={selectorRef} type="button" className={css.selector} aria-haspopup="menu" aria-expanded={open}
      aria-label={t('settings.wait.title')} disabled={disabled} onClick={toggle}>
      {waitLabel(t, current)}
      <IconChevronDownOutlineRegular className={css.chevron} />
    </button>
  )
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('settings.wait.title')}</div>
      <div className={css.description}>{t('settings.wait.description')}</div>
      {write.failed && <div role="alert" className={css.error}>{t('settings.error')}</div>}
    </div>
    <Menu
      open={open}
      onClose={close}
      items={[
        { id: DEFAULT_ID, label: waitLabel(t, undefined) },
        ...choices.map(seconds => ({ id: String(seconds), label: waitLabel(t, seconds) })),
      ]}
      selectedId={current === undefined ? DEFAULT_ID : String(current)}
      onSelect={select}
      align="end"
      portal
      anchor={selector}
    />
  </div>
}

/**
 * Render the switch that lets subagents bring questions to the agent that delegated them.
 * @param props - settings hook, writer and localized copy.
 * @returns the General settings row.
 */
export function SubagentQuestionsRow({ useQuestionSettings, setAllowSubagentQuestions, t }: RowProps) {
  const settings = useQuestionSettings(value => value)
  const write = useWrite()
  const { run } = write
  const change = useCallback((allowed: boolean) => { run(() => setAllowSubagentQuestions(allowed)) }, [run, setAllowSubagentQuestions])
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('settings.subagents.title')}</div>
      <div className={css.description}>{t('settings.subagents.description')}</div>
      {write.failed && <div role="alert" className={css.error}>{t('settings.error')}</div>}
    </div>
    <Switch checked={settings.value?.allowSubagentQuestions === true} label={t('settings.subagents.title')}
      disabled={write.busy || settings.status !== 'ready' || !settings.writable}
      onChange={change} />
  </div>
}
