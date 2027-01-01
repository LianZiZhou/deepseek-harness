/** Browser-safe request, result, and lifecycle vocabulary for the Session Remote service. */

import type {} from '@deepseek-ai/dsh-agent/types'
import type {
  ImageAttachmentLimits, ImageAttachmentRef, ImageMediaType,
} from '@deepseek-ai/dsh-attachment/types'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { LlmAttemptId, MessageId } from '@deepseek-ai/dsh-llm/types'
import type { TextBlock } from '@deepseek-ai/dsh-llm/types'
import type { SessionId, SessionOrigin, SessionSeq, SessionSeqCursor } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionMap, SessionProjectionSummaryExcluded, SessionProjectionSummaryValues } from '@deepseek-ai/dsh-session-projection/types'
import type { SessionSearchField, SessionSearchHighlightSpan, SessionSearchStreamFrame } from '@deepseek-ai/dsh-session-search/types'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

export type { SessionListMetadata } from '@deepseek-ai/dsh-session-query/types'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Eligible latest failed turn/end for an empty prompt, or null. */
    conversationContinuation: SessionSeq | null
    /**
     * Image-intake limits enforced by the Session prompt endpoint. Boot
     * constant, excluded from Session summary payloads: every Session shares
     * it, so a list row would repeat one host-wide fact.
     */
    imageLimits: SessionProjectionSummaryExcluded<ImageAttachmentLimits>
  }
}

/**
 * Summary wire values a Session-list row carries. A `sequenced` block carries
 * every summary key computed at its `asOfSeq`; a `cached` block carries the
 * values the persisted cache holds and may omit keys or trail the Session.
 * The block omits the keys whose unit declares `summary: false`. `kind` and `asOfSeq` are independent facts: `kind` says
 * which sequence space `asOfSeq` belongs to, and therefore how a client may
 * merge the block; `asOfSeq` is the producer's watermark in that space.
 */
export interface SessionProjectionHints {
  /**
   * `sequenced`: the Host's live registry produced the block for an attached
   * Session, so `asOfSeq` is comparable with baselines and frames of the same
   * connection. `cached`: a header-only listing viewed the block from the
   * persisted projection cache, so `asOfSeq` is the stored record's own
   * watermark and must not be compared with the connected Session's values.
   */
  readonly kind: 'cached' | 'sequenced'
  /** Watermark of the block in the sequence space named by `kind`. */
  readonly asOfSeq: number
  /** Provider-validated summary values present in the block; omitted keys remain unknown. */
  readonly values: Partial<SessionProjectionSummaryValues>
}

/** Complete projection values at an exact Session event cursor. */
export interface SessionProjectionBaseline {
  readonly asOfSeq: number
  /** Provider-validated values; omitted keys are absent capabilities at this cut. */
  readonly values: SessionProjectionValues
}

/** Typed known projections plus JSON-safe values contributed outside this compilation face. */
export type SessionProjectionValues = Partial<SessionProjectionMap>
  & Readonly<Record<string, SessionProjectionValue>>

/**
 * Browser-submitted prompt content; the Host promotes image bytes to durable
 * references. File parts carry the opaque receipt returned by a preceding
 * upload on the same Session; the receipt of an image upload enters the
 * message as that image.
 */
export type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'image'
    readonly mediaType: ImageMediaType
    readonly data: string
    readonly name?: string
  }
  | { readonly type: 'file'; readonly receiptId: Branded<'file-upload-receipt-id'> }

/** Complete model selection for one Session. */
export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** One client-requested mutation of a still-pending queue item. */
export type QueueAction =
  | {
    readonly kind: 'edit'
    /** Non-empty text-only replacement content. */
    readonly content: readonly TextBlock[]
  }
  | { readonly kind: 'remove' }
  | { readonly kind: 'steer' }

