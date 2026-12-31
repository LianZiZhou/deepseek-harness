/** 技能与 MCP 的连接状态、未写入的操作项和回收站。 */
import { useCallback, type ReactNode } from 'react'
import type { CapabilityItemView, RecycledSkill } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryTranslate as Translate } from './LibraryControls.tsx'
import type { LibraryFace, LibraryState } from './library-store.ts'
import css from './LibraryDetail.module.css'
import dialogCss from './LibraryDialog.module.css'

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

const SKIP_LABELS = {
  missing: 'badge.missing', conflict: 'status.conflict', unchanged: 'bulk.unchanged', failed: 'bulk.failed',
  'not-removable': 'bulk.protected', 'not-updatable': 'update.unsupported', 'local-changes': 'update.localChanges',
  'up-to-date': 'update.current', 'edited': 'bulk.edited', 'removed': 'update.removed', 'exists': 'install.taken',
  'group': 'bulk.group', 'occupied': 'bulk.occupied', 'invalid': 'install.invalid-name', 'too-large': 'bulk.tooLarge',
} as const

/**
 * 展示主机实际写入数及逐项跳过原因；本机改过的技能可以在此确认替换。
 * @param props - 操作结果、关闭与替换操作和词典。
 * @returns 批量操作摘要。
 */
export function SkillReport({ report, onDismiss, onReplace, t }: {
  readonly report: NonNullable<LibraryState['report']>
  readonly onDismiss: () => void
  readonly onReplace: LibraryFace['updateSkills']
  readonly t: Translate
}): ReactNode {
  const edited = report.skipped.filter(item => item.reason === 'edited').map(item => item.name)
  const replace = useCallback((): void => { onReplace(edited, true) }, [onReplace, edited])
  return (
    <div role="status" className={css.report} data-library-report="">
      <div className={css.reportHead}>
        <span>{t('bulk.result', { count: String(report.changed), skipped: String(report.skipped.length) })}</span>
        {edited.length === 0 ? null : <Button variant="outline" size="sm" onClick={replace}>{t('update.replaceEdited', { count: String(edited.length) })}</Button>}
        <Button variant="ghost" size="sm" onClick={onDismiss}>{t('dismiss')}</Button>
      </div>
      <ul className={css.reportItems}>
        {report.skipped.map(item => <li key={item.name}>{item.name}: {item.message ?? t(SKIP_LABELS[item.reason])}</li>)}
      </ul>
    </div>
  )
}

/**
 * 回收记录按主机返回的原目录和时间显示，恢复操作只传记录标识。
 * @param props - 当前范围的回收记录、恢复与关闭操作和词典。
 * @returns 回收站对话框。
 */
export function TrashDialog({ trash, busy, onRestore, onClose, t }: {
  readonly trash: LibraryState['trash']
  readonly busy: boolean
  readonly onRestore: LibraryFace['restoreSkill']
  readonly onClose: () => void
  readonly t: Translate
}): ReactNode {
  return (
    <Modal open title={t('trash.label')} closeLabel={t('mcp.close')} onClose={onClose} description={t('trash.hint')}
      className={dialogCss.wide as string} contentClassName={dialogCss.scroll as string}>
      <div data-library-trash="">
        {trash === undefined ? <p className={dialogCss.muted}>{t('loading')}</p> : null}
        {trash?.ok === false ? <p className={dialogCss.alert} role="alert">{trash.error.message}</p> : null}
        {trash?.ok === true && trash.value.skills.length === 0 ? <p className={dialogCss.muted}>{t('trash.empty')}</p> : null}
        {trash?.ok === true && trash.value.skills.length > 0 ? (
          <ul className={dialogCss.picks}>
            {trash.value.skills.map(skill => <TrashRow key={skill.id} skill={skill} busy={busy} onRestore={onRestore} t={t} />)}
          </ul>
        ) : null}
      </div>
    </Modal>
  )
}

function TrashRow({ skill, busy, onRestore, t }: {
  readonly skill: RecycledSkill
  readonly busy: boolean
  readonly onRestore: LibraryFace['restoreSkill']
  readonly t: Translate
}): ReactNode {
  const restore = useCallback((): void => { onRestore(skill.id) }, [skill.id, onRestore])
  return (
    <li className={dialogCss.trashRow}>
      <div className={dialogCss.sourceText}>
        <span className={dialogCss.sourceName}>
          {skill.name}<span className={dialogCss.muted}>{new Date(skill.removedAt).toLocaleString()}</span>
        </span>
        <code className={dialogCss.path}>{skill.directory}</code>
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={restore}>{t('trash.restore')}</Button>
    </li>
  )
}
