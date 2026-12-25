/**
 * Surface retention selection and the shared log-recorded compaction
 * transaction for automatic open-turn and manual idle-session compaction.
 *
 * @module @deepseek-ai/dsh-compaction-basic/region
 */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction/types'
import {
  ManualCompactionError,
  compactCheckpointSource,
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import type {
  CompactionProgressUpdate, CompactionRecord, CompactionRequestReason, CompactionResult, CompactionRunTrigger,
} from '@deepseek-ai/dsh-compaction'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, createUserMessage, errorChain, freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, Message, ToolResultMessage, UserMessage } from '@deepseek-ai/dsh-llm'
import type { TokenMeasurement, TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import { SessionSeq, type EpochHeader, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { recordText } from './record.ts'
import { estimateScale, scaledTotal } from './pressure-room.ts'
import { recentMessages } from './recent-messages.ts'
import type { FileText, RecentMessages } from './recent-messages.ts'
import { frameSummary, OMISSION_NOTE, OMISSION_NOTE_TOKENS, SummaryTooLargeError } from './summarizer.ts'
import type { SummarizationInput, SummaryResult } from './summarizer.ts'
import type { ToolResultLimits } from './types.ts'
import { checkpointSummary, fitUserMessages, surfaceEvent, userMessages } from './user-messages.ts'

type WithoutId<Update> = Update extends unknown ? Omit<Update, 'compactionId'> : never

/** One step of a transaction, before the transaction adds its identity. */
export type RegionProgress = WithoutId<CompactionProgressUpdate>

interface RegionDependencies {
  readonly meter: TokenMeter
  readonly fileText: FileText
  /** Produce one summary; `report` receives its requests and response chunks while they happen. */
  summarize(
    input: SummarizationInput,
    agent: Agent,
    reason: CompactionRequestReason,
    report: (update: RegionProgress) => void,
    signal?: AbortSignal,
  ): Promise<SummaryResult>
  /** Announce one step of the transaction; must not throw. */
  progress(update: CompactionProgressUpdate): void
  recover(error: unknown, agent: Agent, sourceEventSeqs: readonly SessionSeq[], signal?: AbortSignal): boolean
  /** Cut the middle of one tool result's text; `null` when it is within `limits` or no pruner is installed. */
  shorten(content: readonly ContentBlock[], limits: ToolResultLimits): ContentBlock[] | null
  /**
   * Save the replaced messages for the model to look up; `undefined` without storage or after a reported failure.
   * Rejects once `signal` aborts.
   */
  saveRecord(compactionId: CompactionId, render: () => string, signal?: AbortSignal): Promise<CompactionRecord | undefined>
}

/** One validated inclusive span of current surface positions. */
interface SurfaceSelection {
  readonly start: SessionSeq
  readonly end: SessionSeq
  readonly startIdx: number
  readonly endIdx: number
  readonly shadowedSeqs: readonly SessionSeq[]
}

/** A selection with its priced snapshot and the replay input built from it. */
interface PreparedCompaction extends SurfaceSelection {
  readonly measurement: TokenMeasurement
  readonly selectedNodes: TokenMeasurement['nodes']
  readonly shadowedTokenCount: number
  /** Route-priced total of the selected span; the shrink comparison's unit. */
  readonly shadowedRouteTokenCount: number
  /** Selected nodes left out of the summary request; the replacement still covers them. */
  readonly omittedSeqs: readonly SessionSeq[]
  /** Budgets under which at least one tool result in `input` was cut. */
  readonly toolResultLimits?: ToolResultLimits
  /** Selected nodes the summary request carries, in surface order. */
  readonly inputSeqs: readonly SessionSeq[]
  /** Price of each selected node as the request carries it; a cut tool result costs less than its node. */
  readonly nodeTokens: readonly number[]
  /** Tool schemas and system head, which every request of this compaction carries. */
  readonly fixedTokens: number
  /** Provider tokens per estimated token, at least `1`; fixed by the first request. */
  readonly inputScale: number
  readonly input: SummarizationInput
}

type SummarizedCompaction = PreparedCompaction & SummaryResult & {
  readonly checkpointMessage: UserMessage
  /** Price of `checkpointMessage`; it holds text only, so the price is the same on every route. */
  readonly checkpointTokens: number
  /** Saved copies the checkpoint names, oldest part first. */
  readonly records: readonly CompactionRecord[]
}

/** Size of the next model request before a transaction, and the part its checkpoint replaces. */
interface RequestSize {
  readonly contextTokens: number
  readonly shadowedTokens: number
}

interface CompactionTransactionOptions {
  /** `current-turn` derives a numbered owner; `null` writes a standalone bracket. */
  readonly owner: 'current-turn' | null
  /** Surface relationship that must survive asynchronous summarization. */
  readonly stability: 'whole-surface' | 'selected-span'
  /** Why the transaction runs. */
  readonly trigger: CompactionRunTrigger
  /**
   * Envelope of the next model request when it differs from the latest logged one. It prices only the sizes that
   * progress and the log report.
   */
  readonly nextHeader?: EpochHeader
  /** Context window of the model that receives the next request, when known. */
  readonly contextWindow?: number
  /** Request size at which that model compacts automatically, when known. */
  readonly thresholdTokens?: number
  /** Optional durability checkpoint after a successfully closed bracket. */
  readonly flush?: () => Promise<void>
  /** Manual command that initiated this transaction, when present. */
  readonly sourceCommandId?: CommandId
  /** Most tokens of recent dialogue the checkpoint may quote; `0` quotes none. */
  readonly quoteTokens: number
  /** Most tokens of earlier user messages the checkpoint may repeat; `0` repeats none. */
  readonly userMessageTokens: number
  /** Whether that quote precedes the summary instead of following it. */
  readonly quoteBeforeSummary: boolean
  /** Whether that quote records tool calls whose result is an error. */
  readonly includeFailedToolCalls: boolean
  /** Tools whose result is the user's own answer. */
  readonly userReplyTools: readonly string[]
  /**
   * Checkpoint price at which the next request is compacted again, when a threshold applies. A checkpoint that
   * takes more than half of it repeats fewer messages.
   */
  readonly checkpointLimitTokens?: number
  /** Most times one summary step may drop its oldest messages after an input rejection; `0` never drops. */
  readonly maxSummaryOmissions: number
  /** Budgets for long tool arguments and results in the quote, and for the one resend that cuts long tool results in the request. */
  readonly toolResultLimits: ToolResultLimits
}

interface CompactionEntryState {
  readonly openTurn: number | null
  readonly unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined
  readonly latestEndSeedSeq: SessionSeq | undefined
}

/**
 * Rejects a summary whose replacement boundaries are no longer the ones it was
 * built from, distinguished from summarizer and shrink failures so a manual
 * caller can report the two causes differently.
 */
class SurfaceChangedError extends Error {}

/** Whether the summary may still replace the span it was built from. */
type StabilityCheck = (
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
) => void

/** Failure captured after `compaction/start` has committed. */
interface TransactionFailure {
  readonly error: unknown
  readonly stage: 'summary' | 'commit'
}

/**
 * The `system/message` holding surface node 0, or `undefined` when another
 * message-producing event starts the surface.
 * @param session - session supplying the log behind the current surface.
 * @param headSeq - seq at surface node 0 of a non-empty surface.
 * @returns the system head event, or `undefined` without one.
 */
function systemHead(session: Session, headSeq: SessionSeq): SessionEvent<'system/message'> | undefined {
  const head = surfaceEvent(session, headSeq)
  return head.type === 'system/message' ? head : undefined
}

/**
 * Whether the event is an assistant message the model request carries. A step
 * that stops at its output cap before any content leaves one the request omits;
 * that message answers no input and reads no tool result.
 */
function isAssistantReply(session: Session, event: SessionEvent): boolean {
  return event.type === 'assistant/message' && session.deriveEventMessage(event) !== null
}

/**
 * Index of the assistant message whose tool results no later assistant message
 * has read, or `undefined` when the surface does not end in such a step. A step
 * with a tool call still lacking its result does not count.
 */
function unreadStepIndex(session: Session, surfaceNodes: readonly SessionSeq[]): number | undefined {
  const assistantIdx = surfaceNodes.findLastIndex(seq => isAssistantReply(session, surfaceEvent(session, seq)))
  const resultIdx = surfaceNodes.findLastIndex(seq => surfaceEvent(session, seq).type === 'tool/result')
  if (assistantIdx < 0 || resultIdx < assistantIdx) return undefined
  // oxlint-disable-next-line typescript/no-non-null-assertion
  return toolPairingBalancedAfter(session, surfaceNodes[resultIdx]!) ? assistantIdx : undefined
}

/** Inclusive positional range of surface nodes with its route-priced tokens. */
export interface CompactableRange {
  readonly start: SessionSeq
  readonly end: SessionSeq
  readonly tokens: number
}

/**
 * Price a range chosen earlier on the current surface.
 * @param measurement - unified surface measurement from the conversation meter.
 * @param start - inclusive first surface-node seq.
 * @param end - inclusive last surface-node seq.
 * @returns the range, or `null` when either node left the surface.
 */
export function priceRange(measurement: TokenMeasurement, start: SessionSeq, end: SessionSeq): CompactableRange | null {
  const startIdx = measurement.nodes.findIndex(node => node.seq === start)
  const endIdx = measurement.nodes.findIndex(node => node.seq === end)
  if (startIdx < 0 || endIdx < startIdx) return null
  const tokens = measurement.nodes.slice(startIdx, endIdx + 1).reduce((total, node) => total + node.tokens, 0)
  return { start, end, tokens }
}

/**
 * Resolve the answered history: the range from the first non-system surface
 * node through the last assistant message and its tool results, never
 * splitting an assistant tool-call/result pair. Later nodes are input no
 * response has answered yet and stay behind the checkpoint; an assistant
 * message the model request omits is no response. With `keepUnread`,
 * tool results that no assistant message has followed stay behind it too,
 * together with the assistant message that called them: the range ends at the
 * node before that message, or, when that node is a compaction checkpoint, at
 * the last assistant message or tool result before it. A positive
 * `retainTokens` keeps the newest surface nodes, whole, until their route
 * price reaches it; when those reach past the unread results, the range ends
 * at the last assistant message or tool result before them. A
 * `system/message` at surface node 0 is never inside the range; without one
 * the range starts at node 0.
 * @param session - session supplying authoritative current surface positions.
 * @param measurement - unified pressure and surface measurement from the conversation meter.
 * @param retainTokens - route-priced tokens of the newest nodes to keep as messages; `0` keeps none.
 * @param keepUnread - whether tool results no assistant message has followed stay behind the range.
 * @returns the inclusive positional seq range to compact with its route-priced
 *   tokens, or `null` when the surface holds no answered history.
 */
export function selectCompactableRange(
  session: Session,
  measurement: TokenMeasurement,
  retainTokens: number,
  keepUnread: boolean,
): CompactableRange | null {
  const pricedNodes = measurement.nodes
  if (pricedNodes.length === 0) return null

  const surfaceNodes = session.surface.nodes
  if (surfaceNodes.length !== pricedNodes.length
    || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)) {
    throw new Error('compaction: token-meter surface does not match the current session surface')
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const firstIdx = systemHead(session, surfaceNodes[0]!) === undefined ? 0 : 1

  const unreadIdx = keepUnread ? unreadStepIndex(session, surfaceNodes) : undefined
  let keepFromIdx = surfaceNodes.length
  let retained = 0
  while (keepFromIdx > firstIdx && (keepFromIdx > (unreadIdx ?? surfaceNodes.length) || retained < retainTokens)) {
    keepFromIdx -= 1
    // oxlint-disable-next-line typescript/no-non-null-assertion
    retained += pricedNodes[keepFromIdx]!.tokens
  }
  while (keepFromIdx > firstIdx) {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const seq = surfaceNodes[keepFromIdx - 1]!
    const event = surfaceEvent(session, seq)
    // The unread step's assistant message has answered the node before it, whatever its
    // type. A checkpoint there holds nothing a new summary could add to.
    const answered = isAssistantReply(session, event) || event.type === 'tool/result'
      || (keepFromIdx === unreadIdx && !(event.type === 'user/message' && isCompactCheckpointSource(event.data.source)))
    if (answered && toolPairingBalancedAfter(session, seq)) break
    keepFromIdx -= 1
  }
  if (keepFromIdx <= firstIdx) return null

  // oxlint-disable-next-line typescript/no-non-null-assertion
  const first = surfaceNodes[firstIdx]!
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const cutoff = surfaceNodes[keepFromIdx - 1]!
  const tokens = pricedNodes.slice(firstIdx, keepFromIdx).reduce((total, node) => total + node.tokens, 0)
  return { start: first, end: cutoff, tokens }
}

/**
 * Run the single compaction transaction over one selected positional span.
 * Selection and validation are read-only. Idle/log validation and
 * `compaction/start` are synchronously adjacent, so the durable opening marker is
 * the compaction lock before summarization yields. Every later failure makes
 * exactly one `compaction/end` attempt; a failed close deliberately leaves the
 * unmatched start detectable.
 * @param dependencies - conversation meter and dynamically dispatched summarizer hook.
 * @param session - session whose surface is mutated.
 * @param start - inclusive first surface-node seq.
 * @param end - inclusive last surface-node seq.
 * @param agent - agent used by the summarizer.
 * @param options - bracket owner, stability rule, and optional durability checkpoint.
 * @param signal - optional summarization cancellation signal.
 * @returns the successful durable compaction result.
 */
export async function compactSurfaceRegion(
  dependencies: RegionDependencies,
  session: Session,
  start: SessionSeq,
  end: SessionSeq,
  agent: Agent,
  options: CompactionTransactionOptions,
  signal?: AbortSignal,
): Promise<CompactionResult> {
  if (options.owner === null) signal?.throwIfAborted()
  const selection = validateSurfaceRegion(session, start, end)
  const entryState = inspectCompactionEntryState(session)
  assertCompactionInactive(
    entryState.unmatchedCompactionStart,
    entryState.latestEndSeedSeq,
    'compaction',
  )

  let owner: number | null
  if (options.owner === null) {
    if (entryState.openTurn !== null) {
      throw new ManualCompactionError('busy', 'manual compaction: the session already has an open turn')
    }
    owner = null
  } else {
    if (entryState.openTurn === null) {
      throw new Error('compactRegion: no open turn — automatic compaction events must be enclosed in a turn')
    }
    owner = entryState.openTurn
  }

  const compactionId = brandString<CompactionId>(randomUUID())
  const lifecycle = {
    compactionId,
    ...options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId },
    turn: owner,
  }
  const startEvent = session.append('compaction/start', lifecycle)
  const report = (update: RegionProgress): void => { dependencies.progress({ compactionId, ...update }) }
  /** Set once progress reported the start; without it the transaction reports no end either. */
  let size: RequestSize | undefined
  /** Set before the commit and read only after it succeeded. */
  let contextTokensAfter = 0
  const assertStable: StabilityCheck = options.stability === 'whole-surface'
    ? assertWholeSurfaceUnchanged
    : assertSelectedSpanStable
  let failure: TransactionFailure | undefined
  let flushFailure: unknown
  let result: CompactionResult | undefined
  let closed = false
  let closing = false
  let stage: TransactionFailure['stage'] = 'summary'

  try {
    const measurement = dependencies.meter.measure(session)
    const priced = options.nextHeader === undefined ? measurement : dependencies.meter.measure(session, options.nextHeader)
    const scale = estimateScale(priced, options.nextHeader ?? session.requestHeader())
    size = requestSize(priced, selection, scale)
    report({
      kind: 'start',
      trigger: options.trigger,
      ...options.sourceCommandId === undefined ? {} : { sourceCommandId: options.sourceCommandId },
      ...size,
      shadowedItems: selection.shadowedSeqs.length,
      ...options.contextWindow === undefined ? {} : { contextWindow: options.contextWindow },
      ...options.thresholdTokens === undefined ? {} : { thresholdTokens: options.thresholdTokens },
    })
    const prepared = prepareCompaction(dependencies, session, selection, {}, measurement)
    const summarized = await summarizeCompaction(
      dependencies,
      prepared,
      agent,
      compactionId,
      options,
      assertStable,
      report,
      signal,
    )
    if (options.owner === null) signal?.throwIfAborted()
    assertStable(dependencies, session, summarized)
    stage = 'commit'
    report({ kind: 'commit' })
    contextTokensAfter = Math.max(0, size.contextTokens - size.shadowedTokens + Math.round(scale * summarized.checkpointTokens))
    const pending = commitCompactionBody(session, startEvent, summarized, {
      before: size.contextTokens,
      after: contextTokensAfter,
    })
    closing = true
    const endEvent = session.append('compaction/end', lifecycle)
    closed = true
    result = completeCompaction(pending, endEvent)
  } catch (error: unknown) {
    failure = { error, stage: closing ? 'commit' : stage }
    if (!closing) {
      closing = true
      try {
        session.append('compaction/end', { ...lifecycle, error: errorChain(error) })
        closed = true
      } catch (closeError: unknown) {
        failure = { error: closeError, stage: 'commit' }
      }
    }
  }
  if (size !== undefined) {
    report({
      kind: 'end',
      ...failure === undefined ? { contextTokens: contextTokensAfter } : { error: errorChain(failure.error) },
    })
  }

  if (closed && options.flush !== undefined) {
    try {
      await options.flush()
    } catch (error: unknown) {
      flushFailure = error
    }
  }

  if (options.owner === null) signal?.throwIfAborted()
  if (failure !== undefined) {
    if (options.owner === null) throwManualFailure(failure)
    throw failure.error
  }
  if (flushFailure !== undefined) {
    throw new ManualCompactionError(
      'persistence',
      'manual compaction durability checkpoint failed',
      { cause: flushFailure },
    )
  }
  /* v8 ignore next -- every path without a result records and throws a failure above. */
  if (result === undefined) throw new Error('compaction committed without a result')
  return result
}

/**
 * Price the next model request and the span a checkpoint replaces in it, from
 * one snapshot and in the provider's tokens. Nodes that already left the surface
 * count for nothing.
 */
function requestSize(measurement: TokenMeasurement, selection: SurfaceSelection, scale: number): RequestSize {
  const shadowed = new Set(selection.shadowedSeqs)
  return {
    contextTokens: scaledTotal(measurement, scale),
    shadowedTokens: Math.round(scale * measurement.nodes.reduce((total, node) => total + (shadowed.has(node.seq) ? node.tokens : 0), 0)),
  }
}

/** Classify one closed manual attempt without weakening cancellation precedence. */
function throwManualFailure(failure: TransactionFailure): never {
  if (failure.stage === 'commit') {
    throw new ManualCompactionError(
      'commit',
      'manual compaction did not commit cleanly',
      { cause: failure.error },
    )
  }
  if (failure.error instanceof SurfaceChangedError) {
    throw new ManualCompactionError(
      'changed',
      'the compacted history changed during manual compaction',
      { cause: failure.error },
    )
  }
  throw new ManualCompactionError(
    'summary',
    'manual compaction could not produce a smaller summary',
    { cause: failure.error },
  )
}

/**
 * Reject a durable unmatched compaction marker unless a later constructor-seed
 * boundary proves that its owner belongs to an earlier session lifecycle.
 * @param unmatchedCompactionStart - latest unmatched opening marker, if any.
 * @param latestEndSeedSeq - newest constructor-seed boundary, if any.
 * @param stage - operation label included in the busy diagnostic.
 */
function assertCompactionInactive(
  unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined,
  latestEndSeedSeq: SessionSeq | undefined,
  stage: string,
): void {
  if (unmatchedCompactionStart === undefined
    || (latestEndSeedSeq !== undefined
      && latestEndSeedSeq > unmatchedCompactionStart.seq)) return
  throw new ManualCompactionError(
    'busy',
    `${stage}: compaction already in progress; the session compaction lock is already active`,
  )
}

/**
 * Recheck the durable compaction lock after an asynchronous policy decision.
 * @param session - session whose latest marker state is inspected.
 * @param stage - operation label included in the busy diagnostic.
 */
export function assertNoActiveCompaction(session: Session, stage: string): void {
  const entryState = inspectCompactionEntryState(session)
  assertCompactionInactive(
    entryState.unmatchedCompactionStart,
    entryState.latestEndSeedSeq,
    stage,
  )
}

/** Validate one requested surface-position span before asynchronous work begins. */
function validateSurfaceRegion(session: Session, start: SessionSeq, end: SessionSeq): SurfaceSelection {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1) throw new Error(`compactRegion: start seq ${start} not found in surface`)
  if (endIdx === -1) throw new Error(`compactRegion: end seq ${end} not found in surface`)
  if (startIdx > endIdx) {
    throw new Error(
      `compactRegion: start seq ${start} (position ${startIdx}) is after end seq ${end} (position ${endIdx}) on the surface`,
    )
  }
  // The validated start and end guarantee a nonempty surface.
  // oxlint-disable-next-line typescript/no-non-null-assertion
  if (startIdx === 0 && systemHead(session, nodes[0]!) !== undefined) {
    throw new Error('compactRegion: the selected range includes the protected initial system message')
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion
  if (!toolPairingBalancedBefore(session, nodes[startIdx]!)) {
    throw new Error(`compactRegion: start seq ${start} is not a balanced boundary (would split a step's tool-call/result pair)`)
  }
  // oxlint-disable-next-line typescript/no-non-null-assertion
  if (!toolPairingBalancedAfter(session, nodes[endIdx]!)) {
    throw new Error(`compactRegion: end seq ${end} is not a balanced boundary (would split a step, or the step is still open)`)
  }

  return { start, end, startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) }
}