/** One Session list entry. */
export interface SessionSummary {
  /** Whether this Session currently owns a live Agent. */
  readonly agentAvailable: boolean
  /** Current for attached Sessions; otherwise the persistence format status when reported. */
  readonly formatStatus?: 'current' | 'migration-required'
  readonly sessionId: SessionId
  readonly updatedAt: number
  /** Unix milliseconds of the Session's creation, from its header; absent on Client-side placeholder rows. */
  readonly createdAt?: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentSessionId?: SessionId
  readonly origin?: SessionOrigin
  readonly cwd?: string
  readonly projections?: SessionProjectionHints
}

/** One ranked Session search hit with its strongest highlighted excerpt. */
export interface SessionSearchItem {
  readonly sessionId: SessionId
  /**
   * Latest title the search index holds for the Session, when it has one. A Session list that has not read the
   * Session's title yet can show this one.
   */
  readonly title?: string
  /** Field the excerpt comes from. */
  readonly field: SessionSearchField
  /** Bounded plain-text excerpt around the match. */
  readonly snippet: string
  /** Ascending, non-overlapping UTF-16 `[start, end)` intervals of `snippet` that matched. */
  readonly highlights: readonly SessionSearchHighlightSpan[]
}

/** Hits requested for the first page of a streamed Session search. */
export const SESSION_SEARCH_RESULT_LIMIT = 20

/** Maximum number of Sessions one search `sessionIds` scope may name. */
export const SESSION_SEARCH_SCOPE_MAX_SESSIONS = 1000

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A wait observation ended before a stopping state; the caller should reread. */
    'session/observation-ended': Record<string, never>
    /** No state arrived before the deadline; a timeout after a state returns its value instead. */
    'session/wait-timeout': Record<string, never>
    'session/model-unavailable': { readonly provider: string; readonly model: string }
    'session/conflict': {
      readonly sessionId: SessionId
      readonly requestedCwd: string
      readonly existingCwd?: string
    }
    'session/projections-unavailable': Record<string, never>
    'session/writer-held': { readonly sessionId: SessionId }
    'session/agent-busy': { readonly reason: string }
    'session/invalid-time-zone': { readonly value: string }
    'session/workspace-attach-failed': { readonly sessionId: SessionId; readonly workspaceId: string }
    'agent-preset/conflict': {
      readonly sessionId: SessionId
      readonly requestedPreset: string
    }
    'session/attachment-invalid': { readonly reason: string }
    'session/queue-item-not-found': { readonly itemId: MessageId }
    'session/steer-unavailable': { readonly itemId: MessageId }
    /** The edited message is not a human message on the current history, or the revision equals its text. */
    'session/edit-invalid': { readonly messageId: MessageId; readonly reason: 'not-found' | 'unchanged' | 'empty' }
    'session/title-invalid': { readonly sessionId: SessionId }
    'session/fork-unavailable': { readonly sessionId: SessionId }
    'session/resume-unavailable': { readonly sessionId: SessionId; readonly reason: string }
    'session/rewrite-invalid': { readonly sessionId: SessionId; readonly code: string; readonly seq?: number }
    'session/rewrite-conflict': { readonly sessionId: SessionId; readonly expectedCursor: number; readonly cursor: number }
    'session/rewrite-unavailable': { readonly sessionId: SessionId; readonly reason: string }
    'session/migration-required': { readonly sessionId: SessionId }
    'subagent/not-found': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
    }
    'subagent/catalog-diagnostic': {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
      readonly reason: 'corrupt' | 'unsupported' | 'unavailable'
    }
  }
}

/** Session-addressed request for the human-invocable skill catalog. */
export interface SkillListRequest {
  readonly sessionId: SessionId
}

/** One skill available to the Session's human-facing composer. */
export interface SkillEntry {
  /** Absolute SKILL.md path when supplied by a filesystem provider. */
  readonly path?: string
  /** Kebab-case identifier referenced as `/name`. */
  readonly name: string
  /** Short routing description. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Whether the same skill is also advertised to the model. */
  readonly modelInvocable: boolean
}

/** Human-invocable skills visible through one Session's composition. */
export interface SkillListValue {
  readonly skills: readonly SkillEntry[]
}

/** Session list request. */
export interface SessionListRequest {
  readonly cursor?: string
}

/** Session list response value. */
export interface SessionListValue {
  readonly items: readonly SessionSummary[]
}

