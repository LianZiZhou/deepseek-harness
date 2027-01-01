/** 共享目录中的一个数据库：名称和大小一行，与它同步的 DSH 目录在下方，展开后是内容、工作树和删除。 */
import { useCallback, useId, useState } from 'react'
import {
  Button, fileSizeText, IconChevronDownOutlineRegular, IconDatabaseOutlineRegular, IconTrashOutlineRegular, Modal, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SharedDatabase, SharedDeleteBlock } from '@deepseek-ai/dsh-context-mode/types'
import { abbreviateHomePath, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { NS } from './locales.ts'
import { DirectoryRow, type DirectoryRowShared } from './SyncDirectoryRow.tsx'
import { databaseTitle, programName, type ContextModeSyncInjected, type DatabaseGroup } from './sync.ts'
import { Facts } from './UsageCard.tsx'
import css from './ContextMode.module.css'
import sync from './Sync.module.css'

type Translate = PropsLocale<typeof NS>['t']

type Removal =
  | { readonly kind: 'idle' }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'busy' }
  | { readonly kind: 'failed' }
  /** Host 在确认之后拒绝删除。 */
  | { readonly kind: 'refused'; readonly reason: SharedDeleteBlock }

const IDLE: Removal = { kind: 'idle' }

/** 删除一个共享数据库：先确认，数据库仍在使用时说明原因。 */
function DeleteDatabase({ database, name, path, deleteShared, t }: Pick<ContextModeSyncInjected, 'deleteShared'> & {
  readonly database: SharedDatabase
  readonly name: string
  /** 数据库所在的目录，写在确认说明里。 */
  readonly path: string
  readonly t: Translate
}) {
  const { key } = database
  const [removal, setRemoval] = useState<Removal>(IDLE)
  const onAsk = useCallback(() => { setRemoval({ kind: 'confirm' }) }, [])
  const onClose = useCallback(() => { setRemoval(IDLE) }, [])
  const remove = useCallback(async () => {
    setRemoval({ kind: 'busy' })
    try {
      const reason = await deleteShared(key)
      setRemoval(reason === undefined ? IDLE : { kind: 'refused', reason })
    } catch (_refused) {
      // Host 保留了数据库，这一行保留读数并说明删除失败。
      setRemoval({ kind: 'failed' })
    }
  }, [deleteShared, key])
  const onDelete = useCallback(() => { void remove() }, [remove])
  const busy = removal.kind === 'busy'
  const blocked = removal.kind === 'refused' ? removal.reason : database.deleteBlocked
  return (
    <>
      <div className={css.actions}>
        <Button size="sm" className={css.danger} disabled={busy || blocked !== undefined} aria-busy={busy} onClick={onAsk}
          icon={busy ? <StateDot state="ongoing" /> : <IconTrashOutlineRegular size={14} />}>{t('syncDelete')}</Button>
      </div>
      {blocked !== undefined && (
        <p className={css.muted} role={removal.kind === 'refused' ? 'alert' : undefined}>
          {t(blocked === 'syncing' ? 'syncDeleteSyncing' : 'syncDeleteOpen')}
        </p>
      )}
      {removal.kind === 'failed' && <p className={css.failure} role="alert">{t('syncDeleteFailed')}</p>}
      <Modal open={removal.kind === 'confirm'} onClose={onClose} tone="warning" title={t('syncDeleteTitle', { name })} closeLabel={t('close')}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus onClick={onClose}>{t('purgeNo')}</Button>
            <Button variant="primary" onClick={onDelete}>{t('syncDeleteYes')}</Button>
          </>
        )}>
        <p className={css.confirm}>{t('syncDeleteConfirm', { path })}</p>
      </Modal>
    </>
  )
}

