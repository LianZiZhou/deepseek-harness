/** The debugger's page on the Plugins page: which Sessions it is active in, which messages are held, and a button that opens the window. */

import { useCallback, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, SettingsSwitchField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { WorkspaceGroupingState, WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import type { SubagentDebuggerKey } from './locales.ts'
import { ScopeSection, type WriteField } from './ScopeSection.tsx'
import { DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, IMMEDIATE_FIELD } from './settings.ts'
import css from './SettingsCard.module.css'

/** Accepted preferences, the lists the scope selects from, the field writer, and the window opener supplied by the plugin. */
export interface SettingsCardInjected {
  hooks: {
    debuggerSettings: HostObservable<ConfigFormSnapshot<SubagentDebuggerSettings>>
    workspaceList: HostObservable<WorkspaceSnapshot>
    /** Workspace groups, or null while grouping is switched off. */
    workspaceGrouping: HostObservable<WorkspaceGroupingState | null>
    /** Host account home, for paths shown as `~/…`. */
    hostInfo: HostObservable<RemoteHostFacts>
    locale: HostObservable<LocaleSnapshot>
  }
  /**
   * Write one preference.
   * @param field - the written field.
   * @param value - the requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setField: <K extends keyof SubagentDebuggerSettings>(field: K, value: SubagentDebuggerSettings[K]) => Promise<boolean>
  /** Open the debugger window. */
  openWindow: () => void
}

/** Props of the debugger's Plugins page entry. */
export type SettingsCardProps = PropsRuntime<'plugins.item'> & PropsLocale<'subagentDebugger'> & InjectFace<SettingsCardInjected>

/** Preferences shown as one switch. */
type SwitchField = {
  [K in keyof SubagentDebuggerSettings]: SubagentDebuggerSettings[K] extends boolean ? K : never
}[keyof SubagentDebuggerSettings]

const NO_GROUPS: readonly WorkspaceGroupView[] = []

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
  rows: readonly { field: SwitchField; label: SubagentDebuggerKey; description: SubagentDebuggerKey }[]
}[]

/**
 * Render the one-line summary, or the page whose controls write each preference on change.
 * @param props - the view, accepted preferences, scope lists, writer, window opener, and locale.
 * @returns the summary text or the settings rows.
 */
export function SettingsCard({
  view, useDebuggerSettings, useWorkspaceList, useWorkspaceGrouping, useHostInfo, useLocale, setField, openWindow, t,
}: SettingsCardProps): ReactNode {
  const settings = useDebuggerSettings(value => value)
  const workspaces = useWorkspaceList(value => value)
  const groups = useWorkspaceGrouping(value => value?.groups) ?? NO_GROUPS
  const home = useHostInfo(info => info.home)
  const locale = useLocale(value => value.active)
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const write = useCallback<WriteField>((field, value) => {
    setFailed(false)
    setBusy(true)
    void setField(field, value).then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
      .finally(() => { setBusy(false) })
  }, [setField])
  const value = useMemo(() => ({ ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, ...settings.value }), [settings.value])
  if (view === 'summary') return t('description')
  const disabled = busy || settings.status !== 'ready' || !settings.writable
  return (
    <div>
      <ScopeSection value={value} groups={groups} workspaces={workspaces} home={home} locale={locale}
        disabled={disabled} write={write} t={t} />
      {SECTIONS.map(section => (
        <section key={section.title} className={css.section} aria-labelledby={`${id}-${section.title}`}>
          <h4 id={`${id}-${section.title}`} className={css.sectionTitle}>{t(section.title)}</h4>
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
        </section>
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
  field: SwitchField
  title: string
  description: string
  checked: boolean
  disabled: boolean
  write: WriteField
}): ReactNode {
  const id = useId()
  const onEdit = useCallback((text: string) => { write(field, text === 'true') }, [write, field])
  return (
    <SettingsSwitchField
      id={id}
      label={title}
      hint={description}
      text={String(checked)}
      disabled={disabled}
      onEdit={onEdit}
      {...IMMEDIATE_FIELD}
    />
  )
}