/**
 * The first summary request input a compaction of `start` through `end` would send, without starting that compaction.
 * @param dependencies - conversation meter and summarizer hooks.
 * @param session - session whose surface holds the range.
 * @param start - inclusive first surface-node seq.
 * @param end - inclusive last surface-node seq.
 * @returns the replayed conversation prefix with its estimated price.
 */
export function summarizationInputOf(
  dependencies: RegionDependencies,
  session: Session,
  start: SessionSeq,
  end: SessionSeq,
): SummarizationInput {
  return prepareCompaction(dependencies, session, validateSurfaceRegion(session, start, end)).input
}

/** Snapshot pricing and replay input for a validated surface range. */
function prepareCompaction(
  dependencies: RegionDependencies,
  session: Session,
  selection: SurfaceSelection,
  previous: Partial<Pick<PreparedCompaction, 'omittedSeqs' | 'toolResultLimits' | 'inputScale'>> = {},
  measurement: TokenMeasurement = dependencies.meter.measure(session),
): PreparedCompaction {
  const selectedNodes = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1)
  if (selectedNodes.length !== selection.shadowedSeqs.length
    || selectedNodes.some((node, index) => node.seq !== selection.shadowedSeqs[index])) {
    throw new SurfaceChangedError('compaction: selected surface changed before summarization began')
  }
  const omittedSeqs = previous.omittedSeqs ?? []
  const omitted = new Set(omittedSeqs)
  const inputSeqs = selection.shadowedSeqs.filter(seq => !omitted.has(seq))
  const shortened = new Map<SessionSeq, ToolResultMessage>()
  const nodeTokens = selectedNodes.map((node) => {
    const cut = previous.toolResultLimits === undefined || omitted.has(node.seq)
      ? undefined
      : shortenedResult(dependencies, session, node.seq, previous.toolResultLimits)
    if (cut === undefined) return node.tokens
    shortened.set(node.seq, cut)
    return node.tokens - node.heuristicTokens + dependencies.meter.estimateMessage(cut)
  })
  const toolsTokens = estimateToolsTokens(session.requestHeader())
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const head = measurement.nodes[0]!
  const fixedTokens = toolsTokens + (systemHead(session, head.seq) === undefined ? 0 : head.tokens)
  const inputScale = previous.inputScale
    ?? estimateScale(measurement, session.requestHeader())
  const replay = buildSummarizationInput(session, inputSeqs, shortened)
  const regionAt = replay.messages[0]?.role === 'system' ? 1 : 0
  const noted = omittedSeqs.length > 0 && replay.messages[regionAt]?.role !== 'user'
  return {
    ...selection,
    measurement,
    selectedNodes,
    // The shadow-price protocol prices replacements with the fixed heuristic
    // so the O(1) projection fold stays in agreement with its own appends;
    // retention, range selection, and the shrink comparison read the
    // route-priced `tokens` instead.
    shadowedTokenCount: selectedNodes.reduce((total, node) => total + node.heuristicTokens, 0),
    shadowedRouteTokenCount: selectedNodes.reduce((total, node) => total + node.tokens, 0),
    omittedSeqs,
    ...shortened.size === 0 ? {} : { toolResultLimits: previous.toolResultLimits },
    inputSeqs,
    nodeTokens,
    fixedTokens,
    inputScale,
    input: {
      ...replay,
      ...noted
        ? { messages: [...replay.messages.slice(0, regionAt), OMISSION_NOTE, ...replay.messages.slice(regionAt)] }
        : {},
      inputTokens: inputTokens({ fixedTokens, inputScale }, selectedNodes.reduce(
        (total, node, index) => total + (omitted.has(node.seq) ? 0 : nodeTokens[index] as number),
        noted ? OMISSION_NOTE_TOKENS : 0,
      )),
    },
  }
}

