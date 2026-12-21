/** 技能与 MCP 的来源、生效层、连接状态及操作结果。 */
import { useCallback, type ReactNode } from 'react'
import type { CapabilityItemView, ProjectMcpServerView, RecycledSkill } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import type { LibraryState } from './library-store.ts'
import { locallyDiscovered, sourceIdentity, usable } from './library-model.ts'
import css from './LibraryDetail.module.css'

type Translate = LibraryDetailProps['t']

const CONNECTION_LABELS = {
  connected: 'connection.connected', connecting: 'connection.connecting', reconnecting: 'connection.connecting',
  closed: 'connection.disconnected', failed: 'connection.failed', disabled: 'connection.off',
  'waiting-credentials': 'connection.credentials', 'waiting-authorization': 'connection.authorization',
} as const

/**
 * 显示连接管理器的实际状态，与项目开关和信任分开。
 * @param props - 主机报告的连接状态和词典。
 * @returns 连接状态标签。
 */
export function ConnectionTag({ state, t }: { readonly state: CapabilityItemView['mcpStatus']; readonly t: Translate }): ReactNode {
  const label = state === undefined ? 'connection.disconnected' : CONNECTION_LABELS[state]
  return <Tag tone={state === 'connected' ? 'success' : 'quiet'}>{t(label)}</Tag>
}

/**
 * 就地展示来源及操作作用域，不以项目开关代替信任或连接状态。
 * @param props - 资源、项目名称、对应的项目服务器及词典。
 * @returns 当前生效范围、来源和受限原因。
 */
export function ResourceStatus({ item, project, server, t }: {
  readonly item: CapabilityItemView
  readonly project: string | undefined
  readonly server: ProjectMcpServerView | undefined
  readonly t: Translate
}): ReactNode {
  const origin = sourceIdentity(item.source)
  const directory = item.skill?.directory
  const conflicts = item.skill?.conflicts ?? []
  const level = (value?: 'on' | 'off'): string => {
    if (value === undefined) return t('status.inherit')
    return t(value === 'on' ? 'status.on' : 'status.off')
  }
  const disconnected = item.globalSwitch === 'mcp-manager' && !item.globalEnabled
  return (
    <div className={css.status}>
      <span>{t(locallyDiscovered(item) ? 'filter.local' : 'filter.library')} · {origin.detail ?? origin.label ?? t('source.unknown')}</span>
      {directory === undefined || directory === origin.detail ? null : <code>{directory}</code>}
      {conflicts.length === 0 ? null : (
        <div className={css.warning}>
          {t('status.conflict')}: {conflicts.join(', ')}
        </div>
      )}
      <div className={css.meta}>
        <span>{project ?? t('project.none')}: {t(usable(item, server) ? 'status.active' : 'status.inactive')}</span>
        {project === undefined ? null : (
          <span>
            {t('layer.private')}: {level(item.overrides.private)} · {t('layer.shared')}: {level(item.overrides.shared)}
          </span>
        )}
        {item.kind === 'mcp' && item.present && !disconnected ? <ConnectionTag state={item.mcpStatus} t={t} /> : null}
        {server?.trust === 'untrusted' ? <Tag tone="warning">{t('project.untrusted')}</Tag> : null}
        {server?.trust === 'changed' ? <Tag tone="warning">{t('project.changed')}</Tag> : null}
        {server?.conflict === undefined ? null : <Tag tone="warning">{t('project.conflict')}</Tag>}
      </div>
      {disconnected ? <span className={css.warning}>{t('connection.off')}</span> : null}
    </div>
  )
}

const SKIP_LABELS = {
  missing: 'badge.missing', conflict: 'status.conflict', unchanged: 'bulk.unchanged', failed: 'bulk.failed',
  'not-removable': 'bulk.protected', 'not-updatable': 'update.unsupported', 'local-changes': 'update.localChanges',
  'up-to-date': 'update.current',
} as const

/**
 * 展示主机实际写入数及逐项跳过原因。
 * @param props - 操作结果、关闭操作和词典。
 * @returns 批量操作摘要。
 */
export function SkillReport({ report, onDismiss, t }: { readonly report: NonNullable<LibraryState['report']>; readonly onDismiss: () => void; readonly t: Translate }): ReactNode {
  return (
    <div role="status" className={css.status}>
      <div className={css.controls}>
        {t('bulk.result', { count: String(report.changed), skipped: String(report.skipped.length) })}
        <Button variant="ghost" size="sm" onClick={onDismiss}>{t('dismiss')}</Button>
      </div>
      {report.skipped.map(item => <span key={item.name}>{item.name}: {item.message ?? t(SKIP_LABELS[item.reason])}</span>)}
    </div>
  )
}

/**
 * 回收记录按主机返回的原目录和时间显示，恢复操作只传记录标识。
 * @param props - 当前范围的回收记录、恢复操作和词典。
 * @returns 可展开的回收站。
 */
export function SkillTrash({ trash, busy, onRestore, t }: {
  readonly trash: NonNullable<LibraryState['trash']>
  readonly busy: boolean
  readonly onRestore: LibraryDetailProps['restoreSkill']
  readonly t: Translate
}): ReactNode {
  return (
    <details className={css.trash}>
      <summary className={css.summary}>{t('trash.label')} {trash.ok ? trash.value.skills.length : null}</summary>
      {!trash.ok ? <p className={css.notice} role="alert">{trash.error.message}</p> : null}
      {trash.ok && trash.value.skills.length === 0 ? <p className={css.empty}>{t('trash.empty')}</p> : null}
      {trash.ok ? (
        <ul className={css.rows}>
          {trash.value.skills.map(skill => (
            <TrashRow key={skill.id} skill={skill} busy={busy} onRestore={onRestore} t={t} />
          ))}
        </ul>
      ) : null}
    </details>
  )
}

function TrashRow({ skill, busy, onRestore, t }: {
  readonly skill: RecycledSkill
  readonly busy: boolean
  readonly onRestore: LibraryDetailProps['restoreSkill']
  readonly t: Translate
}): ReactNode {
  const restore = useCallback((): void => { onRestore(skill.id) }, [skill.id, onRestore])
  return (
    <li className={css.row}>
      <div className={css.main}>
        <span className={css.name}>{skill.name}</span>
        <code className={css.status}>{skill.directory}</code>
        <span className={css.status}>{new Date(skill.removedAt).toLocaleString()}</span>
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={restore}>{t('trash.restore')}</Button>
    </li>
  )
}
