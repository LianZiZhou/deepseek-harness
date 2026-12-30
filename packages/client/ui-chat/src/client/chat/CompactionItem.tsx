// The marker stays at the checkpoint position and opens the associated summary.

import { memo, useEffect, useRef, useState } from 'react'
import {
  IconApiOutlineRegular,
  IconChevronRightOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { CompactionOutcome, CompactionSummaryNode } from '../contract/snapshot.ts'
import { formatDuration } from './StatsPills.tsx'
import { formatTokens } from './token-format.ts'
import a11yCss from './accessibility.module.css'
import css from './MessageItem.module.css'

/** Session-bound checkpoint navigation for manual and automatic compaction rows. */
export interface CompactionRowInjected {
  hooks: { compactionPreview: ObservableSnapshot<boolean> }
  openCompaction: (seq: number, signal: AbortSignal) => Promise<string | null>
}

interface CompactionItemProps {
  openCompaction: CompactionRowInjected['openCompaction'] | undefined
  node: CompactionSummaryNode
  /** Optional command title for a manual compaction folded into this marker. */
  title?: string
  /** Command settlement text used when structured compaction counts are unavailable. */
  fallbackSummary?: string | null
  /** The owning view's locale seat. */
  t: ChatViewSlotProps['t']
}

/** Durations from here on are shown in whole seconds. */
const WHOLE_SECONDS_FROM_MS = 10_000

/** Shorter durations, such as landing a summary prepared ahead of time, are not shown. */
const SHORTEST_SHOWN_MS = 100

/** Context size before and after, then the item count and the duration when the events carry them. */
function outcomeFacts(outcome: CompactionOutcome, items: number | null, t: ChatViewSlotProps['t']): string[] {
  const { contextTokens: { before, after }, durationMs } = outcome
  const sizes = { before: formatTokens(before, t), after: formatTokens(after, t) }
  const percent = before === 0 ? 0 : Math.round((1 - after / before) * 100)
  const facts = [percent > 0
    ? t('message.compaction.sizeSaved', { ...sizes, percent })
    : t('message.compaction.size', sizes)]
  if (items !== null) facts.push(t('message.compaction.items', { items }))
  if (durationMs !== undefined && durationMs >= SHORTEST_SHOWN_MS) {
    facts.push(formatDuration(durationMs < WHOLE_SECONDS_FROM_MS ? durationMs : Math.round(durationMs / 1_000) * 1_000, t))
  }
  return facts
}

/** Lines of the row's tooltip: every fact, of which a narrow row leaves some out, the summary model, and its token use. */
function tooltipLines(facts: readonly string[], outcome: CompactionOutcome | undefined, t: ChatViewSlotProps['t']): string[] {
  const lines = [facts.join(' · ')]
  if (outcome === undefined) return lines
  const { provider, model, usage } = outcome
  lines.push(`${provider} / ${model}`)
  if (usage !== undefined) {
    lines.push(t('message.compaction.usage', { input: formatTokens(usage.input, t), output: formatTokens(usage.output, t) }))
  }
  return lines
}

/**
 * Renders the model-history compaction marker.
 * @param props - the marker node off the snapshot cache and the Sidebar opener.
 * @returns the marker row; disabled while no Sidebar tab type opens checkpoints.
 */
export const CompactionItem = memo(function CompactionItem({
  node,
  openCompaction,
  title,
  fallbackSummary,
  t,
}: CompactionItemProps) {
  const summarySeq = node.summaryEventSeq
  const available = openCompaction !== undefined && summarySeq !== null
  const pending = useRef<AbortController | null>(null)
  const [opening, setOpening] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    pending.current = null
    setOpening(false)
    setFailure(null)
    return () => { pending.current?.abort() }
  }, [node.seq, summarySeq, openCompaction])
  const open = async (): Promise<void> => {
    if (!available || pending.current !== null) return
    const controller = new AbortController()
    pending.current = controller
    setOpening(true)
    setFailure(null)
    try {
      const result = await openCompaction(summarySeq, controller.signal)
      if (!controller.signal.aborted) setFailure(result)
    } catch (error) {
      if (!controller.signal.aborted) setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      if (pending.current === controller) pending.current = null
      if (!controller.signal.aborted) setOpening(false)
    }
  }
  const { outcome } = node
  let facts = [fallbackSummary ?? t('message.compaction.landed')]
  if (outcome !== undefined) facts = outcomeFacts(outcome, node.shadowedItemCount, t)
  else if (node.shadowedItemCount !== null && node.shadowedTokenCount !== null) {
    facts = [t('message.compaction.completed', { items: node.shadowedItemCount, tokens: node.shadowedTokenCount })]
  }
  const [summary, ...details] = facts
  const action = t('message.compaction.open')
  return (
    <div className={css.compactionRow}>
      <Tooltip label={[...tooltipLines(facts, outcome, t), action].join('\n')} side="top" portal delayMs={200} disabled={!available}>
        <button
          type="button"
          className={css.compactionButton}
          disabled={!available || opening}
          aria-busy={opening}
          data-compaction-seq={node.seq}
          onClick={() => { void open() }}
        >
          <span className={css.compactionLeading} aria-hidden>
            <span className={css.compactionContextIcon} data-compaction-icon="context">
              <IconApiOutlineRegular />
            </span>
            <span className={css.compactionOpenIcon} data-compaction-icon="open">
              <IconChevronRightOutlineRegular />
            </span>
          </span>
          <span className={css.compactionTitle}>{title ?? t('message.compaction')}</span>
          <span className={css.compactionSep} aria-hidden />
          <span className={css.compactionSummary}>{summary}</span>
          <span className={css.compactionDetails}>
            {details.map((detail, index) => (
              <span key={index} data-drops-first={index < details.length - 1 || undefined}>{` · ${detail}`}</span>
            ))}
          </span>
          {available && <span className={a11yCss.visuallyHidden}>{action}</span>}
        </button>
      </Tooltip>
      {failure !== null && <p role="alert">{failure}</p>}
    </div>
  )
})