/** Which archived Sessions a streamed search returns. */
export type SessionSearchArchived = 'exclude' | 'include' | 'only'

/** Streamed Session search request. */
export interface SessionSearchStreamRequest {
  /** Search text; surrounding whitespace is ignored. */
  readonly query: string
  /** Whether archived Sessions are left out, included, or the only results. Defaults to `exclude`. */
  readonly archived?: SessionSearchArchived
  /** Request the larger bounded result window after the initial page. */
  readonly expanded?: boolean
  /** Skip previously delivered matches when fetching another bounded page. */
  readonly seen?: readonly SessionId[]
  /** Follow an existing query without starting a new discovery sweep. */
  readonly continuation?: boolean
  /**
   * Restrict the search to these Sessions, such as one Workspace's Sessions; between 1 and
   * {@link SESSION_SEARCH_SCOPE_MAX_SESSIONS} ids. A page of a scoped search is as large as the scope, up to the
   * provider's maximum; request the rest with `seen`.
   */
  readonly sessionIds?: readonly SessionId[]
}

/** One frame of a streamed Session search. */
export type SessionSearchFrame =
  | {
    readonly type: 'matches'
    /** Newly ranked hits, best first, continuing the order of earlier batches. */
    readonly items: readonly SessionSearchItem[]
  }
  | {
    readonly type: 'done'
    /** Whether more Sessions matched than the result bound. */
    readonly hasMore: boolean
    /** Whether this deployment has a full-text index; `false` sends no matches and is not an error. */
    readonly available: boolean
    /**
     * Whether the search covered every stored Session; `false` while some stored history is not indexed, such as during
     * the build or while archived history awaits restoration.
     */
    readonly complete: boolean
    /** Index coverage state while `complete` is `false`; store-wide counts stay on the Host. */
    readonly progress?: Pick<NonNullable<Extract<SessionSearchStreamFrame, { type: 'done' }>['progress']>, 'state'>
  }

/** Request for a Session for a new conversation. */
export interface SessionCreateRequest {
  /** Workspace the Session joins; exclusive with `cwd`. */
  readonly workspaceId?: WorkspaceId
  /** Directory the Session owns when no Workspace is named. */
  readonly cwd?: string
  /** Blank Session to reuse while it is reusable, or the identity of a new Session when none is stored under it. */
  readonly sessionId?: SessionId
  /** Preset the Session runs, replacing a reused Session's recorded preset; the registry chooses one when omitted. */
  readonly agentPreset?: string
}

/** Session creation response value. */
export interface SessionCreateValue {
  /** The created or reused Session, which may differ from the requested `sessionId`. */
  readonly sessionId: SessionId
  /** Preset the Session runs, when the deployment composes a preset roster. */
  readonly agentPreset?: string
}

/** Session model-selection request. */
export interface SessionSelectModelRequest extends ModelSelection {
  readonly sessionId: SessionId
  /** 省略或为 true 时在后台更新默认模型；false 只记录本会话的选择。 */
  readonly saveDefault?: boolean
}

/** Accepted model selection after Host resolution. */
export interface SessionSelectModelValue {
  readonly selected: ModelSelection
}

/** Session rename request. */
export interface SessionRenameRequest {
  readonly sessionId: SessionId
  readonly title: string
}

/** Normalized title and the durable event position that committed it. */
export interface SessionRenameValue {
  readonly title: string
  readonly seq: number
}

/** Session fork request. */
export interface SessionForkRequest {
  readonly sessionId: SessionId
  /** Exact inclusive source event seq; omission selects the latest completed-turn prefix. */
  readonly atSeq?: number
  /** False asks the Host to check for required migration before forking. Defaults to true. */
  readonly allowMigration?: boolean
  /** `balanced` moves `atSeq` to the nearest cut without unanswered tool calls; omission keeps it exact. */
  readonly snap?: 'balanced'
}

/** Identity of a newly forked Session. */
export interface SessionForkValue {
  readonly sessionId: SessionId
}

/**
 * One block of edited message content. `keep` reuses block `index` of the
 * original message unchanged, which is how images, files, and tool changes
 * survive an edit; new content may only be text, reasoning, or tool calls.
 */
