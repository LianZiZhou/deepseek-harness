/** Session 与 Workspace 列表的最小数据，供草稿列表的 spec 使用。 */
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { DraftSnapshot } from '../src/client/contract/draft-editor.ts'
import type { SavedDraft } from '../src/client/drafts/library.ts'

/** 一行已有会话。 */
export const sessionRow = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: id as SessionId, displayTitle: `Title ${id}`, running: false, retainedBy: {}, blank: false, updatedAt: 0, ...over,
})

/** 由各行组成的会话列表；`unlisted` 只出现在 byId 中。 */
export const sessionList = (rows: readonly SessionSummary[], unlisted: readonly SessionSummary[] = []): SessionListState => ({
  ids: rows.map(row => row.id), byId: Object.fromEntries([...rows, ...unlisted].map(row => [row.id, row])),
  phase: 'ready', projectionsBySession: {},
})

/** 每个 Workspace 名对应它的会话。 */
export const workspaceList = (
  members: Readonly<Record<string, readonly string[]>>, archived: readonly string[] = [],
): WorkspaceSnapshot => ({
  items: Object.entries(members).map(([name, ids]): WorkspaceView => ({
    workspaceId: name as WorkspaceId, defaultEnvironmentId: name as WorkspaceView['defaultEnvironmentId'],
    title: name, path: `/${name}`, sessionIds: ids as readonly SessionId[], createdAt: '', updatedAt: '',
  })),
  archivedSessionIds: archived as readonly SessionId[], pinnedSessionIds: [],
  deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
})

/** 一份保存的草稿。 */
export const savedDraft = (
  id: string, draft: string | DraftSnapshot, updatedAt?: number, attachments = 0, sending = false,
): SavedDraft => ({
  sessionId: id as SessionId, draft: typeof draft === 'string' ? { text: draft, references: [] } : draft, attachments, sending,
  ...updatedAt === undefined ? {} : { updatedAt },
})
