/** The context editor's page on the Plugins page: Chat editing and tool-result deletion preferences. */

import { useCallback, useId, useState } from 'react'
import { SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import {
  DEFAULT_CONTEXT_EDITOR_SETTINGS, TOOL_RESULT_DELETIONS, type ContextEditorSettings, type ToolResultDeletion,
} from '../settings.ts'
import css from './SettingsCard.module.css'

/** Accepted preferences and the field writer supplied by the plugin. */
export interface SettingsCardInjected {
  hooks: { editorSettings: HostObservable<ConfigFormSnapshot<ContextEditorSettings>> }
  /**
   * Write one preference.
   * @param field - the written field.
   * @param value - the requested value.
   * @returns whether the Host accepted it; transport failures reject.
   */
  setField: <K extends keyof ContextEditorSettings>(field: K, value: ContextEditorSettings[K]) => Promise<boolean>
}

/** Props of the context editor's Plugins page entry. */
export type SettingsCardProps = PropsRuntime<'plugins.item'> & PropsLocale<'contextEditor'> & InjectFace<SettingsCardInjected>

const DELETION_LABEL = {
  ask: 'settings.toolResults.ask',
  always: 'settings.toolResults.always',
} as const satisfies Record<ToolResultDeletion, string>

/**
 * Render the one-line summary, or the page whose controls write each preference on change.
 * @param props - the view, accepted preferences, writer, and locale.
 * @returns the summary text or the settings rows.
 */
export function SettingsCard({ view, useEditorSettings, setField, t }: SettingsCardProps) {
  const settings = useEditorSettings(value => value)
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const write = useCallback(<K extends keyof ContextEditorSettings>(field: K, value: ContextEditorSettings[K]): void => {
    setFailed(false)
    setBusy(true)
    void setField(field, value).then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
      .finally(() => { setBusy(false) })
  }, [setField])
  const setChatEditing = useCallback((checked: boolean): void => { write('chatEditing', checked) }, [write])
  const setToolResults = useCallback((next: ToolResultDeletion): void => { write('toolResults', next) }, [write])
  if (view === 'summary') return t('description')
  const value = settings.value ?? DEFAULT_CONTEXT_EDITOR_SETTINGS
  const disabled = busy || settings.status !== 'ready' || !settings.writable
  return (
    <div className={css.rows}>
      <div className={css.row}>
        <div>
          <div className={css.title}>{t('settings.chatEditing')}</div>
          <div className={css.description}>{t('settings.chatEditingDescription')}</div>
        </div>
        <Switch
          checked={value.chatEditing}
          label={t('settings.chatEditing')}
          disabled={disabled}
          onChange={setChatEditing}
        />
      </div>
      <div className={css.row}>
        <div>
          <div className={css.title}>{t('settings.toolResults')}</div>
          <div className={css.description}>{t('settings.toolResultsDescription')}</div>
        </div>
        <SegmentedControl
          id={id}
          value={value.toolResults}
          label={t('settings.toolResults')}
          disabled={disabled}
          options={TOOL_RESULT_DELETIONS.map(option => ({ value: option, label: t(DELETION_LABEL[option]) }))}
          onChange={setToolResults}
        />
      </div>
      {failed && <div className={css.error} role="alert">{t('settings.error')}</div>}
    </div>
  )
}