export type SessionEditBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'reasoning'; readonly text: string }
  | { readonly type: 'tool-call'; readonly id: string; readonly name: string; readonly arguments: string }
  | { readonly type: 'keep'; readonly index: number }

/**
 * A message an `insert` edit adds. A system message holds only text blocks and
 * adds no system-prompt section. An assistant message carries one result for
 * each of its tool calls; a tool message answers an unanswered call of the step
 * it lands in.
 */
export type SessionEditInsert =
  | { readonly role: 'user'; readonly content: readonly SessionEditBlock[] }
  | { readonly role: 'system'; readonly content: readonly SessionEditBlock[] }
  | {
    readonly role: 'assistant'
    readonly content: readonly SessionEditBlock[]
    readonly results?: readonly { readonly callId: string; readonly content: readonly SessionEditBlock[]; readonly isError?: boolean }[]
  }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: readonly SessionEditBlock[]; readonly isError?: boolean }

/** One edit addressed by the seqs of the log the client read. */
export type SessionEdit =
  | {
    /** Replace the content of one message event, keeping its identity and role. */
    readonly kind: 'replace-content'
    readonly seq: number
    readonly content: readonly SessionEditBlock[]
    /** New failure flag of an edited tool result; omission keeps the original. */
    readonly isError?: boolean
  }
  /** Remove one user, developer, assistant, or tool-result message, or one appended system message other than the first. */
  | { readonly kind: 'delete'; readonly seq: number }
  /** Add a user message after `afterSeq`; `keep` blocks are not accepted here. */
  | { readonly kind: 'insert-user'; readonly afterSeq: number; readonly content: readonly SessionEditBlock[] }
  /**
   * Add a message of any editable role after `afterSeq`; `keep` blocks are not
   * accepted here. An assistant message opens its own model step, so inside a
   * step it may only follow the step's last message.
   */
  | { readonly kind: 'insert'; readonly afterSeq: number; readonly message: SessionEditInsert }
  /**
   * Place one user, developer, assistant, tool-result, or appended non-first
   * system message immediately before or after another message; an assistant
   * message or tool result stays next to a message of its own step.
   */
  | { readonly kind: 'move'; readonly seq: number; readonly targetSeq: number; readonly placement: 'before' | 'after' }

/**
 * Destructive in-place rewrite of one Session log: events after `throughSeq`
 * are discarded and `edits` apply to the kept prefix under the same Session id.
 */
export interface SessionRewriteRequest {
  readonly sessionId: SessionId
  /** Last seq the client read; a different current last seq rejects with `session/rewrite-conflict`. */
  readonly expectedCursor: number
  /** Inclusive seq of the last kept event. */
  readonly throughSeq: number
  readonly edits: readonly SessionEdit[]
  /** Cancel a running turn first instead of rejecting with `session/agent-busy`. */
  readonly interrupt?: boolean
  /** Start a turn from the rewritten history once the Session is live again. */
  readonly resume?: boolean
}

/** Result of one committed rewrite. */
export interface SessionRewriteValue {
  readonly sessionId: SessionId
  /** Last seq of the rewritten log, including restart closers. */
  readonly cursor: number
}

/** Request for the model context of one Session. */
export interface SessionContextRequest {
  readonly sessionId: SessionId
}

/** One message of the derived model history, paired with the event that produced it. */
export interface SessionContextMessage {
  /** Seq of the producing event; the address edits use. */
  readonly seq: number
  /** Type of the producing event. */
  readonly event: string
  /** Append time of the producing event, in Unix epoch milliseconds. */
  readonly time: number
  readonly role: 'system' | 'developer' | 'user' | 'assistant' | 'tool'
  /**
   * `kind` of the message's producer source, such as `user`, `model`, `tool`,
   * or a plugin kind like `subagent-settled`. The kind set is merge-extensible,
   * so readers fall through kinds they do not know.
   */
  readonly sourceKind: string
  /**
   * Author of the message within its subagent tree: `subagent` when a subagent
   * Session wrote it, `main` for the tree's main agent or a Session outside any
   * tree. A message relayed from another Session (an Agent message, a settled
   * child, a Team delivery) takes its sender's origin; absent when the sender's
   * Session header can no longer be read.
   */
  readonly origin?: 'main' | 'subagent'
  /** Content blocks exactly as the model receives them. */
  readonly content: JsonValue
  /** Call answered by a tool message; absent on other roles. */
  readonly toolCallId?: string
  /** Whether a tool message reports a failed call; absent on other roles. */
  readonly isError?: boolean
  /** A plugin message projection changed this message from its producing event. */
  readonly projected?: true
}

