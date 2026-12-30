/**
 * Rewrites a restored Session log for its new identity, Workspace, and Host.
 * @see [Import](../README.md#import-an-exported-session)
 * @module
 */

import { buildSessionHeader, interruptedTurnClosers, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionEventMap, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session-environment'
import type {} from '@deepseek-ai/dsh-session-log-deepseek/types'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ImportedSessionLog } from './import-archive.ts'

/** Permission values every imported Session ends with; `preset` is absent without a preset service. */
export interface ImportPermission {
  readonly preset?: string
  readonly sandbox: SessionEventMap['sandbox/mode']['mode']
  readonly approval: SessionEventMap['approval/policy']['policy']
}

/** Values that replace exported identities and Host state. */
export interface ImportRewrite {
  /** New id for each exported Session id. */
  readonly ids: ReadonlyMap<string, SessionId>
  /** Stored reference for each exported image id whose bytes the Host normalized to another image. */
  readonly images: ReadonlyMap<string, ImageAttachmentRef>
  readonly cwd: string
  readonly environmentId: string
  readonly permission: ImportPermission
  /** Presets this Host can compose and its default; absent without a preset registry. */
  readonly agentPresets?: { readonly available: ReadonlySet<string>; readonly defaultId: string } | undefined
}

/**
 * Build the header and events to store. The final events cancel queued input, select the Workspace's directory and
 * environment, and set the importing Host's permissions, so an archive cannot start work or widen access.
 * @param log - restored log.
 * @param isRoot - whether the log is the exported conversation, which becomes an ordinary Session without a parent.
 * @param rewrite - replacement values.
 * @returns the new header and complete event log.
 */
export function rewriteSessionLog(
  log: ImportedSessionLog, isRoot: boolean, rewrite: ImportRewrite,
): { readonly header: SessionHeader; readonly events: readonly SessionEvent[] } {
  const { ids, cwd } = rewrite
  const { header } = log
  const parent = isRoot || header.parentSession === undefined ? undefined : ids.get(header.parentSession)
  // Every restored log has an entry in ids.
  // oxlint-disable-next-line typescript/no-non-null-assertion -- the importer mints one id per log
  const rewritten = buildSessionHeader(ids.get(header.id)!, {
    cwd,
    createdAt: header.createdAt,
    isSeeded: header.isSeeded,
    ...parent === undefined ? {} : { parentSession: parent, origin: 'subagent', delegationDepth: header.delegationDepth },
    ...header.agentPreset === undefined ? {} : { agentPreset: header.agentPreset },
  })
  const events = log.events.map(event => event.type === 'session-log-deepseek/delivery-accepted'
    ? undelivered(event)
    : replaceReferences(event, rewrite) as SessionEvent)
  events.push(...interruptedTurnClosers(events))
  const time = events.at(-1)?.time ?? header.createdAt
  const append = <T extends AppendedEvent>(
    type: T, data: SessionEventMap[T],
  ): void => { events.push({ type, seq: SessionSeq(events.length), time, data } as SessionEvent) }
  for (const splice of cancelledInput(events)) append('agent/inbox/spliced', splice)
  append('workspace-root/change', { cwd })
  append('environment/change', { id: rewrite.environmentId })
  const { agentPresets } = rewrite
  const agentPreset = events.findLast(event => event.type === 'agent-preset/selected')?.data.agentPreset ?? header.agentPreset
  // A Session whose preset the Host lacks cannot be opened.
  if (agentPresets !== undefined && agentPreset !== undefined && !agentPresets.available.has(agentPreset)) {
    append('agent-preset/selected', { agentPreset: agentPresets.defaultId })
  }
  const { preset, sandbox, approval } = rewrite.permission
  if (preset !== undefined) append('permission/preset', { preset })
  append('sandbox/mode', { mode: sandbox })
  append('approval/policy', { policy: approval })
  return { header: rewritten, events }
}

/**
 * Keep a delivery record without letting it count for the imported Session, whose log no endpoint has received. Storage
 * refuses a current-format record that names another Session, and readers skip a record of the original format.
 */
function undelivered(event: SessionEvent<'session-log-deepseek/delivery-accepted'>): SessionEvent {
  const { sessionFormatVersion: _delivered, ...data } = event.data
  return { ...event, data }
}

type AppendedEvent =
  | 'agent/inbox/spliced' | 'workspace-root/change' | 'environment/change' | 'agent-preset/selected'
  | 'permission/preset' | 'sandbox/mode' | 'approval/policy'

/** Property names that hold a Session id in some event; other strings, such as message text, stay unchanged. */
const SESSION_ID_KEY = /(?:^id|^owner|Id|Session)$/u

/** Copy a JSON value, replacing exported Session ids and references to re-encoded images. */
function replaceReferences(value: unknown, rewrite: ImportRewrite, key = ''): unknown {
  if (typeof value === 'string') return SESSION_ID_KEY.test(key) ? rewrite.ids.get(value) ?? value : value
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.map(item => replaceReferences(item, rewrite))
  const record = value as Record<string, unknown>
  const image = typeof record['attachmentId'] === 'string' ? rewrite.images.get(record['attachmentId']) : undefined
  return Object.fromEntries(Object.entries({ ...record, ...image }).map(([name, item]) => [name, replaceReferences(item, rewrite, name)]))
}

type InboxSplice = SessionEventMap['agent/inbox/spliced']

/**
 * Splices that cancel all input the log leaves queued, including a batch an interrupted turn claimed: an Agent
 * returns that batch to the queue when it resumes, unless a canceled splice removes the same messages.
 */
function cancelledInput(events: readonly SessionEvent[]): InboxSplice[] {
  const queues: Record<InboxSplice['target'], InboxSplice['inserted']> = { 'next-turn': [], 'next-step': [] }
  let claimed: InboxSplice['inserted'] = []
  let interrupted: InboxSplice['inserted'] = []
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced') {
      const { target, start, removedCount = 0, inserted, outcome } = event.data
      const removed = queues[target].splice(start, removedCount, ...inserted)
      if (outcome !== 'canceled') claimed.push(...removed)
    } else if (event.type === 'step/start') {
      claimed = []
    } else if (event.type === 'turn/end') {
      interrupted = event.data.reason.kind === 'interrupted' ? claimed : []
      claimed = []
    }
  }
  const splices: InboxSplice[] = []
  const unclaimed = [...interrupted, ...claimed]
    .filter(message => !queues['next-turn'].includes(message) && !queues['next-step'].includes(message))
  if (unclaimed.length > 0) splices.push({ target: 'next-turn', start: 0, inserted: unclaimed })
  const counts = { 'next-turn': queues['next-turn'].length + unclaimed.length, 'next-step': queues['next-step'].length }
  for (const target of ['next-step', 'next-turn'] as const) {
    if (counts[target] > 0) splices.push({ target, start: 0, removedCount: counts[target], inserted: [], outcome: 'canceled' })
  }
  return splices
}
