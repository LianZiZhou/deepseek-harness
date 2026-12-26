/** The debugger's page on the Plugins page: which messages are held, how the others show, and which Sessions count. */

import { useCallback, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconWarningOutlineRegular, SettingsSwitchField, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemoteHostFacts } from '@deepseek-ai/dsh-api-remotes/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { WorkspaceGroupingState, WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import type { SubagentDebuggerKey } from './locales.ts'
import { sameActivity, scopeActivity } from './scope-list.ts'
import { ScopeSection } from './ScopeSection.tsx'
import { DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, IMMEDIATE_FIELD } from './settings.ts'
import css from './SettingsCard.module.css'

/** Accepted preferences, the lists the scope selects from, the writer, and the window opener supplied by the plugin. */
export interface SettingsCardInjected {
  hooks: {
    debuggerSettings: HostObservable<ConfigFormSnapshot<SubagentDebuggerSettings>>
    workspaceList: HostObservable<WorkspaceSnapshot>
    /** Every Session, for when a Workspace was last used. */
    sessionList: HostObservable<SessionListState>
    /** Workspace groups, or null while grouping is switched off. */
    workspaceGrouping: HostObservable<WorkspaceGroupingState | null>
    /** Host account home, for paths shown as `~/…`. */
    hostInfo: HostObservable<RemoteHostFacts>
    locale: HostObservable<LocaleSnapshot>
  }
  /**
   * Write preferences, all of them or none.
   * @param patch - the requested values.
   * @returns whether the Host accepted them; transport failures reject.
   */
  save: (patch: Partial<SubagentDebuggerSettings>) => Promise<boolean>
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

/** Preferences on screen: the accepted ones with the writes still on their way, so a control answers at once and keeps focus. */
function useImmediateSettings(accepted: SubagentDebuggerSettings | undefined, save: SettingsCardInjected['save']) {
  const [staged, setStaged] = useState<Partial<SubagentDebuggerSettings>>({})
  const [failure, setFailure] = useState(0)
  const latest = useRef(0)
  const write = useCallback((patch: Partial<SubagentDebuggerSettings>): void => {
    const turn = ++latest.current
    setStaged(previous => ({ ...previous, ...patch }))
    const settle = (stored: boolean): void => {
      if (!stored) setFailure(turn)
      // The form publishes the Host's values with the last write, so only then do they replace the staged ones.
      if (turn === latest.current) setStaged({})
    }
    void save(patch).then(settle, () => { settle(false) })
  }, [save])
  const value = useMemo(() => ({ ...DEFAULT_SUBAGENT_DEBUGGER_SETTINGS, ...accepted, ...staged }), [accepted, staged])
  const dismiss = useCallback((): void => { setFailure(0) }, [])
  return { value, write, failure, dismiss }
}

/**
 * Render the one-line summary, or the page whose controls write each preference on change.
 * @param props - the view, accepted preferences, scope lists, writer, window opener, and locale.
 * @returns the summary text or the settings rows.
 */
export function SettingsCard({
  view, useDebuggerSettings, useWorkspaceList, useSessionList, useWorkspaceGrouping, useHostInfo, useLocale, save, openWindow, t,
}: SettingsCardProps): ReactNode {
  const settings = useDebuggerSettings(value => value)
  const workspaces = useWorkspaceList(value => value)
  const activity = useSessionList(list => scopeActivity(list, workspaces), sameActivity)
  const groups = useWorkspaceGrouping(value => value?.groups) ?? NO_GROUPS
  const home = useHostInfo(info => info.home)
  const locale = useLocale(value => value.active)
  const id = useId()
  const { value, write, failure, dismiss } = useImmediateSettings(settings.value, save)
  if (view === 'summary') return t('description')
  const disabled = settings.status !== 'ready' || !settings.writable
  return (
    <div>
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
          {section.title === 'settings.display' && (
            <div className={css.action}>
              <div className={css.actionCopy}>
                <span className={css.actionLabel}>{t('settings.window')}</span>
                <p className={css.hint}>{t('settings.windowDescription')}</p>
              </div>
              <Button variant="outline" size="sm" aria-label={t('open')} onClick={openWindow}>{t('settings.windowOpen')}</Button>
            </div>
          )}
        </section>
      ))}
      <ScopeSection value={value} groups={groups} workspaces={workspaces} activity={activity} home={home} locale={locale}
        disabled={disabled} write={write} t={t} />
      {failure > 0 && <Toast key={failure} text={t('settings.error')} icon={<IconWarningOutlineRegular />} onDone={dismiss} />}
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
  write: (patch: Partial<SubagentDebuggerSettings>) => void
}): ReactNode {
  const id = useId()
  const onEdit = useCallback((text: string) => { write({ [field]: text === 'true' }) }, [write, field])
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