/**
 * The model context of one Session at `cursor`: the derived history the next
 * request sends, the latest logged request header, and, when a system prompt
 * service is composed, the system prompt and tools the next step assembles.
 * Provider adapters still map this logical request to their wire format.
 */
export interface SessionContextValue {
  /** Last seq of the log this snapshot reads; pass it as a rewrite's `expectedCursor`. */
  readonly cursor: number
  /** Product classification of the read Session from its header; absent for an ordinary Session. */
  readonly origin?: SessionOrigin
  readonly messages: readonly SessionContextMessage[]
  /** Latest logged request header: call configuration, adapter defaults, and tool schemas. */
  readonly request?: JsonValue
  /** Side-effect-free assembly of the next step's system prompt and tools. */
  readonly next?: { readonly systemPrompt: string; readonly tools: JsonValue }
}

/** Session prompt request. */
export interface SessionPromptRequest {
  /** Client-minted identity persisted on the accepted inbox input, including empty continuation. */
  readonly requestId: SessionRequestId
  readonly sessionId: SessionId
  readonly mode: 'queue' | 'steer'
  /** Non-whitespace text or attachments; an empty array continues an eligible failed idle Session. */
  readonly content: readonly PromptContentPart[]
  readonly clientTimeZone?: string
}

/** Receipt after one prompt enters the target Agent inbox or direct step admission. */
export interface SessionPromptValue {
  readonly accepted: true
  /** True when the prompt bypassed the pending queue directly into step admission. */
  readonly admitted?: boolean
}

/** Durable image read request. */
export interface SessionAttachmentRequest {
  /** Gateway permission scope only; neither Session existence nor its image references are checked. */
  readonly sessionId: SessionId
  readonly attachment: ImageAttachmentRef
}

/** Durable image read response value. */
export interface SessionAttachmentValue {
  /** Verified image reference with the supplied `name`, `originalDimensions`, and `coordinateSpace` unchanged. */
  readonly attachment: ImageAttachmentRef
  readonly data: string
}

/** Pending queue mutation request. */
export interface SessionUpdateQueueRequest {
  readonly sessionId: SessionId
  readonly itemId: MessageId
  readonly action: QueueAction
}

/** Receipt after one pending queue mutation commits. */
export interface SessionUpdateQueueValue {
  readonly accepted: true
}

/**
 * Revision of one already-sent human message. The Host keeps the original
 * message in history and injects a `message-edit` notice that tells the model
 * when the message changed and how.
 */
export interface SessionEditMessageRequest {
  readonly sessionId: SessionId
  /** Durable identity of a human message on the Session's current history. */
  readonly messageId: MessageId
  /** Complete revised text; it replaces the message's text blocks and keeps its attachments. */
  readonly text: string
}

/** Receipt after the revision notice enters the Agent inbox as steering. */
export interface SessionEditMessageValue {
  readonly accepted: true
}

/** Idle-queue resume request: wakes the Agent to consume existing pending inbox work in order. */
export interface SessionResumeQueueRequest {
  readonly sessionId: SessionId
}

/** Receipt after resuming an idle Agent's pending queue. */
export interface SessionResumeQueueValue {
  readonly accepted: true
}

/** Active-turn cancellation request. */
export interface SessionCancelRequest {
  readonly sessionId: SessionId
}

/** Receipt after cancellation is admitted to the live Agent. */
export interface SessionCancelValue {
  readonly accepted: true
}

/** Request to resume the work a Session's last turn left unfinished. */
export interface SessionResumeRequest {
  readonly sessionId: SessionId
}

