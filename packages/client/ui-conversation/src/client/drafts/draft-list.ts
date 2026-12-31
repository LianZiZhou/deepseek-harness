/** 已保存草稿列表的内容：每份草稿显示什么、归在哪一组，以及复制时怎样合并。 */
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DraftSnapshot } from '../contract/draft-editor.ts'
import { byLastEdit } from './adoption.ts'
import type { SavedDraft } from './library.ts'

/** 列表中的一份草稿。 */
export interface DraftEntry {
  readonly key: SessionId
  readonly saved: SavedDraft
  /** 文本开头，引用块除外，换行显示为空格。 */
  readonly preview: string
  /** 会话标题；未发送的新会话和已不存在的会话没有。 */
  readonly title?: string
  readonly archived: boolean
  /** 主视图能否打开这个 Session。 */
  readonly openable: boolean
  readonly groupId: string
}

/** 一组草稿，按显示顺序。 */
export interface DraftGroup {
  readonly id: string
  readonly title: string
  readonly items: readonly DraftEntry[]
}

/** 列表需要的组名。 */
export interface DraftGroupNames {
  /** 首次使用时自动创建的 Workspace 的名称。 */
  readonly defaultWorkspace: string
  readonly outside: string
  readonly missing: string
}

/** 不属于任何 Workspace 的 Session 所在的组。 */
export const OUTSIDE_GROUP = 'outside'
/** 不在 Session 列表中的 Session 所在的组。 */
export const MISSING_GROUP = 'missing'

/** 预览最多取多少字符；更长的部分两行里也显示不下。 */
const PREVIEW_LIMIT = 300

/**
 * 取草稿的开头。
 * @param draft - 草稿内容。
 * @returns 引用块之外的文字，提及显示为名称，换行和连续空白合并为一个空格；只有引用块时取引用块。
 */
export function draftPreview(draft: DraftSnapshot): string {
  const { text, references, quotes = [] } = draft
  const spans = [
    ...quotes.map(({ offset, length }) => ({ offset, length, shown: '' })),
    ...references.map(({ offset, length, label }) => ({ offset, length, shown: label })),
  ].sort((left, right) => left.offset - right.offset)
  let shown = ''
  let at = 0
  for (const span of spans) {
    shown += text.slice(at, span.offset) + span.shown
    at = span.offset + span.length
  }
  shown = (shown + text.slice(at)).trim()
  const source = shown === '' ? text.trim() : shown
  return source.replace(/\s+/gu, ' ').slice(0, PREVIEW_LIMIT)
}

/**
 * 列出全部草稿及其归属。
 * @param drafts - 本设备保存的草稿。
 * @param sessions - Session 列表。
 * @param workspaces - Workspace 列表。
 * @returns 按最后编辑时间从新到旧排列的草稿，没有时间的在最后。
 */
export function draftEntries(
  drafts: readonly SavedDraft[], sessions: Pick<SessionListState, 'byId' | 'ids'>, workspaces: WorkspaceSnapshot,
): readonly DraftEntry[] {
  const rows: Readonly<Record<string, SessionSummary | undefined>> = sessions.byId
  const listed = new Set(sessions.ids)
  const archived = new Set(workspaces.archivedSessionIds)
  const homes = new Map(workspaces.items.flatMap(({ workspaceId, sessionIds }) => sessionIds.map(id => [id, workspaceId] as const)))
  // 子 Session 不在 Workspace 的名单里，归到最近的上级 Session 所在的组。
  const groupOf = (row: SessionSummary): string => {
    const home = homes.get(row.id)
    if (home !== undefined) return `workspace:${home}`
    const parent = row.parentId === undefined ? undefined : rows[row.parentId]
    return parent === undefined ? OUTSIDE_GROUP : groupOf(parent)
  }
  return [...drafts].sort(byLastEdit).map((saved): DraftEntry => {
    const key = saved.sessionId
    const row = rows[key]
    const shared = { key, saved, preview: draftPreview(saved.draft) }
    if (row === undefined) return { ...shared, archived: false, openable: false, groupId: MISSING_GROUP }
    const isArchived = archived.has(key)
    return {
      ...shared,
      ...row.blank && row.origin === undefined ? {} : { title: row.displayTitle },
      archived: isArchived,
      openable: listed.has(key) && !isArchived && row.origin !== 'side',
      groupId: groupOf(row),
    }
  })
}

/**
 * 把草稿分组。
 * @param entries - 要显示的草稿，按显示顺序。
 * @param workspaces - Workspace 列表，决定组的顺序和名称。
 * @param names - 组名文案。
 * @returns 有草稿可显示的组：各 Workspace，然后是 Workspace 之外的和已不存在的 Session。
 */
export function groupDrafts(
  entries: readonly DraftEntry[], workspaces: WorkspaceSnapshot, names: DraftGroupNames,
): readonly DraftGroup[] {
  return [
    ...workspaces.items.map(({ workspaceId, title }) => ({
      id: `workspace:${workspaceId}`, title: workspaceDisplayTitle(title, names.defaultWorkspace),
    })),
    { id: OUTSIDE_GROUP, title: names.outside },
    { id: MISSING_GROUP, title: names.missing },
  ].map(group => ({ ...group, items: entries.filter(entry => entry.groupId === group.id) })).filter(group => group.items.length > 0)
}

/**
 * 取能够勾选和删除的草稿；正在发送的草稿属于接收它的会话。
 * @param entries - 草稿。
 * @returns 没有在发送的草稿，次序不变。
 */
export function removableDrafts(entries: readonly DraftEntry[]): readonly DraftEntry[] {
  return entries.filter(entry => !entry.saved.sending)
}

/**
 * 合并要复制的草稿。
 * @param entries - 草稿，按显示顺序。
 * @returns 各份草稿的全文，之间用分隔线隔开。
 */
export function joinDrafts(entries: readonly DraftEntry[]): string {
  return entries.map(entry => entry.saved.draft.text.trim()).join('\n\n---\n\n')
}