/** The tool result at `seq` with its text cut to `limits`, or undefined when the node is no tool result or is within them. */
function shortenedResult(
  dependencies: RegionDependencies,
  session: Session,
  seq: SessionSeq,
  limits: ToolResultLimits,
): ToolResultMessage | undefined {
  const event = surfaceEvent(session, seq)
  const message = event.type === 'tool/result' ? session.deriveEventMessage(event) : null
  if (message?.role !== 'tool') return undefined
  const content = dependencies.shorten(message.content, limits)
  return content === null ? undefined : freezeMessage<ToolResultMessage>({ ...message, content })
}

/** Estimated input of a summary request carrying nodes priced `nodeTokens` in total. */
function inputTokens(prepared: Pick<PreparedCompaction, 'fixedTokens' | 'inputScale'>, nodeTokens: number): number {
  return Math.ceil(prepared.inputScale * (prepared.fixedTokens + nodeTokens))
}

/**
 * Input budget for the next request after a failure for lack of space: the
 * budget the summarizer reported, or half of the estimate a provider rejected,
 * which reports none. Undefined for any other failure.
 */
function inputLimit(error: unknown, prepared: PreparedCompaction): number | undefined {
  if (error instanceof SummaryTooLargeError) return error.inputBudgetTokens
  if (error instanceof LlmError && error.code === CONTEXT_WINDOW_EXCEEDED_CODE) {
    return Math.floor(prepared.input.inputTokens / 2)
  }
  return undefined
}