/** Receipt after the resumed turn is admitted to the Agent. */
export interface SessionResumeValue {
  readonly accepted: true
}
/** Client-minted prompt identity used to reconcile optimistic and durable messages. */
export type SessionRequestId = Branded<'session-request-id'>

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /**
     * Browser prompt correlation, optional Host-validated time zone, and the
     * caller that submitted the prompt. `principal` is written only for a
     * caller other than the owner, so an absent `principal` means the owner.
     */
    'user-rpc': { kind: 'user'; rpcId: SessionRequestId; clientTimeZone?: string; principal?: Principal }
    /** Empty retry user message with browser prompt correlation and caller metadata. */
    'retry-rpc': { kind: 'retry'; rpcId: SessionRequestId; clientTimeZone?: string; principal?: Principal }
  }
}

/** Durable identity selecting an ordinary Session or one direct subagent child. */
export type SessionAddress =
  | { readonly kind: 'session'; readonly sessionId: SessionId }
  | {
    readonly kind: 'subagent'
    readonly parentSessionId: SessionId
    readonly childSessionId: SessionId
    readonly mode: 'one-shot' | 'continuable' | 'unknown'
  }

/** 只供载入期间临时展示的最近回复，不表示会话已打开。 */
export interface SessionPreview {
  readonly createdAt: number
  readonly text: string
}

/** One non-activating Session projection read. */
export interface SessionProjectionsRequest {
  readonly sessionId: SessionId
}

/** Exact projections carry their event cut; required migration returns sequence-free cache hints. Null means absent. */
export type SessionProjectionsValue =
  | (SessionProjectionBaseline & { readonly kind: 'sequenced' })
  | { readonly kind: 'migration-required'; readonly values: SessionProjectionValues }
  | null

/** One raw Session event in the Remote journal. */
export interface SessionEventEntry {
  readonly type: 'event'
  readonly event: SessionWireEvent
}

/** Current logical Session metadata carried on the browser wire. */
export interface SessionWireHeader {
  readonly version: number
  readonly id: SessionId
  readonly createdAt: number
  readonly cwd?: string
  readonly parentSession?: SessionId
  /** Whether the Session contains a fork-inherited prefix. */
  readonly isSeeded: boolean
  readonly origin?: SessionOrigin
  readonly delegationDepth?: number
  readonly agentPreset?: string
}

/** Browser wire surface operation; replacement endpoints are earlier event seqs in surface order. */
export type SessionWireSurfaceOp =
  | 'append'
  | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number }

/** One history-page record with compact Assistant streams embedded inside events. */
export type SessionHistoryRecord = SessionEventEntry

/**
 * Exact Session event envelope accepted by the Client journal adapter.
 * Surface events require surfaceOp; only non-Assistant surface events may cite earlier sources.
 * Durable readers own recognition of merge-extensible event names.
 */
export interface SessionWireEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: JsonValue
  readonly ignorable?: true
  /** Earlier sources on current surface events; opaque JSON on unknown ignorable events. */
  readonly sourceEventSeqs?: JsonValue
  /** Canonical placement on current surface events; opaque JSON on unknown ignorable events. */
  readonly surfaceOp?: JsonValue
}

/** One message-aligned backwards-history request. */
export interface SessionPageRequest {
  readonly address: SessionAddress
  /**
   * Inclusive log cut; omission selects the observed log end. A follow opening
   * reports the cut it covered so a caller can pin the same point.
   */
  readonly throughSeq?: number
  readonly beforeSeq?: number
  readonly maxMessages?: number
  /** Stop at a Turn start after both minima, unless maxMessages or history exhaustion wins. */
  readonly turnWindow?: {
    /** Minimum append-origin user/assistant messages; must not exceed maxMessages. */
    readonly minMessages: number
    /** Minimum Turn starts crossed, including the partial Turn at beforeSeq. */
    readonly minTurns: number
    /** 软上限：保留最新消息及其来源，即使单个消息组已经超限。 */
    readonly maxEvents?: number
    /** 按事件 JSON 的 UTF-8 字节数计量，不含传输封装。 */
    readonly maxBytes?: number
  }
}

