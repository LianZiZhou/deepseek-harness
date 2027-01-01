/** Cold-safe Session list and search projection. */

import { performance } from 'node:perf_hooks'
import { scheduler } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment'
import type { Session, SessionHeader, SessionId, SessionOrigin } from '@deepseek-ai/dsh-session'
import type { ProjectionSnapshot } from '@deepseek-ai/dsh-session-projection'
import type { SessionRecord } from '@deepseek-ai/dsh-session-query'
import { SessionSearchError } from '@deepseek-ai/dsh-session-search'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { SESSION_SEARCH_RESULT_LIMIT, SESSION_SEARCH_SCOPE_MAX_SESSIONS } from './types.ts'
import type {
  SessionListMetadata, SessionProjectionHints, SessionSearchArchived, SessionSearchFrame,
  SessionSearchStreamRequest, SessionSummary,
} from './types.ts'

const SESSION_SEARCH_QUERY_MAX_CHARS = 500
const SESSION_SEARCH_ARCHIVED: ReadonlySet<unknown> = new Set<SessionSearchArchived>(['exclude', 'include', 'only'])

const imageLimitsSchema = z.object({
  maxImageBytes: z.number().int().positive(),
  maxImagesPerMessage: z.number().int().positive(),
  maxMessageImageBytes: z.number().int().positive(),
  maxImagePixels: z.number().int().positive(),
  maxImageDimension: z.number().int().positive(),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<ImageAttachmentLimits>

/** Owns list projection registration, bounded cold summaries, and authorized search. */
export class ApiSessionList {
  /**
   * @param ctx - Host context carrying Session, query, persistence, and projection services.
   * @param workSliceMs - Resolved positive integral list-work budget in milliseconds.
   * @param searchExpandedLimit - Maximum hits requested per expanded continuation window.
   */
  constructor(
    private readonly ctx: Context,
    private readonly workSliceMs: number,
    private readonly searchExpandedLimit: number,
  ) {}

  /**
   * Acquire projection readers before exposing dependent operations.
   * @returns when all required registrations are ready.
   */
  async initialize(): Promise<void> {
    await this.ctx.sessionProjections.register<'imageLimits', null>({
      key: 'imageLimits',
      stateSchema: z.null(),
      init: () => null,
      apply: state => state,
      wire: {
        viewSchema: imageLimitsSchema,
        view: () => this.ctx.attachments.imageLimits,
        summary: false,
      },
      stateVersion: 1,
    })
  }

  /**
   * Build one current attached-Session summary.
   * Blankness and recency come from `sessionQuery.getListMetadata`; projection
   * hints carry every summary key computed through `snapshot`. The first call
   * for a Session computes these projections over its whole in-memory log, and
   * later calls advance them incrementally. The metadata read and the hint with
   * the same key come from one cell; the metadata read does not depend on any
   * other unit's view.
   * @param session - attached Session to summarize.
   * @returns current list metadata and available projections.
   */
  summaryFor(session: Session): SessionSummary {
    const metadata = this.ctx.sessionQuery.getListMetadata(session)
    const projections = this.projectionsFor(session.header, session)
    return {
      sessionId: session.id,
      updatedAt: updatedAt(session.header, metadata),
      createdAt: session.header.createdAt,
      agentAvailable: this.ctx.agents.get(session.id)?.session === session,
      formatStatus: 'current',
      running: this.ctx.agents.get(session.id)?.status === 'running',
      blank: metadata.blank,
      ...listFields(session.header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Read every visible attached and persisted Session without activating an Agent.
   * @param signal - optional cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  async list(signal?: AbortSignal): Promise<SessionSummary[]> {
    signal?.throwIfAborted()
    const records = await this.ctx.sessionQuery.listSessions(signal)
    signal?.throwIfAborted()
    const items: SessionSummary[] = []
    const cold: SessionRecord[] = []
    let yieldDeadline = performance.now() + this.workSliceMs
    let readers = this.rowReaders()
    for (const record of records) {
      signal?.throwIfAborted()
      const live = readers.live(record.header.id)
      if (live !== undefined) {
        items.push(this.summaryFor(live))
      } else if (record.header.cwd !== undefined) {
        cold.push(record)
      }
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
        readers = this.rowReaders()
      }
    }
    for (const record of cold) {
      signal?.throwIfAborted()
      items.push(this.summarizeCold(record, readers))
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
        readers = this.rowReaders()
      }
    }
    signal?.throwIfAborted()
    items.sort((left, right) => right.updatedAt - left.updatedAt)
    return items
  }

  /**
   * Resolve the service methods a list pass calls for every row. Reading a service member through `ctx` derives a
   * scoped proxy, so a pass resolves them once per synchronous slice, within which no service can be replaced.
   */
  private rowReaders(): RowReaders {
    const sessions = this.ctx.sessions
    const projections = this.ctx.sessionProjections
    return {
      live: sessions.get.bind(sessions),
      keys: projections.summaryKeys(),
      cached: projections.getProjectionsFromCache.bind(projections),
    }
  }

  /**
   * Build the list row of a stored Session that is not live.
   * @param record - stored header and format status.
   * @param readers - service methods resolved for the current synchronous slice.
   * @returns cold summary with cached projections when available.
   */
  summarizeCold(record: Pick<SessionRecord, 'header' | 'formatStatus'>, readers: RowReaders = this.rowReaders()): SessionSummary {
    const { header, formatStatus } = record
    const projections = this.projectionsFor(header, readers)
    const metadata = projections?.values.sessionListMetadata
    return {
      sessionId: header.id,
      updatedAt: updatedAt(header, metadata),
      createdAt: header.createdAt,
      agentAvailable: false,
      ...(formatStatus === undefined ? {} : { formatStatus }),
      running: false,
      // A large, metadata-less, or inaccessible cache miss remains unknown and visible.
      blank: metadata?.blank ?? false,
      ...listFields(header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Search Session titles, user prompts, assistant responses, thinking, and tool calls through `ctx.sessionSearch`
   * and stream ranked hits in the order the index ranks them, without activating any matching
   * Session. Subagent children, side conversations, and Sessions without a recorded working directory are not sidebar
   * rows, so the query excludes them before ranking; rewind children remain. The initial result and
   * expanded window are both capped by the provider's `maxLimit`; a scoped search asks for its whole scope.
   * @param request - search text, archived-Session choice, Session scope, and follow-up `expanded`, `seen`, and `continuation` options.
   * @param signal - cancellation for the search; aborting stops reading further batches.
   * @returns `matches` batches followed by one `done` frame.
   */
  async *searchStream(request: SessionSearchStreamRequest, signal: AbortSignal): AsyncIterable<SessionSearchFrame> {
    const query = normalizeSearchQuery(request.query)
    const choice = request.archived ?? 'exclude'
    if (!SESSION_SEARCH_ARCHIVED.has(choice)) {
      throw new RemoteError('gateway/bad-request', 'session search archived must be exclude, include, or only', {})
    }
    const scope = request.sessionIds === undefined ? undefined : normalizeSearchScope(request.sessionIds)
    signal.throwIfAborted()
    const service = this.ctx.get('sessionSearch')
    if (service === undefined || !service.capabilities().enabled) {
      yield { type: 'done', hasMore: false, available: false, complete: true }
      return
    }
    const archived = this.ctx.workspaceRegistry.archivedSessionIds
    const bound = scope?.size ?? (request.expanded === true ? this.searchExpandedLimit : SESSION_SEARCH_RESULT_LIMIT)
    const included = choice === 'only' ? archived.filter(id => scope?.has(id) ?? true) : scope && [...scope]
    let excluded = choice === 'exclude' ? archived : undefined
    if (request.seen?.length) excluded = [...(excluded ?? []), ...request.seen]
    const frames = service.stream({
      query,
      origins: [null, 'rewind'],
      requireCwd: true,
      limit: Math.min(bound, service.capabilities().maxLimit),
      ...excluded === undefined ? {} : { excludeSessionIds: excluded },
      ...included === undefined ? {} : { includeSessionIds: included },
    }, { signal, preferContentExcerpt: true, continuation: request.continuation === true })
    try {
      for await (const frame of frames) {
        signal.throwIfAborted()
        if (frame.type === 'done') {
          // Only the coverage state leaves the Host; store-wide counts stay with the provider.
          yield { type: 'done', hasMore: frame.hasMore, available: true, complete: frame.complete,
            ...frame.progress === undefined ? {} : { progress: { state: frame.progress.state } } }
          return
        }
        yield {
          type: 'matches',
          items: frame.items.map(hit => ({
            sessionId: hit.sessionId,
            ...hit.title === undefined ? {} : { title: hit.title },
            field: hit.match.field,
            snippet: hit.match.snippet,
            highlights: hit.match.highlights,
          })),
        }
      }
    } catch (error: unknown) {
      signal.throwIfAborted()
      if (error instanceof SessionSearchError && error.code === 'SESSION_SEARCH_ABORTED') {
        throw new RemoteError('gateway/cancelled', 'session search was aborted', {})
      }
      throw new RemoteError('gateway/internal', `session search failed: ${String(error)}`, {})
    }
    /* v8 ignore next -- a provider stream always ends with a done frame */
    throw new RemoteError('gateway/internal', 'session search ended without a result', {})
  }

  /**
   * Summary projections of one row: the live registry's block for an attached Session, the persisted states for a
   * cold header. Both serve only the registry's summary key set, which is one stable set until the key table
   * changes, so a list row cannot carry a unit that declares itself summary-excluded.
   */
  private projectionsFor(header: SessionHeader, source: Session | RowReaders): SessionProjectionHints | undefined {
    try {
      if ('cached' in source) {
        // A cold row reads the persisted states by header alone; they serve
        // seeded and unseeded lifecycles alike because a listing never seeds a
        // fold. The watermark is the stored record's own. A record written under
        // an earlier Session format still lends its title.
        return hintsOf('cached', source.cached(header, source.keys)
          ?? source.cached(header, ['title'], { acceptLowerFormatVersion: true }))
      }
      // The live registry computes the block for this Session: its watermark
      // shares the sequence space of the Session's baselines and frames.
      const projections = this.ctx.sessionProjections
      const snapshot = projections.getProjections(source, projections.summaryKeys())
      // A unit stopped by a failed transition drops the column as its own fold did.
      if ('error' in snapshot) throw snapshot.error
      return hintsOf('sequenced', snapshot)
    } catch (error) {
      this.ctx.logger.warn(
        `api-session.list: projection column for "${header.id}" failed; serving the row without it: ${String(error)}`,
      )
      return undefined
    }
  }
}

/** Service methods one synchronous slice of a list pass calls for every row. */
interface RowReaders {
  /** `ctx.sessions.get`. */
  readonly live: (id: SessionId) => Session | undefined
  /** `ctx.sessionProjections.summaryKeys()`. */
  readonly keys: ReturnType<Context['sessionProjections']['summaryKeys']>
  /** `ctx.sessionProjections.getProjectionsFromCache`. */
  readonly cached: Context['sessionProjections']['getProjectionsFromCache']
}

/**
 * Wrap one summary projection block as Session-list hints of the named sequence space.
 * The block is the summary key set's values, not every value the source holds.
 * @param kind - which sequence space the block's watermark belongs to.
 * @param block - the block, or `undefined` when no source served one.
 * @returns the hints, or `undefined` when the block is absent or carries no value.
 */
function hintsOf(
  kind: SessionProjectionHints['kind'],
  block: ProjectionSnapshot | undefined,
): SessionProjectionHints | undefined {
  if (block === undefined || Object.keys(block.values).length === 0) return undefined
  // Listing hints contain every summary wire value the source holds; cached
  // hints remain partial because missing cache rows are never folded here.
  return { kind, asOfSeq: block.asOfSeq, values: block.values }
}

function normalizeSearchQuery(query: string): string {
  const normalized = query.trim()
  if (normalized.length === 0) {
    throw new RemoteError('gateway/bad-request', 'session search query must not be empty', {})
  }
  if (normalized.length > SESSION_SEARCH_QUERY_MAX_CHARS) {
    throw new RemoteError(
      'gateway/bad-request',
      `session search query must contain at most ${SESSION_SEARCH_QUERY_MAX_CHARS} UTF-16 code units`,
      {},
    )
  }
  if (normalized.includes('\0')) {
    throw new RemoteError('gateway/bad-request', 'session search query must not contain NUL', {})
  }
  return normalized
}

function normalizeSearchScope(scope: readonly SessionId[]): ReadonlySet<SessionId> {
  if (scope.length === 0 || scope.length > SESSION_SEARCH_SCOPE_MAX_SESSIONS) {
    throw new RemoteError(
      'gateway/bad-request',
      `session search scope must name between 1 and ${String(SESSION_SEARCH_SCOPE_MAX_SESSIONS)} sessions`,
      {},
    )
  }
  return new Set(scope)
}

function updatedAt(header: SessionHeader, metadata: SessionListMetadata | undefined): number {
  return Math.max(header.createdAt, metadata?.lastPromptAt ?? 0)
}

function listFields(header: SessionHeader): {
  readonly parentSessionId?: SessionId
  readonly origin?: SessionOrigin
  readonly cwd?: string
} {
  return {
    ...(header.parentSession === undefined ? {} : { parentSessionId: header.parentSession }),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
  }
}