/**
 * The oldest selected nodes to leave out so that the newest ones fit
 * `limitTokens`. The kept part starts anywhere that keeps each tool call with
 * its result. A leading checkpoint always stays, since it stands for
 * everything before it; without one, the fit reserves the price of
 * `OMISSION_NOTE`. Undefined when nothing needs to go or no allowed start
 * fits.
 */
function oldestToOmit(
  session: Session,
  prepared: PreparedCompaction,
  limitTokens: number,
): SessionSeq[] | undefined {
  const nodes = prepared.selectedNodes
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const first = nodes[0]!
  const lead = isCheckpoint(session, first.seq) ? 1 : 0
  let keptTokens = lead === 0 ? OMISSION_NOTE_TOKENS : prepared.nodeTokens[0] as number
  let keepFrom: number | undefined
  for (let index = nodes.length - 1; index >= lead; index -= 1) {
    keptTokens += prepared.nodeTokens[index] as number
    if (inputTokens(prepared, keptTokens) > limitTokens) break
    // oxlint-disable-next-line typescript/no-non-null-assertion
    if (index === lead || toolPairingBalancedAfter(session, nodes[index - 1]!.seq)) keepFrom = index
  }
  if (keepFrom === undefined || keepFrom === lead) return undefined
  return nodes.slice(lead, keepFrom).map(node => node.seq)
}

