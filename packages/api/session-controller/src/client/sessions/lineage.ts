// flattenLineage: summaries -> flat list with lineage indentation (pure function).
// The input order is authoritative; lineage only makes each child adjacent to its parent.
// Orphaned lineage degrades to root level; cycles fail soft and emit as roots.

import type { SessionId, SessionOrigin } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionSummaryValues } from '@deepseek-ai/dsh-session-projection/types'
import type { SessionSummary } from '../../types.ts'

/** One flattened session-list row with lineage depth. */
export interface SessionListEntry {
  sessionId: SessionId
  title?: string
  updatedAt: number
  /** Unix milliseconds of the Session's creation; absent on Client-side placeholder rows. */
  createdAt?: number
  running: boolean
  /**
   * New Session presentation and reuse eligibility, reconciled with
   * `sessionListMetadata`; lists hide blank sessions (filtering stays with the consumer).
   */
  blank: boolean
  parentSessionId?: SessionId
  /** Coarse durable origin for navigation filtering; not a continuation capability. */
  origin?: SessionOrigin
  /** Format classification supplied by the Host list. */
  formatStatus?: SessionSummary['formatStatus']
  cwd?: string
  /** 列表行的使用方只能读取摘要投影；已连接会话的共享存储可能还包含其他投影。 */
  projectionValues?: Readonly<Partial<SessionProjectionSummaryValues>>
  /** Lineage indent depth: root = 0; the UI just multiplies by the indent width. */
  depth: number
}

interface LineageRow {
  readonly summary: SessionSummary
  readonly depth: number
}

/**
 * 根会话和同级会话沿用输入顺序，时间戳变化不触发重新排序。
 * @param summaries - Host 列表原始摘要。
 * @returns 按显示顺序排列的原始摘要引用及其层级深度。
 */
export function flattenLineage(summaries: readonly SessionSummary[]): LineageRow[] {
  const ids = new Set(summaries.map(s => s.sessionId))

  const children = new Map<SessionId, SessionSummary[]>()
  const roots: SessionSummary[] = []
  for (const s of summaries) {
    // Historical ordinary forks may retain a parent id without being subagents.
    if (s.origin === 'subagent' && s.parentSessionId !== undefined && ids.has(s.parentSessionId)) {
      const list = children.get(s.parentSessionId) ?? []
      list.push(s)
      children.set(s.parentSessionId, list)
    } else {
      roots.push(s) // root, or an orphan whose parent is absent from summaries (degrade to root, never drop)
    }
  }

  const out: LineageRow[] = []
  const visited = new Set<SessionId>()
  const walk = (s: SessionSummary, depth: number): void => {
    if (visited.has(s.sessionId)) {
      console.warn(`[session-controller] lineage cycle at ${s.sessionId}; emitting as root`)
      return
    }
    visited.add(s.sessionId)
    out.push({ summary: s, depth })
    const kids = children.get(s.sessionId)
    if (kids === undefined) return
    for (const kid of kids) walk(kid, depth + 1)
  }
  for (const root of roots) walk(root, 0)
  // Cycle members (unreachable from any root): emit as roots so no entry is lost.
  for (const s of summaries) {
    if (!visited.has(s.sessionId)) walk(s, 0)
  }
  return out
}
