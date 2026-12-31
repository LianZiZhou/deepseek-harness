/** 已保存草稿的列表：搜索、勾选，以及打开、复制和删除。 */
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  Button, GlyphButton, IconCloseOutlineRegular, IconCopyOutlineRegular, IconEditOutlineRegular, IconSearchOutlineRegular,
  IconTrashOutlineRegular, Input, PageBlank, Toast, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { DraftRemovalDialog } from '../DraftRemovalDialog.tsx'
import {
  draftEntries, groupDrafts, joinDrafts, removableDrafts, type DraftEntry, type DraftGroup, type DraftGroupNames,
} from './draft-list.ts'
import { DraftGroupSection, PickBox, type DraftActions } from './DraftGroupSection.tsx'
import type { SavedDraft } from './library.ts'
import type { DraftsTranslate } from './locales.ts'
import css from './DraftList.module.css'

/** Props of {@link DraftList}. */
export interface DraftListProps {
  readonly drafts: readonly SavedDraft[]
  readonly sessions: Pick<SessionListState, 'byId' | 'ids'>
  readonly workspaces: WorkspaceSnapshot
  /** 删除前是否先确认。 */
  readonly confirm: boolean
  /** 当前语言，用于格式化时间和数字。 */
  readonly locale: string
  /** 在主视图打开草稿所在的 Session。 */
  readonly open: (id: SessionId) => void
  /** 删除草稿，返回因提交进行中而保留的 Session。 */
  readonly remove: (ids: readonly SessionId[]) => readonly SessionId[]
  readonly t: DraftsTranslate
}

/** 等待确认的删除；`skipped` 是因正在发送而没有列入的草稿数。 */
interface Removal {
  readonly targets: readonly DraftEntry[]
  readonly skipped: number
  /** 清空整个工作区时的工作区名。 */
  readonly workspace?: string | undefined
}

/** 勾选或取消一批草稿：已经全部勾选时取消，否则补齐。 */
function togglePicks(picked: ReadonlySet<string>, keys: readonly string[]): ReadonlySet<string> {
  const next = new Set(picked)
  const every = keys.every(key => picked.has(key))
  for (const key of keys) {
    if (every) next.delete(key)
    else next.add(key)
  }
  return next
}

function removalTitle({ targets: { length: count }, workspace }: Removal, t: DraftsTranslate): string {
  if (count === 1) return t('remove.one')
  return workspace === undefined ? t('remove.many', { count }) : t('remove.group', { count, name: workspace })
}

function removalResult(count: number, kept: number, t: DraftsTranslate): string {
  if (kept === 0) return t('done.deleted', { count })
  return count === 0 ? t('done.kept', { kept }) : t('done.deletedKept', { count, kept })
}

/**
 * 渲染草稿列表。
 * @param props - 草稿、Session 和 Workspace 列表，以及打开和删除操作。
 * @returns 搜索框和按工作区分组的草稿；没有草稿时是空状态。
 */
