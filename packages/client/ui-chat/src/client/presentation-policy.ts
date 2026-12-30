/** Chat presentation derived from Host-backed detail, collapse timing, and folded replies. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  DEFAULT_FOLDED_REPLIES, type ChatContentType, type CollapseTiming, type FoldedReplies, type ProcessRuns, type TranscriptViewMode,
} from '../chat-settings.ts'
export { COLLAPSE_TIMINGS, FOLDED_REPLIES, type CollapseTiming, type FoldedReplies, type ProcessRuns } from '../chat-settings.ts'

/** Presentation capabilities that one work-details mode enables. */
export interface ChatPresentationPolicy {
  /** Preference identity for layout resets and diagnostics; renderers select the capabilities below. */
  readonly mode: TranscriptViewMode
  /** Saved collapse timing; completion retains the default immediate folding and scrolling. */
  readonly collapseTiming: CollapseTiming
  /** Assistant replies that stay visible while a completed Turn folds: every reply, or only the final answer. */
  readonly foldedReplies: FoldedReplies
  /** Content types left out of the flow, whatever the mode; empty in every base policy. */
  readonly foldedContent: readonly ChatContentType[]
  /** Whether a normally completed Turn folds its process rows behind the whole-Turn control. */
  readonly foldCompletedTurns: boolean
  /** Collapsible group headers for all Turns, historical Turns only, or no Turns. */
  readonly stepGrouping: 'collapsed' | 'history' | 'none'
  /** Show the running command, path, query, or reasoning detail in group titles. */
  readonly liveProcessDetail: boolean
  /** Whether a settled reasoning row previews its first line beside the Think title. */
  readonly settledReasoningPreview: boolean
  /** Whether program call rows show their source row and sub-calls open, without a collapse action. */
  readonly programCallsOpen: boolean
}

const NO_FOLDED_CONTENT: readonly ChatContentType[] = []

const POLICIES: Readonly<Record<TranscriptViewMode, Omit<ChatPresentationPolicy, 'collapseTiming' | 'foldedReplies' | 'foldedContent'>>> = {
  compact: {
    mode: 'compact',
    foldCompletedTurns: true,
    stepGrouping: 'collapsed',
    liveProcessDetail: false,
    settledReasoningPreview: false,
    programCallsOpen: false,
  },
  standard: {
    mode: 'standard',
    foldCompletedTurns: true,
    stepGrouping: 'collapsed',
    liveProcessDetail: true,
    settledReasoningPreview: true,
    programCallsOpen: false,
  },
  detailed: {
    mode: 'detailed',
    foldCompletedTurns: true,
    stepGrouping: 'history',
    liveProcessDetail: true,
    settledReasoningPreview: true,
    programCallsOpen: false,
  },
  verbose: {
    mode: 'verbose',
    foldCompletedTurns: false,
    stepGrouping: 'none',
    liveProcessDetail: false,
    settledReasoningPreview: true,
    programCallsOpen: true,
  },
}

function withTiming(
  collapseTiming: CollapseTiming,
  foldedReplies: FoldedReplies,
): Readonly<Record<TranscriptViewMode, ChatPresentationPolicy>> {
  return {
    compact: { ...POLICIES.compact, collapseTiming, foldedReplies, foldedContent: NO_FOLDED_CONTENT },
    standard: { ...POLICIES.standard, collapseTiming, foldedReplies, foldedContent: NO_FOLDED_CONTENT },
    detailed: { ...POLICIES.detailed, collapseTiming, foldedReplies, foldedContent: NO_FOLDED_CONTENT },
    verbose: { ...POLICIES.verbose, collapseTiming, foldedReplies, foldedContent: NO_FOLDED_CONTENT },
  }
}

const TIMING_POLICIES = {
  completion: { all: withTiming('completion', 'all'), final: withTiming('completion', 'final') },
  'next-input': { all: withTiming('next-input', 'all'), final: withTiming('next-input', 'final') },
}

/**
 * Resolve a stable policy for one detail mode, collapse timing, and folded-reply choice.
 * @param mode - persisted work-details mode.
 * @param collapseTiming - persisted timing; defaults to immediate completion folding.
 * @param foldedReplies - persisted folded-reply choice; defaults to keeping every reply visible.
 * @returns the same policy object for the same choices.
 */
export function presentationPolicyFor(
  mode: TranscriptViewMode,
  collapseTiming: CollapseTiming = 'completion',
  foldedReplies: FoldedReplies = DEFAULT_FOLDED_REPLIES,
): ChatPresentationPolicy {
  return TIMING_POLICIES[collapseTiming][foldedReplies][mode]
}

/** Host-backed preferences that together decide the Chat presentation. */
export interface PresentationPreferences {
  /** Live work-details mode. */
  readonly mode: ObservableSnapshot<TranscriptViewMode>
  /** Live collapse timing. */
  readonly collapseTiming: ObservableSnapshot<CollapseTiming>
  /** Live folded-reply choice. */
  readonly foldedReplies: ObservableSnapshot<FoldedReplies>
  /** Live content types left out of the flow. */
  readonly foldedContent: ObservableSnapshot<readonly ChatContentType[]>
  /** Live display of consecutive reasoning and tool rows. */
  readonly processRuns: ObservableSnapshot<ProcessRuns>
}

/**
 * Combine the Host-backed preferences without owning subscriptions.
 * @param preferences - live preferences, each published by its own source.
 * @returns observable policy that follows every preference and keeps its identity while none changes.
 */
export function derivePresentationPolicy(preferences: PresentationPreferences): ObservableSnapshot<ChatPresentationPolicy> {
  const { mode, collapseTiming, foldedReplies, foldedContent, processRuns } = preferences
  let current: {
    base: ChatPresentationPolicy
    folded: readonly ChatContentType[]
    runs: ProcessRuns
    policy: ChatPresentationPolicy
  } | undefined
  return {
    getSnapshot: () => {
      const base = presentationPolicyFor(mode.getSnapshot(), collapseTiming.getSnapshot(), foldedReplies.getSnapshot())
      const folded = foldedContent.getSnapshot()
      const runs = processRuns.getSnapshot()
      if (folded.length === 0 && runs === 'mode') return base
      if (current === undefined || current.base !== base || current.folded !== folded || current.runs !== runs) {
        const stepGrouping = ({ mode: base.stepGrouping, grouped: 'collapsed', separate: 'none' } as const)[runs]
        current = { base, folded, runs, policy: { ...base, foldedContent: folded, stepGrouping } }
      }
      return current.policy
    },
    subscribe: (listener) => {
      const sources = [mode, collapseTiming, foldedReplies, foldedContent, processRuns]
      const unsubscribes = sources.map(source => source.subscribe(listener))
      return () => { for (const unsubscribe of unsubscribes) unsubscribe() }
    },
  }
}
