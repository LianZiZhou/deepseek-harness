/** The scope section of the debugger's page: which Sessions the debugger is active in. */

import { useCallback, useId, useMemo } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Checkbox, SegmentedControl, SettingsSwitchField } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceGroupView } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { SubagentDebuggerScope, SubagentDebuggerSettings } from '@deepseek-ai/dsh-subagent-message-debugger/settings'
import { scopeRows, type ScopeRow } from './scope-rows.ts'
import { IMMEDIATE_FIELD } from './settings.ts'
import css from './SettingsCard.module.css'

type Translate = PropsLocale<'subagentDebugger'>['t']

/** Writes one preference on change. */
export type WriteField = <K extends keyof SubagentDebuggerSettings>(field: K, value: SubagentDebuggerSettings[K]) => void

/** Accepted preferences, the lists to select from, and the writer. */
export interface ScopeSectionProps {
  readonly value: SubagentDebuggerSettings
  /** Current Workspace groups; empty while grouping is switched off. */
  readonly groups: readonly WorkspaceGroupView[]
  readonly workspaces: WorkspaceSnapshot
  /** Host account home, for paths shown as `~/…`. */
  readonly home: string | undefined
  /** Active locale id, for the start time of new Sessions. */
  readonly locale: string
  readonly disabled: boolean
  readonly write: WriteField
  readonly t: Translate
}

/**
 * Render the scope choice, the list of selectable places, and the new-Sessions switch.
 * @param props - accepted preferences, lists, and writer.
 * @returns the section.
 */
export function ScopeSection({ value, groups, workspaces, home, locale, disabled, write, t }: ScopeSectionProps): ReactNode {
  const id = useId()
  const rows = useMemo(() => scopeRows(value, groups, workspaces), [value, groups, workspaces])
  const setScope = useCallback((scope: SubagentDebuggerScope) => { write('scope', scope) }, [write])
  const setOutside = useCallback((on: boolean) => { write('scopeOutsideWorkspaces', on) }, [write])
  const setNewOnly = useCallback((text: string) => { write('newSessionsSince', text === 'true' ? Date.now() : 0) }, [write])
  const { scopeGroupIds, scopeWorkspaceIds } = value
  const toggle = useCallback((row: ScopeRow, on: boolean) => {
    const next = (ids: readonly string[]) => on ? [...ids, row.id] : ids.filter(entry => entry !== row.id)
    if (row.kind === 'group') write('scopeGroupIds', next(scopeGroupIds))
    else write('scopeWorkspaceIds', next(scopeWorkspaceIds))
  }, [scopeGroupIds, scopeWorkspaceIds, write])
  const nothing = scopeGroupIds.length === 0 && scopeWorkspaceIds.length === 0 && !value.scopeOutsideWorkspaces
  const since = value.newSessionsSince
  return (
    <section className={css.section} aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className={css.sectionTitle}>{t('settings.scope')}</h4>
      <div className={css.scopeField}>
        <div className={css.scopeHead}>
          <div className={css.scopeCopy}>
            <span className={css.scopeLabel}>{t('settings.scope.where')}</span>
            <p className={css.hint}>{t('settings.scope.whereDescription')}</p>
          </div>
          <SegmentedControl
            id={id}
            kind="radio"
            value={value.scope}
            label={t('settings.scope.where')}
            disabled={disabled}
            options={[
              { value: 'all', label: t('settings.scope.all') },
              { value: 'selected', label: t('settings.scope.selected') },
            ]}
            onChange={setScope}
          />
        </div>
        {value.scope === 'selected' && (
          <div className={css.scopeList} role="group" aria-label={t('settings.scope.list')}>
            {rows.map(row => (
              <ScopeCheckRow key={`${row.kind}:${row.id}`} row={row} home={home} disabled={disabled} toggle={toggle} t={t} />
            ))}
            <div className={css.scopeRow}>
              <Checkbox className={css.scopeTitle} label={t('settings.scope.outside')} checked={value.scopeOutsideWorkspaces}
                disabled={disabled} onChange={setOutside} />
            </div>
            {nothing && <p className={css.hint} role="status">{t('settings.scope.empty')}</p>}
          </div>
        )}
      </div>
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
    </section>
  )
}

/**
 * One selectable group or Workspace.
 * @param props - the row, Host home, state, and toggle.
 * @returns the row.
 */
function ScopeCheckRow({ row, home, disabled, toggle, t }: {
  row: ScopeRow
  home: string | undefined
  disabled: boolean
  toggle: (row: ScopeRow, on: boolean) => void
  t: Translate
}): ReactNode {
  const change = useCallback((on: boolean) => { toggle(row, on) }, [row, toggle])
  return (
    <div className={clsx(css.scopeRow, row.nested && css.scopeNested)}>
      <Checkbox className={clsx(css.scopeTitle, row.missing && css.scopeMissing)} label={row.title}
        checked={row.selected || row.inherited} disabled={disabled || row.inherited} onChange={change} />
      {row.kind === 'group' && <span className={css.scopeKind}>{t('settings.scope.group')}</span>}
      {row.path !== undefined && <span className={css.scopePath} title={row.path}>{abbreviateHomePath(row.path, home)}</span>}
      {row.inherited && <span className={css.scopeMark}>{t('settings.scope.groupHint')}</span>}
      {row.missing && <span className={css.scopeMark}>{t('settings.scope.missing')}</span>}
    </div>
  )
}
