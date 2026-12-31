/** 草稿列表里的一组：可折叠的组标题，和组内的每份草稿。 */
import { memo, useCallback, useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Checkbox, GlyphButton, HintMark, IconArchiveOffOutlineRegular, IconChevronDownOutlineRegular, IconCopyOutlineRegular,
  IconFolderCloseRegular, IconNewChatOutlineRegular, IconPaperclipOutlineRegular, IconRightUpOutlineRegular, IconTrashOutlineRegular,
  relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { MISSING_GROUP, OUTSIDE_GROUP, removableDrafts, type DraftEntry, type DraftGroup } from './draft-list.ts'
import type { DraftsTranslate } from './locales.ts'
import css from './DraftList.module.css'

/** 列表提供给组和行的操作。 */
export interface DraftActions {
  readonly open: (id: SessionId) => void
  readonly copy: (entries: readonly DraftEntry[]) => void
  /** 删除草稿，正在发送的会跳过；`workspace` 是清空整个工作区时的工作区名。 */
  readonly remove: (entries: readonly DraftEntry[], workspace?: string) => void
  /** 勾选一批草稿，已经全部勾选时取消。 */
  readonly pick: (keys: readonly string[]) => void
  /** 勾选或取消一行；`extend` 为 true 时，连同与上一次勾选的行之间的草稿一起勾选。 */
  readonly pickRow: (key: string, extend: boolean) => void
  readonly fold: (groupId: string) => void
}

/** 不是工作区的组的图标。 */
const GROUP_ICONS: Readonly<Record<string, typeof IconFolderCloseRegular | undefined>> = {
  [OUTSIDE_GROUP]: IconNewChatOutlineRegular, [MISSING_GROUP]: IconArchiveOffOutlineRegular,
}

const RELATIVE_UNITS = { minutes: 'minute', hours: 'hour', days: 'day' } as const
const WEEK_MS = 7 * 86_400_000

/** 一周内写距离现在多久，更早的写日期；不是今年的带上年份。 */
function editedText(at: number, locale: string): string {
  const now = Date.now()
  if (now - at >= WEEK_MS) {
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...sameYear ? {} : { year: 'numeric' } }).format(at)
  }
  const { unit, n } = relativeTime(at, now)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  return unit in RELATIVE_UNITS ? format.format(-n, RELATIVE_UNITS[unit as keyof typeof RELATIVE_UNITS]) : format.format(0, 'second')
}

/**
 * 渲染代表一批草稿的复选框。
 * @param props.keys - 它代表的草稿；没有可勾选的草稿时停用。
 * @param props.picked - 已勾选的草稿。
 * @param props.label - 给读屏软件的名称，不显示。
 * @param props.onPick - 勾选或取消这些草稿。
 * @returns 复选框，只勾选了一部分时显示横线。
 */
export function PickBox({ keys, picked, label, onPick }: {
  readonly keys: readonly string[]
  readonly picked: ReadonlySet<string>
  readonly label: string
  readonly onPick: (keys: readonly string[]) => void
}): ReactNode {
  const count = keys.filter(key => picked.has(key)).length
  const change = useCallback((): void => { onPick(keys) }, [onPick, keys])
  return (
    <Checkbox className={css.check} checked={count > 0 && count === keys.length} indeterminate={count > 0 && count < keys.length}
      disabled={keys.length === 0} label={label} onChange={change} />
  )
}

/** Props of {@link DraftGroupSection}. */
export interface DraftGroupSectionProps {
  readonly group: DraftGroup
  readonly folded: boolean
  /** 搜索是否可能藏起了组内的一部分草稿；这时的操作只针对显示的草稿，不能叫清空工作区。 */
  readonly narrowed: boolean
  readonly picked: ReadonlySet<string>
  readonly locale: string
  readonly actions: DraftActions
  readonly t: DraftsTranslate
}

/**
 * 渲染一组草稿。
 * @param props - 组、勾选状态和操作。
 * @returns 组标题，以及展开时的各行。
 */