function isCheckpoint(session: Session, seq: SessionSeq): boolean {
  const event = surfaceEvent(session, seq)
  return event.type === 'user/message' && isCompactCheckpointSource(event.data.source)
}

/**
 * Prepare the request again without its oldest nodes. Undefined when that
 * drops no more than before.
 */
function withOldestOmitted(
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
  limitTokens: number,
): PreparedCompaction | undefined {
  const omittedSeqs = oldestToOmit(session, prepared, limitTokens)
  if (omittedSeqs === undefined || omittedSeqs.length <= prepared.omittedSeqs.length) return undefined
  return prepareCompaction(
    dependencies, session, validateSurfaceRegion(session, prepared.start, prepared.end), { ...prepared, omittedSeqs },
  )
}

/** One framing of a summary with the messages it repeats. */
interface FramedCheckpoint {
  readonly message: UserMessage
  readonly tokens: number
  /** Whether the user said something that the checkpoint repeats nothing of. */
  readonly omitsUser: boolean
}

/**
 * Run the summarizer and frame its replacement checkpoint. The checkpoint
 * repeats earlier user messages and recent dialogue of the span only while that
 * keeps it below both the span it replaces and the pressure limit.
 */
async function summarizeCompaction(
  dependencies: RegionDependencies,
  prepared: PreparedCompaction,
  agent: Agent,
  compactionId: CompactionResult['compactionId'],
  options: CompactionTransactionOptions,
  assertStable: StabilityCheck,
  report: (update: RegionProgress) => void,
  signal?: AbortSignal,
): Promise<SummarizedCompaction> {
  let reason: CompactionRequestReason = 'initial'
  let toolResultLimits: ToolResultLimits | undefined = options.toolResultLimits
  let omissionsLeft = options.maxSummaryOmissions
  let summaryResult: SummaryResult
  for (;;) {
    signal?.throwIfAborted()
    try {
      summaryResult = await dependencies.summarize(prepared.input, agent, reason, report, signal)
      break
    } catch (error: unknown) {
      if (signal?.aborted === true) throw error
      assertStable(dependencies, agent.session, prepared)
      if (dependencies.recover(error, agent, prepared.inputSeqs, signal)) {
        prepared = prepareCompaction(dependencies, agent.session,
          validateSurfaceRegion(agent.session, prepared.start, prepared.end), prepared)
        reason = 'recovered'
        continue
      }
      const limitTokens = inputLimit(error, prepared)
      if (limitTokens === undefined) throw error
      let smaller: PreparedCompaction | undefined
      if (toolResultLimits !== undefined) {
        const shortened = prepareCompaction(dependencies, agent.session,
          validateSurfaceRegion(agent.session, prepared.start, prepared.end), { ...prepared, toolResultLimits })
        toolResultLimits = undefined
        if (shortened.input.inputTokens < prepared.input.inputTokens) smaller = shortened
      }
      if (smaller === undefined && omissionsLeft > 0) {
        omissionsLeft -= 1
        smaller = withOldestOmitted(dependencies, agent.session, prepared, limitTokens)
      }
      if (smaller === undefined) throw error
      prepared = smaller
      reason = 'smaller-request'
    }
  }
  const source = compactCheckpointSource(compactionId, options.sourceCommandId)
  const { session } = agent
  const records = prepared.shadowedSeqs.flatMap(seq => checkpointSummary(session, surfaceEvent(session, seq))?.data.records ?? [])
  const record = await dependencies.saveRecord(
    compactionId, () => recordText(session, prepared.shadowedSeqs, dependencies.fileText), signal,
  )
  if (record !== undefined) records.push(record)
  const replaced = buildSummarizationInput(session, prepared.shadowedSeqs).messages
  const price = (content: ContentBlock[]): number => dependencies.meter.estimateMessage(createUserMessage({ content, source }))
  const textPrice = (text: string): number => price([{ type: 'text', text }])
  const replyTools = new Set(options.userReplyTools)
  const quote = (budgetTokens: number): RecentMessages | undefined => recentMessages(
    replaced,
    budgetTokens,
    message => dependencies.meter.estimateMessage(message),
    dependencies.fileText,
    options.toolResultLimits,
    options.includeFailedToolCalls,
  )
  const frame = (quoteTokens: number, userMessageTokens: number): FramedCheckpoint => {
    const recent = quote(quoteTokens)
    const earlier = userMessages(session, prepared.shadowedSeqs, dependencies.fileText, replyTools, recent?.wholeIds)
    const repeated = fitUserMessages(earlier, userMessageTokens, textPrice)
    const message = createUserMessage({
      content: frameSummary(summaryResult.summary, {
        userMessages: repeated,
        recentMessages: recent?.text,
        records,
        recordsComplete: record !== undefined,
      }, options),
      source,
    })
    // The checkpoint is text-only, so its fixed-heuristic price IS its route
    // price; comparing it against the span's route price asks the real
    // question — does the replacement lower the next request's pressure.
    return { message, tokens: dependencies.meter.estimateMessage(message), omitsUser: earlier.length > 0 && repeated === undefined }
  }
  let checkpoint = frame(options.quoteTokens, options.userMessageTokens)
  const pressureLimitTokens = options.checkpointLimitTokens ?? Number.POSITIVE_INFINITY
  const limitTokens = Math.min(prepared.shadowedRouteTokenCount, pressureLimitTokens)
  if (options.quoteTokens + options.userMessageTokens > 0
    && (checkpoint.tokens >= limitTokens || checkpoint.tokens > pressureLimitTokens / 2)) {
    checkpoint = frame(0, 0)
    // Repeated messages may cost half of the room the summary alone leaves below the limit. The quote and the user
    // messages each have half of that and what the other does not use.
    const roomTokens = Math.max(0, Math.floor((limitTokens - checkpoint.tokens) / 2))
    const saidTokens = textPrice(userMessages(session, prepared.shadowedSeqs, dependencies.fileText, replyTools).join('\n\n'))
    const shorten = (mostQuoteTokens: number): FramedCheckpoint => {
      const halfTokens = Math.min(mostQuoteTokens, Math.ceil(roomTokens / 2))
      const quoted = quote(halfTokens)
      const userTokens = Math.min(
        options.userMessageTokens, roomTokens - (quoted === undefined ? 0 : textPrice(quoted.text)), saidTokens,
      )
      return frame(Math.max(halfTokens, Math.min(mostQuoteTokens, roomTokens - userTokens)), userTokens)
    }
    // A quote that leaves no room for anything the user said gives way to it.
    const shortened = [shorten(options.quoteTokens), shorten(0)].filter(candidate => candidate.tokens < limitTokens)
    checkpoint = shortened.find(candidate => !candidate.omitsUser) ?? shortened[0] ?? checkpoint
  }
  const { message: checkpointMessage, tokens: framedSummaryTokenCount } = checkpoint
  if (framedSummaryTokenCount >= prepared.shadowedRouteTokenCount) {
    throw new Error(
      `summary is not smaller than the shadowed content (${framedSummaryTokenCount} estimated framed tokens >= ${prepared.shadowedRouteTokenCount})`,
    )
  }
  return {
    ...prepared,
    ...summaryResult,
    checkpointMessage,
    checkpointTokens: framedSummaryTokenCount,
    records,
  }
}