/** One live event request for a durable Session address. */
export interface SessionFollowRequest extends Pick<SessionPageRequest, 'maxMessages' | 'turnWindow'> {
  readonly address: SessionAddress
  /** Request background activation; omission leaves the read passive. */
  readonly activate?: boolean
  /** Include process-local assistant presentation frames for the Web client. */
  readonly assistantStream?: true
}

/** One active assistant attempt in a reconnect opening snapshot. */
export interface SessionAssistantStreamAttempt {
  readonly attemptId: LlmAttemptId
  /** Last durable Session seq observed when this attempt started. */
  readonly startedAfterSeq: SessionSeqCursor
  readonly turn: number
  readonly step: number
  /** Dense position expected for the next live chunk frame. */
  readonly nextIndex: number
  /** Compact detached stream accumulated at this opening revision. */
  readonly stream: readonly JsonValue[]
}

/** Complete process-local assistant state at one follow opening. */
export interface SessionAssistantStreamBaseline {
  readonly revision: number
  readonly activeAttempt?: SessionAssistantStreamAttempt
}

/** Browser wire form of one process-local assistant frame. */
export type SessionAssistantStreamFrame =
  | {
    readonly type: 'start'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly startedAfterSeq: SessionSeqCursor
    readonly turn: number
    readonly step: number
  }
  | {
    readonly type: 'chunk'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    readonly index: number
    readonly time: number
    readonly chunk: JsonValue
  }
  | {
    readonly type: 'end'
    readonly attemptId: LlmAttemptId
    readonly revision: number
    /** Number of chunk frames represented by this terminal marker. */
    readonly index: number
    readonly outcome:
      | {
        readonly kind: 'committed'
        readonly eventType: 'assistant/message' | 'assistant/attempt'
        readonly seq: number
      }
      | { readonly kind: 'abandoned' }
  }

/** One contiguous backwards page of a Session log. */
export interface SessionPage {
  readonly records: readonly SessionHistoryRecord[]
  readonly hasMore: boolean
}

/** Complete opening window followed by ordered durable events and opted-in assistant frames. */
export type SessionFollowFrame =
  | {
    readonly type: 'snapshot'
    readonly header: SessionWireHeader
    readonly cursor: number
    readonly records: readonly SessionHistoryRecord[]
    readonly hasMore: boolean
    readonly projections: SessionProjectionBaseline
    readonly assistantStream?: SessionAssistantStreamBaseline
  }
  | SessionEventEntry
  | { readonly type: 'assistant-stream'; readonly frame: SessionAssistantStreamFrame }

/** Complete live control baseline emitted once per control stream generation. */
export interface SessionControlBaseline {
  readonly projections: Readonly<Record<SessionId, SessionProjectionBaseline>>
}

/**
 * Projection changes published for one driven Session event: the Host emits one
 * update per driven event that publishes at least one client-visible view; a
 * batch append publishes only at the log's end, carrying the batch's final values.
 */
export interface SessionProjectionUpdate {
  readonly sessionId: SessionId
  /** Seq of the driven event: the log watermark every listed value reflects through. */
  readonly seq: number
  /**
   * One entry per client-visible key whose view the event published, in
   * registration order without duplicate keys, with the key's new value as
   * `val`: a key appears when its view changed by `Object.is` since the prior
   * publication, or when the unit is compared for the first time. A key absent
   * from `changes` is unchanged; unlike a baseline, absence does not mean an
   * absent capability.
   */
  readonly changes: readonly { readonly key: string; readonly val: SessionProjectionValue }[]
}

/** Host-wide live state stream. Each generation starts with exactly one baseline. */
export type SessionControlFrame =
  | { readonly type: 'baseline'; readonly value: SessionControlBaseline }
  | ({ readonly type: 'projection' } & SessionProjectionUpdate)

/** One pending live-Agent inbox item, preserving placement and content order. */
export interface SessionQueuedItem {
  readonly id: MessageId
  readonly placement: 'queued' | 'steering' | 'context'
  readonly rpcId?: SessionRequestId
  readonly content: readonly JsonValue[]
}