export function DraftList({ drafts, sessions, workspaces, confirm, locale, open, remove, t }: DraftListProps): ReactNode {
  const region = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const anchor = useRef<string>(undefined)
  const [query, setQuery] = useState('')
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const [removal, setRemoval] = useState<Removal>()
  const [toast, setToast] = useState<{ readonly text: string; readonly seq: number }>()

  const names = useMemo((): DraftGroupNames => ({
    defaultWorkspace: t('workspace.defaultName'), outside: t('group.outside'), missing: t('group.missing'),
  }), [t])
  const entries = useMemo(() => draftEntries(drafts, sessions, workspaces), [drafts, sessions, workspaces])
  const everyGroup = useMemo(() => groupDrafts(entries, workspaces, names), [entries, workspaces, names])
  const index = useMemo(() => {
    const titles = new Map(everyGroup.map(group => [group.id, group.title]))
    return new TextSearchIndex(entries, entry => ({
      fuzzy: [entry.title, titles.get(entry.groupId)], substring: [entry.preview, entry.saved.draft.text, entry.key],
    }))
  }, [entries, everyGroup])
  const groups = useMemo(() => groupDrafts(index.search(query), workspaces, names), [index, query, workspaces, names])
  const shown = useMemo(() => removableDrafts(groups.flatMap(group => group.items)).map(entry => entry.key), [groups])
  const total = groups.reduce((sum, group) => sum + group.items.length, 0)

  // 已经不在、或开始发送的草稿立刻失去勾选，之后同一会话写下的新草稿不会沿用它。
  const chosen = useMemo(() => removableDrafts(everyGroup.flatMap(group => group.items)).filter(entry => ticked.has(entry.key)),
    [everyGroup, ticked])
  const picked = useMemo((): ReadonlySet<string> => new Set(chosen.map(entry => entry.key)), [chosen])
  if (picked.size !== ticked.size) setTicked(picked)

  const say = useCallback((text: string): void => { setToast(last => ({ text, seq: (last?.seq ?? 0) + 1 })) }, [])
  const dismissToast = useCallback((): void => { setToast(undefined) }, [])
  const pick = useCallback((keys: readonly string[]): void => { setTicked(now => togglePicks(now, keys)) }, [])
  const pickAll = useCallback((): void => { pick(shown) }, [pick, shown])
  const clearPicks = useCallback((): void => { setTicked(new Set()) }, [])
  const pickRow = useCallback((key: string, extend: boolean): void => {
    const rows = removableDrafts(groups.flatMap(group => folded.has(group.id) ? [] : group.items)).map(entry => entry.key as string)
    const from = extend && anchor.current !== undefined ? rows.indexOf(anchor.current) : -1
    const to = rows.indexOf(key)
    anchor.current = key
    if (from === -1) pick([key])
    else setTicked(now => new Set([...now, ...rows.slice(Math.min(from, to), Math.max(from, to) + 1)]))
  }, [groups, folded, pick])
  const fold = useCallback((id: string): void => {
    setFolded((now) => {
      const next = new Set(now)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])

  const removeNow = useCallback(({ targets, skipped }: Removal): void => {
    setRemoval(undefined)
    const kept = remove(targets.map(entry => entry.key)).length
    say(removalResult(targets.length - kept, kept + skipped, t))
  }, [remove, say, t])
  const cancelRemoval = useCallback((): void => { setRemoval(undefined) }, [])
  const askToRemove = useCallback((asked: readonly DraftEntry[], workspace?: string): void => {
    const targets = removableDrafts(asked)
    const next = { targets, skipped: asked.length - targets.length, workspace }
    if (confirm) setRemoval(next)
    else removeNow(next)
  }, [confirm, removeNow])
  const copy = useCallback((sources: readonly DraftEntry[]): void => {
    const copied = sources.length === 1 ? t('copied') : t('done.copied', { count: sources.length })
    void writeClipboard(joinDrafts(sources)).then((done) => { say(done ? copied : t('copy.failed')) })
  }, [say, t])
  const actions = useMemo((): DraftActions => ({ open, copy, remove: askToRemove, pick, pickRow, fold }),
    [open, copy, askToRemove, pick, pickRow, fold])

  const type = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.currentTarget.value) }, [])
  const clearSearch = useCallback((): void => {
    setQuery('')
    search.current?.focus()
  }, [])
  const press = useCallback((event: KeyboardEvent<HTMLElement>): void => {
    if (event.nativeEvent.isComposing || event.altKey || event.shiftKey) return
    const typing = event.target === search.current
    if (event.key === 'Escape' && (typing && query !== '' || picked.size > 0)) {
      // 先清除搜索或勾选，再按一次才关闭设置。
      event.stopPropagation()
      if (typing && query !== '') setQuery('')
      else clearPicks()
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !typing) {
      event.preventDefault()
      pickAll()
    }
  }, [query, picked, clearPicks, pickAll])

  // 删除或取消选择带走了有焦点的按钮时，让键盘用户留在列表这里。
  const before = useRef({ drafts: entries.length, picked: picked.size })
  useEffect(() => {
    const lost = entries.length < before.current.drafts || picked.size < before.current.picked
    before.current = { drafts: entries.length, picked: picked.size }
    if (lost && document.activeElement === document.body) region.current?.focus({ preventScroll: true })
  }, [entries.length, picked.size])

  return (
    <>
      <section ref={region} className={css.list} tabIndex={-1} aria-label={t('saved')} data-picking={picked.size > 0 || undefined} onKeyDown={press}>
        {entries.length === 0 ? (
          <PageBlank icon={<IconEditOutlineRegular size={24} />} title={t('empty.title')} hint={t('empty.hint')} />
        ) : (
          <>
            <div className={css.tools}>
              <PickBox keys={shown} picked={picked} label={t('list.selectAll')} onPick={pick} />
              <Input ref={search} className={clsx(css.search)} icon={<IconSearchOutlineRegular size={14} />} value={query} placeholder={t('search')}
                aria-label={t('list.search')} onChange={type} />
              {chosen.length === 0 ? <span className={css.count}>{total}</span>
                : <PickedActions entries={chosen} actions={actions} clear={clearPicks} t={t} />}
            </div>
            {total === 0 ? (
              <PageBlank icon={<IconSearchOutlineRegular size={24} />} title={t('list.noMatch')}>
                <Button size="sm" variant="outline" onClick={clearSearch}>{t('list.clearSearch')}</Button>
              </PageBlank>
            ) : groups.map((group: DraftGroup) => (
              <DraftGroupSection key={group.id} group={group} folded={folded.has(group.id)} narrowed={query.trim() !== ''} picked={picked}
                locale={locale} actions={actions} t={t} />
            ))}
          </>
        )}
      </section>
      {removal === undefined ? null : (
        <DraftRemovalDialog t={t} title={removalTitle(removal, t)} description={t('remove.description')}
          target={removal} confirmLabel={t('delete')} onCancel={cancelRemoval} onConfirm={removeNow} />
      )}
      {toast === undefined ? null : <Toast key={toast.seq} text={toast.text} onDone={dismissToast} />}
    </>
  )
}

/** 有勾选时取代总数的批量操作。 */
function PickedActions({ entries, actions, clear, t }: {
  readonly entries: readonly DraftEntry[]
  readonly actions: DraftActions
  readonly clear: () => void
  readonly t: DraftsTranslate
}): ReactNode {
  const copy = useCallback((): void => { actions.copy(entries) }, [actions, entries])
  const remove = useCallback((): void => { actions.remove(entries) }, [actions, entries])
  return (
    <span className={css.picked} role="toolbar" aria-label={t('list.picked')}>
      <span className={css.count} role="status">{t('list.selected', { count: entries.length })}</span>
      <GlyphButton label={t('copy')} onClick={copy}><IconCopyOutlineRegular size={16} /></GlyphButton>
      <GlyphButton label={t('delete')} onClick={remove}><IconTrashOutlineRegular size={16} /></GlyphButton>
      <GlyphButton label={t('list.clear')} onClick={clear}><IconCloseOutlineRegular size={14} /></GlyphButton>
    </span>
  )
}