/** Reject a summary prepared against any earlier surface generation. */
function assertWholeSurfaceUnchanged(
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
): void {
  const current = dependencies.meter.measure(session)
  if (!isDeepStrictEqual(current.nodes, prepared.measurement.nodes)) {
    throw new SurfaceChangedError('compaction: session surface changed during summarization')
  }
}

/**
 * Require only that the selected span remain the same present, contiguous,
 * equally priced, balanced replacement target. Nodes added outside it remain
 * visible and do not invalidate the summary.
 */
function assertSelectedSpanStable(
  dependencies: RegionDependencies,
  session: Session,
  prepared: PreparedCompaction,
): void {
  let current: SurfaceSelection
  try {
    current = validateSurfaceRegion(session, prepared.start, prepared.end)
  } catch (error: unknown) {
    throw new SurfaceChangedError(
      'compaction: the selected span is no longer a valid replacement target',
      { cause: error },
    )
  }
  if (!isDeepStrictEqual([...current.shadowedSeqs], [...prepared.shadowedSeqs])) {
    throw new SurfaceChangedError('compaction: the selected span changed during summarization')
  }
  const measured = dependencies.meter.measure(session).nodes.slice(current.startIdx, current.endIdx + 1)
  if (!isDeepStrictEqual(measured, prepared.selectedNodes)) {
    throw new SurfaceChangedError('compaction: the selected span was rewritten during summarization')
  }
}

