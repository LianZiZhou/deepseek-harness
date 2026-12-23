/** Order in which the settings gallery and the in-card menu list the progress displays. */

import type { CompactionDisplay } from '@deepseek-ai/dsh-compaction-control/types'

/** Every progress display. */
export const COMPACTION_DISPLAYS = [
  'stream', 'meter', 'bar', 'steps', 'outline', 'fold', 'line',
] as const satisfies readonly CompactionDisplay[]
