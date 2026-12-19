/** The debugger's page on the Plugins page: which messages are held, and a button that opens the window. */

import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import type { SubagentDebuggerKey } from './locales.ts'
import { DEFAULT_SUBAGENT_DEBUGGER_SETTINGS } from './settings.ts'
import css from './SettingsCard.module.css'

/** Accepted preferences, the field writer, and the window opener supplied by the plugin. */
export interface SettingsCardInjected {
  hooks: { debuggerSettings: HostObservable<ConfigFormSnapshot<SubagentDebuggerSettings>> }
  /**
   * Write one preference.
   * @param field - the written field.
   * @param value - the requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setField: (field: keyof SubagentDebuggerSettings, value: boolean) => Promise<boolean>
  /** Open the debugger window. */
  openWindow: () => void
}

/** Props of the debugger's Plugins page entry. */
export type SettingsCardProps = PropsRuntime<'plugins.item'> & PropsLocale<'subagentDebugger'> & InjectFace<SettingsCardInjected>

/** Rows in display order: the three message types, the two directions, then how unheld messages appear. */
const SECTIONS = [
  {
    title: 'settings.intercept',
    rows: [
      { field: 'initialTasks', label: 'type.task', description: 'settings.initialTasksDescription' },
      { field: 'agentMessages', label: 'type.message', description: 'settings.agentMessagesDescription' },
      { field: 'settlements', label: 'type.settlement', description: 'settings.settlementsDescription' },
    ],
  },
  {
    title: 'settings.type',
    rows: [
      { field: 'mainToSub', label: 'direction.mainToSub', description: 'settings.mainToSubDescription' },
      { field: 'subToMain', label: 'direction.subToMain', description: 'settings.subToMainDescription' },
    ],
  },
  {
    title: 'settings.display',
    rows: [
      { field: 'showUnheld', label: 'settings.showUnheld', description: 'settings.showUnheldDescription' },
    ],
  },
] as const satisfies readonly {
  title: SubagentDebuggerKey
  rows: readonly { field: keyof SubagentDebuggerSettings; label: SubagentDebuggerKey; description: SubagentDebuggerKey }[]
}[]

/**
 * Render the one-line summary, or the page whose switches write each preference on change.
 * @param props - the view, accepted preferences, writer, window opener, and locale.
 * @returns the summary text or the settings rows.
 */
export function SettingsCard({ view, useDebuggerSettings, setField, openWindow, t }: SettingsCardProps): ReactNode {
  const settings = useDebuggerSettings(value => value)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const write = useCallback((field: keyof SubagentDebuggerSettings, value: boolean): void => {
    setFailed(false)
    setBusy(true)
    void setField(field, value).then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
      .finally(() => { setBusy(false) })
  }, [setField])
  if (view === 'summary') return t('description')
  const value = { ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, ...settings.value }
  const disabled = busy || settings.status !== 'ready' || !settings.writable
  return (
    <div className={css.rows}>
      {SECTIONS.map(section => (
        <div key={section.title}>
          <div className={css.section}>{t(section.title)}</div>
          {section.rows.map(row => (
            <SettingRow
              key={row.field}
              field={row.field}
              title={t(row.label)}
              description={t(row.description)}
              checked={value[row.field]}
              disabled={disabled}
              write={write}
            />
          ))}
        </div>
      ))}
      {failed && <div className={css.error} role="alert">{t('settings.error')}</div>}
      <div className={css.open}>
        <Button variant="outline" size="sm" onClick={openWindow}>{t('open')}</Button>
      </div>
    </div>
  )
}

/**
 * One switch row.
 * @param props - field, copy, state, and writer.
 * @returns the row.
 */
function SettingRow({ field, title, description, checked, disabled, write }: {
  field: keyof SubagentDebuggerSettings
  title: string
  description: string
  checked: boolean
  disabled: boolean
  write: (field: keyof SubagentDebuggerSettings, value: boolean) => void
}): ReactNode {
  const onChange = useCallback((next: boolean) => { write(field, next) }, [write, field])
  return (
    <div className={css.row}>
      <div>
        <div className={css.title}>{title}</div>
        <div className={css.description}>{description}</div>
      </div>
      <Switch checked={checked} label={title} disabled={disabled} onChange={onChange} />
    </div>
  )
}