/** Append one completed summary record and replacement body without yielding. */
function commitCompactionBody(
  session: Session,
  startEvent: SessionEvent<'compaction/start'>,
  summarized: SummarizedCompaction,
  contextTokens: { before: number; after: number },
): Omit<CompactionResult, 'endSeq'> {
  const {
    start,
    end,
    shadowedSeqs,
    omittedSeqs,
    toolResultLimits,
    shadowedTokenCount,
    summary,
    instruction,
    provider,
    model,
    reasoningEffort,
    maxTokens,
    usage,
    checkpointMessage,
    records,
  } = summarized
  const callRecord = summarized.llmStreamCall === true
    ? { rawOutput: summarized.rawOutput, llmStreamCall: true as const }
    : summarized.rawOutput === undefined ? {} : { rawOutput: summarized.rawOutput }
  const summaryEvent = session.append('compaction/summary', {
    compactionId: startEvent.data.compactionId,
    ...startEvent.data.sourceCommandId === undefined
      ? {}
      : { sourceCommandId: startEvent.data.sourceCommandId },
    summary,
    ...callRecord,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    ...omittedSeqs.length === 0 ? {} : { omittedSeqs: [...omittedSeqs] },
    ...toolResultLimits === undefined ? {} : { toolResultLimits: { ...toolResultLimits } },
    shadowedTokenCount,
    ...instruction === undefined ? {} : { instruction },
    contextTokens,
    ...records.length === 0 ? {} : { records: records.map(record => ({ ...record })) },
    provider,
    model,
    ...reasoningEffort === undefined ? {} : { reasoningEffort },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...usage === undefined ? {} : { usage },
  })
  session.append('user/message', checkpointMessage, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
  })
  return {
    compactionId: startEvent.data.compactionId,
    ...startEvent.data.sourceCommandId === undefined
      ? {}
      : { sourceCommandId: startEvent.data.sourceCommandId },
    startSeq: startEvent.seq,
    summarySeq: summaryEvent.seq,
    summary,
    shadowedRange: { start, end },
    shadowedSeqs: [...shadowedSeqs],
    shadowedTokenCount,
  }
}

