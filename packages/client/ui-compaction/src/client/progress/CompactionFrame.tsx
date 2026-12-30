/** Layer around the Chat rows that shows the live progress card in place of a running compaction row. */

import { useEffect, useState, type ReactNode } from 'react'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HocShare, InjectFace, PropsLocale, PropsRuntime, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { CompactionControlSettings, CompactionDisplay, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { CompactionProgressView } from './CompactionProgressView.tsx'
import { isActive } from './facts.ts'
import type { LiveRun } from './run-source.ts'

/** Values the registration injects. */
export interface CompactionFrameInjected {
  hooks: {
    /** Running compaction of the row's Session; reading it opens the progress stream. */
    compactionRun: ObservableSnapshot<LiveRun | null>
    /** Accepted `compaction-control` settings. */
    compactionSettings: ObservableSnapshot<ConfigFormSnapshot<CompactionControlSettings>>
  }
  /** Store the chosen display. */
  selectDisplay: (display: CompactionDisplay) => void
}

/** Props of the layer. */
export type CompactionFrameProps = PropsRuntime<'conversation.chat.node.frame'>
  & HocShare<SlotMap['conversation.chat.node.frame']>
  & InjectFace<CompactionFrameInjected>
  & PropsLocale<'compaction.progress'>

/** Identity shared by a running row and its run: the compaction, or the command that started it. */
export type RunningCompaction =
  | { readonly kind: 'automatic'; readonly compactionId: string }
  | { readonly kind: 'manual'; readonly commandId: string }

/**
 * Read which compaction a Chat row is waiting for.
 * @param node - Chat node of the row.
 * @returns the running compaction, or `undefined` for every other row and for a settled compaction.
 */
export function runningCompaction(node: ChatNode): RunningCompaction | undefined {
  if (node.kind === 'compaction') {
    return node.data.kind === 'compaction-progress' && node.data.status === 'running'
      ? { kind: 'automatic', compactionId: node.id }
      : undefined
  }
  if (node.kind !== 'manual-compaction' || node.data.compaction !== null || node.data.command.outcome !== null) return undefined
  return { kind: 'manual', commandId: node.data.command.commandId }
}

function matches(target: RunningCompaction, run: CompactionRunStatus): boolean {
  return target.kind === 'automatic' ? run.compactionId === target.compactionId : run.sourceCommandId === target.commandId
}

/**
 * Wrap one Chat row. Rows other than a running compaction render unchanged and read no progress.
 * @param props - the row's node, its content, the run, the settings, and the translate function.
 * @returns the row content or the progress card.
 */
export function CompactionFrame(props: CompactionFrameProps): ReactNode {
  const target = runningCompaction(props.node)
  return target === undefined ? props.children : <RunningRow {...props} target={target} />
}

/** The native row stays until a frame of its own compaction arrives, and returns when the stream has none. */
function RunningRow({ target, children, useCompactionRun, useCompactionSettings, selectDisplay, t }: CompactionFrameProps & {
  target: RunningCompaction
}): ReactNode {
  const live = useCompactionRun(state => state !== null && matches(target, state.run) ? state : null)
  const display = useCompactionSettings(form => form.value?.display ?? 'stream')
  const writable = useCompactionSettings(form => form.status === 'ready' && form.writable)
  if (live === null) return children
  return <LiveCard live={live} display={display} onSelectDisplay={writable ? selectDisplay : undefined} t={t} />
}

/** Distance between two updates of the elapsed time while no frame arrives. */
const CLOCK_MS = 250

function LiveCard({ live, ...props }: {
  live: LiveRun
  display: CompactionDisplay
  onSelectDisplay: ((display: CompactionDisplay) => void) | undefined
} & PropsLocale<'compaction.progress'>): ReactNode {
  const { run, text, thinking, samples, startedAt } = live
  const active = isActive(run)
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => { setNow(performance.now()) }, CLOCK_MS)
    return () => { clearInterval(timer) }
  }, [active])
  const elapsedMs = active ? Math.max(run.elapsedMs, now - startedAt) : run.elapsedMs
  return <CompactionProgressView {...props} run={run} text={text} thinking={thinking} elapsedMs={elapsedMs} samples={samples} />
}
