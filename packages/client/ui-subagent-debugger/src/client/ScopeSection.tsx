/** The scope section of the debugger's page: whether only new Sessions count, and which groups and Workspaces do. */

import { useCallback, useId, type ReactNode } from 'react'
import { SettingsSwitchField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import { ScopeList, type ScopeListProps } from './ScopeList.tsx'
import { IMMEDIATE_FIELD } from './settings.ts'
import css from './SettingsCard.module.css'

/** Accepted preferences, the lists to select from, and the writer. */
export interface ScopeSectionProps extends Omit<ScopeListProps, 'value' | 'write'> {
  readonly value: SubagentDebuggerSettings
  /** Writes preferences on change, all of them together. */
  readonly write: (patch: Partial<SubagentDebuggerSettings>) => void
}

/**
 * Render the new-Sessions switch, and the switch that limits the debugger to a selection with the list to select from.
 * @param props - accepted preferences, lists, and writer.
 * @returns the section.
 */
export function ScopeSection({ value, write, ...list }: ScopeSectionProps): ReactNode {
  const { disabled, locale, t } = list
  const id = useId()
  const setLimited = useCallback((text: string) => { write({ scope: text === 'true' ? 'selected' : 'all' }) }, [write])
  const setNewOnly = useCallback((text: string) => { write({ newSessionsSince: text === 'true' ? Date.now() : 0 }) }, [write])
  const limited = value.scope === 'selected'
  const nothing = value.scopeGroupIds.length === 0 && value.scopeWorkspaceIds.length === 0 && !value.scopeOutsideWorkspaces
  const since = value.newSessionsSince
  return (
    <section className={css.section} aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className={css.sectionTitle}>{t('settings.scope')}</h4>
      <SettingsSwitchField
        id={`${id}-new`}
        label={t('settings.scope.newOnly')}
        hint={since === 0
          ? t('settings.scope.newOnlyDescription')
          : t('settings.scope.newOnlySince', {
            time: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(since),
          })}
        text={String(since !== 0)}
        disabled={disabled}
        onEdit={setNewOnly}
        {...IMMEDIATE_FIELD}
      />
      <SettingsSwitchField
        id={`${id}-limit`}
        label={t('settings.scope.limit')}
        hint={t(!limited ? 'settings.scope.limitOff' : nothing ? 'settings.scope.limitEmpty' : 'settings.scope.limitOn')}
        text={String(limited)}
        disabled={disabled}
        onEdit={setLimited}
        {...IMMEDIATE_FIELD}
      />
      {limited ? <ScopeList {...list} value={value} write={write} /> : null}
    </section>
  )
}