/** Attach the successfully appended close event to a pending result. */
function completeCompaction(
  pending: Omit<CompactionResult, 'endSeq'>,
  endEvent: SessionEvent<'compaction/end'>,
): CompactionResult {
  return { ...pending, endSeq: endEvent.seq }
}

/**
 * Reconstruct the last routed request's cacheable prefix for the shadowed
 * region: the system prompt held by the `system/message` at surface node 0,
 * the header's tool schemas, then the region's own derived messages in surface
 * order. The summarizer appends only the compaction instruction after this, so
 * the call is a genuine prefix of the conversation and reuses the provider's
 * KV cache. A surface without a system head, or whose head projects to no
 * message, contributes no leading system message.
 * @param session - session supplying the surface head, request header, and per-node projection.
 * @param shadowedSeqs - the surface-node seqs, in order, being compacted.
 * @returns the replayed conversation prefix to condense.
 */
function buildSummarizationInput(
  session: Session,
  shadowedSeqs: readonly SessionSeq[],
  shortened?: ReadonlyMap<SessionSeq, ToolResultMessage>,
): Pick<SummarizationInput, 'tools'> & { readonly messages: readonly Message[] } {
  const header = session.requestHeader()
  // shadowedSeqs are current surface seqs, so the surface has a node 0.
  // oxlint-disable-next-line typescript/no-non-null-assertion
  const head = systemHead(session, session.surface.nodes[0]!)
  const system = head === undefined ? null : session.deriveEventMessage(head)
  const regionMessages = shadowedSeqs
    // shadowedSeqs are current surface seqs, so each is a valid log index.
    // Existing Session history read; migration deferred.
    // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
    .map(seq => shortened?.get(seq) ?? session.deriveEventMessage(session.eventAt(seq)!))
    .filter((message): message is Message => message !== null)
  return {
    ...header?.tools === undefined ? {} : { tools: header.tools },
    messages: system === null ? regionMessages : [system, ...regionMessages],
  }
}

/** Inspect open-turn, unmatched-compaction, and latest seed-boundary state independently. */
function inspectCompactionEntryState(session: Session): CompactionEntryState {
  let openTurn: number | null = null
  let openTurnStateKnown = false
  let unmatchedCompactionStart: SessionEvent<'compaction/start'> | undefined
  let compactionEntryStateKnown = false
  let latestEndSeedSeq: SessionSeq | undefined
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    // Existing Session history read; migration deferred.
    // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
    const event = session.eventAt(SessionSeq(seq))!
    if (latestEndSeedSeq === undefined && event.type === 'session/end-seed') {
      latestEndSeedSeq = event.seq
    }
    if (!compactionEntryStateKnown) {
      if (event.type === 'compaction/start') {
        unmatchedCompactionStart = event
        compactionEntryStateKnown = true
      } else if (event.type === 'compaction/end') {
        compactionEntryStateKnown = true
      }
    }
    if (!openTurnStateKnown) {
      if (event.type === 'turn/start') {
        openTurn = event.data.turn
        openTurnStateKnown = true
      } else if (event.type === 'turn/end') {
        openTurnStateKnown = true
      }
    }
    if (openTurnStateKnown
      && compactionEntryStateKnown
      && latestEndSeedSeq !== undefined) break
  }
  return { openTurn, unmatchedCompactionStart, latestEndSeedSeq }
}