/** 一个数据库的内容：记录数、最近改动、写入的程序、工作树和删除。 */
function DatabaseDetails({ group, sharedDir, home, deleteShared, t }: Pick<ContextModeSyncInjected, 'deleteShared'> & {
  readonly group: DatabaseGroup
  readonly sharedDir: string
  readonly home: string | undefined
  readonly t: Translate
}) {
  const { database } = group
  const { contents } = database
  const locale = t('dateLocale')
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const count = new Intl.NumberFormat(locale)
  const programs = [...new Set(contents?.agents.map(agent => programName(agent, t)))]
  const separator = sharedDir.includes('\\') ? '\\' : '/'
  const path = abbreviateHomePath([sharedDir, 'projects', database.key].join(separator), home)
  return (
    <div className={css.details}>
      {database.error !== undefined && <p className={css.failure} role="alert">{database.error}</p>}
      {contents !== undefined && <Facts t={t} items={[['sources', contents.sources], ['syncEvents', contents.events]]} />}
      <p className={css.muted}>
        <span>{t('syncChanged', { time: time.format(database.updatedAt) })}</span><br />
        {programs.length > 0 && <><span>{t('syncPrograms', { programs: new Intl.ListFormat(locale, { type: 'conjunction' }).format(programs) })}</span><br /></>}
        <span>{t('syncLocation', { path })}</span>
      </p>
      {contents !== undefined && contents.worktrees.length > 0 && (
        <div className={sync.group}>
          <span className={sync.subhead}>{t('syncWorktrees')}</span>
          <ul className={sync.worktrees}>
            {contents.worktrees.map(tree => (
              <li key={tree.path} className={sync.worktree}>
                <span className={sync.worktreePath}>{abbreviateHomePath(tree.path, home)}</span>
                {!tree.exists && <Tag tone="neutral">{t('syncWorktreeMissing')}</Tag>}
                <span className={css.muted}>
                  {t('syncWorktreeCounts', { sources: count.format(tree.sources), events: count.format(tree.events) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DeleteDatabase key={String(database.deleteBlocked)} database={database} name={databaseTitle(group)} path={path}
        deleteShared={deleteShared} t={t} />
    </div>
  )
}

/** Props of {@link DatabaseRow}. */
export interface DatabaseRowProps extends DirectoryRowShared, Pick<ContextModeSyncInjected, 'deleteShared'> {
  readonly group: DatabaseGroup
  readonly open: boolean
  readonly sharedDir: string
  /** 展开一个数据库的内容；undefined 收起。 */
  readonly select: (key: string | undefined) => void
}

/**
 * 渲染一个共享数据库。与它同步的 DSH 目录始终可见，用户不必展开就能看到状态和开关。
 * @param props - 数据库及其目录、共享目录的位置、展开状态，以及目录行和删除用到的草稿与操作。
 * @returns 列表项。
 */
export function DatabaseRow({ group, open, sharedDir, select, deleteShared, ...shared }: DatabaseRowProps) {
  const { database, directories } = group
  const { home, t } = shared
  const id = useId()
  const onOpen = useCallback(() => { select(open ? undefined : database.key) }, [select, open, database.key])
  const path = database.contents?.worktrees[0]?.path ?? directories[0]?.directory
  const parent = path === undefined ? '' : pathPartsOf(abbreviateHomePath(path, home)).directory
  return (
    <li className={css.row} data-open={open || undefined}>
      <div className={css.line}>
        <button type="button" className={css.main} aria-expanded={open} aria-controls={`${id}-details`} title={path ?? database.key} onClick={onOpen}>
          <span className={css.folder} aria-hidden="true"><IconDatabaseOutlineRegular size={16} /></span>
          <span className={css.names}>
            <span className={css.nameLine}>
              <span className={css.name}>{databaseTitle(group)}</span>
              {database.error !== undefined && <Tag tone="danger" className={css.tag}>{t('syncUnreadable')}</Tag>}
            </span>
            {parent !== '' && <span className={css.path}>{parent}</span>}
          </span>
          <span className={css.amount}>{fileSizeText(database.bytes)}</span>
          <IconChevronDownOutlineRegular className={css.chevron} size={14} aria-hidden="true" />
        </button>
      </div>
      {directories.length > 0 && (
        <ul className={sync.directories}>{directories.map(row => <DirectoryRow key={row.directory} row={row} {...shared} />)}</ul>
      )}
      <div id={`${id}-details`} hidden={!open}>
        {open && <DatabaseDetails group={group} sharedDir={sharedDir} home={home} deleteShared={deleteShared} t={t} />}
      </div>
    </li>
  )
}