export function DraftGroupSection({ group, folded, narrowed, picked, locale, actions, t }: DraftGroupSectionProps): ReactNode {
  const { id, title, items } = group
  const removable = useMemo(() => removableDrafts(items).map(entry => entry.key), [items])
  const workspace = narrowed || id === OUTSIDE_GROUP || id === MISSING_GROUP ? undefined : title
  const Icon = GROUP_ICONS[id] ?? IconFolderCloseRegular
  const fold = useCallback((): void => { actions.fold(id) }, [actions, id])
  const copy = useCallback((): void => { actions.copy(items) }, [actions, items])
  const remove = useCallback((): void => { actions.remove(items, workspace) }, [actions, items, workspace])
  const locked = removable.length === 0
  const removeLabel = locked ? t('row.sendingHint') : t(workspace === undefined ? 'group.delete' : 'group.clear')
  return (
    <section className={css.group} aria-label={title}>
      <header className={css.head}>
        <PickBox keys={removable} picked={picked} label={t('group.select', { name: title })} onPick={actions.pick} />
        <span className={css.headTitle}>
          <button type="button" className={css.fold} aria-expanded={!folded} onClick={fold}>
            <Icon size={16} aria-hidden="true" />
            <span className={css.clip}>{title}</span>
            <span className={css.count}>{items.length}</span>
            <IconChevronDownOutlineRegular size={14} className={clsx(css.chevron, folded && css.folded)} aria-hidden="true" />
          </button>
          {id === MISSING_GROUP ? <HintMark label={title} text={t('group.missingHint')} /> : null}
        </span>
        <span className={css.actions}>
          <GlyphButton label={t('group.copy')} onClick={copy}><IconCopyOutlineRegular size={16} /></GlyphButton>
          <GlyphButton label={removeLabel} disabled={locked} onClick={remove}><IconTrashOutlineRegular size={16} /></GlyphButton>
        </span>
      </header>
      {folded ? null : (
        <ul className={css.rows}>
          {items.map(entry => (
            <DraftRow key={entry.key} entry={entry} picked={picked.has(entry.key)} locale={locale} actions={actions} t={t} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** 一份草稿：开头两行，以及会话名、时间和附件数。 */
const DraftRow = memo(function DraftRow({ entry, picked, locale, actions, t }: {
  readonly entry: DraftEntry
  readonly picked: boolean
  readonly locale: string
  readonly actions: DraftActions
  readonly t: DraftsTranslate
}): ReactNode {
  const { key, preview, title, archived, openable, saved: { updatedAt, attachments, sending } } = entry
  const extend = useRef(false)
  const readShift = useCallback((event: MouseEvent): void => {
    extend.current = event.shiftKey
    // Firefox 不会把按住 Shift 点标签的操作转给复选框，所以在这里直接连选。
    if (!event.shiftKey || event.target instanceof HTMLInputElement) return
    event.preventDefault()
    if (!sending) actions.pickRow(key, true)
  }, [actions, key, sending])
  const pick = useCallback((): void => { actions.pickRow(key, extend.current) }, [actions, key])
  const open = useCallback((): void => { actions.open(key) }, [actions, key])
  const copy = useCallback((): void => { actions.copy([entry]) }, [actions, entry])
  const remove = useCallback((): void => { actions.remove([entry]) }, [actions, entry])
  const press = useCallback((event: KeyboardEvent): void => {
    if (event.key !== ' ') return
    // 空格勾选，回车打开。
    event.preventDefault()
    if (!sending) actions.pickRow(key, event.shiftKey)
  }, [actions, key, sending])
  // Firefox 在松开空格时才点按钮，只拦住按下还不够。
  const release = useCallback((event: KeyboardEvent): void => { if (event.key === ' ') event.preventDefault() }, [])
  const edited = updatedAt === undefined ? undefined
    : t('row.edited', { time: new Date(updatedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })
  const body = (
    <>
      <span className={css.text}>{preview}</span>
      <span className={css.meta}>
        {title === undefined ? null : <span className={css.clip}>{title}</span>}
        {archived ? <span>{t('row.archived')}</span> : null}
        {updatedAt === undefined ? null : <span title={edited}>{editedText(updatedAt, locale)}</span>}
        {attachments === 0 ? null : (
          <span className={css.files} role="img" aria-label={t('row.attachments', { count: attachments })}>
            <IconPaperclipOutlineRegular size={12} aria-hidden="true" />{attachments}
          </span>
        )}
        {sending ? <span>{t('row.sending')}</span> : null}
      </span>
    </>
  )
  return (
    <li className={css.row} data-draft={key} data-picked={picked || undefined} data-sending={sending || undefined}>
      <span className={css.seat} onClickCapture={readShift}>
        <Checkbox className={css.check} checked={picked} disabled={sending} label={t('row.select', { name: preview })} onChange={pick} />
      </span>
      {openable ? <button type="button" className={css.body} onClick={open} onKeyDown={press} onKeyUp={release}>{body}</button>
        : <div className={css.body}>{body}</div>}
      <span className={css.actions} role="group" aria-label={t('row.actions', { name: preview })}>
        {openable ? <GlyphButton label={t('row.open')} onClick={open}><IconRightUpOutlineRegular size={16} /></GlyphButton> : null}
        <GlyphButton label={t('copy')} onClick={copy}><IconCopyOutlineRegular size={16} /></GlyphButton>
        <GlyphButton label={t(sending ? 'row.sendingHint' : 'delete')} disabled={sending} onClick={remove}>
          <IconTrashOutlineRegular size={16} />
        </GlyphButton>
      </span>
    </li>
  )
})