/** State-owned classification of pending forwarded Remote events. */
export type SessionPendingInput = 'approval' | 'question' | 'other'

/** Passive Session state; a missing live Agent has no readable queue. */
export interface SessionState {
  readonly cursor: number
  readonly active: boolean
  readonly running: boolean
  readonly queue: readonly SessionQueuedItem[] | null
  /**
   * Pending Remote requests sampled when this state was read. A pending change alone does not
   * trigger `observeState`; `wait` refreshes on its own interval.
   */
  readonly pendingInput: readonly SessionPendingInput[]
}

/** Session identity for a passive state read or subscription. */
export interface SessionStateRequest {
  readonly sessionId: SessionId
}

/** Wait bounds and assistant output window; timeout omission uses the fixed 30-second default. */
export interface SessionWaitRequest extends SessionStateRequest {
  readonly timeoutMs?: number
  /** Exclusive output cursor; omission includes all available assistant records. */
  readonly afterSeq?: number
  /** Positive assistant-record limit; omission uses the history message budget. */
  readonly maxMessages?: number
}

/** Assistant messages after afterSeq through the stopping state's cursor, newest first. */
export interface SessionWaitOutput {
  readonly records: readonly SessionHistoryRecord[]
  /** More eligible assistant messages exist in the selected interval. */
  readonly truncated: boolean
}

/** A stopping condition, the last complete passive state and its bounded assistant output. */
export interface SessionWaitValue {
  readonly reason: 'idle' | 'input-required' | 'timeout'
  readonly state: SessionState
  readonly output: SessionWaitOutput
}

/**
 * One `session.events` page with its inclusive cut:
 * the supplied `throughSeq`, otherwise the log end it was read at.
 */
export interface SessionEventsPage extends SessionPage {
  readonly cursor: number
}

/** Address for a passive event subscription. */
export interface SessionObserveEventRequest {
  readonly address: SessionAddress
}

/** Readiness confirms subscription only; event continuity starts with the first delivered event. */
export type SessionEventFrame =
  | { readonly type: 'ready' }
  | SessionEventEntry

/** Projection changes published for one driven event of the observed Session. */
export type SessionProjectionChange = { readonly type: 'projection' } & Omit<SessionProjectionUpdate, 'sessionId'>

/** Subscription readiness without a baseline, followed by one change frame per driven event. */
export type SessionProjectionFrame =
  | { readonly type: 'ready' }
  | SessionProjectionChange

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A Session became visible, its Agent was created or disposed, or it left the
     * Host registry while storage still holds it, which lists it as a cold row.
     * Consumers upsert the summary and replace its current running and availability state.
     * @mode emit
     * @param summary - current list row for the Session.
     */
    'api-session/added'(summary: SessionSummary): void
    /**
     * A Session is gone for clients: its stored history was permanently deleted
     * or moved to the trash, or it left the Host registry without a listable stored record.
     * Clients drop the row in every case, including a durable subagent row.
     * @mode emit
     * @param sessionId - removed Session identity.
     */
    'api-session/removed'(sessionId: SessionId): void
    /**
     * A Session log was replaced in place; every held event, cursor, and projection value for it is stale.
     * @mode emit
     * @param sessionId - rewritten Session identity.
     */
    'api-session/rewritten'(sessionId: SessionId): void
    /**
     * One Agent changed running state.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param running - whether the Agent is running.
     */
    'api-session/status'(sessionId: SessionId, running: boolean): void
    /**
     * One user-authored durable message advanced Session list activity.
     * @mode emit
     * @param sessionId - addressed Session identity.
     * @param updatedAt - durable message time used for list ordering.
     */
    'api-session/activity'(sessionId: SessionId, updatedAt: number): void
    /**
     * One Agent failed outside a durable turn position.
     * @mode emit
     * @param sessionId - Agent and Session identity.
     * @param message - user-safe failure chain.
     */
    'api-session/error'(sessionId: SessionId, message: string): void
  }
}

/** JSON-compatible projection value accepted by list consumers. */
export type SessionProjectionValue = JsonValue
