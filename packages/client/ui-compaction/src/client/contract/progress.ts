/** What the live progress shares with the settings page: the order of its displays, and the Factory that draws one. */

import type { CompactionDisplay, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'

/** Every progress display, in the order that the settings gallery and the in-card menu list them. */
export const COMPACTION_DISPLAYS = [
  'stream', 'meter', 'bar', 'steps', 'outline', 'fold', 'line',
] as const satisfies readonly CompactionDisplay[]

/** One point of the output-over-time record. */
export interface ProgressSample {
  /** Time since the start of the run. */
  readonly atMs: number
  readonly outputTokens: number
}

/** One moment of a compaction and the display that draws it; the settings gallery passes simulated runs. */
export interface CompactionProgressInput {
  display: CompactionDisplay
  run: CompactionRunStatus
  /** Summary text received so far. */
  text: string
  /** Reasoning text received so far. */
  thinking: string
  /** Time since the start of the run, advanced by the owner between frames. */
  elapsedMs: number
  /** Output tokens over time for the speed line, oldest first. */
  samples: readonly ProgressSample[]
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /** One moment of a compaction in the given display, without the in-card menu; no Session is required. */
    'compaction.progress.view': {
      scope: 'root'
      props: CompactionProgressInput
      locale: 'compaction.progress'
    }
  }
}
