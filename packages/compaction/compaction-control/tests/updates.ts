/** Progress updates of one compaction, as a backend emits them. */

import { CompactionId } from '@deepseek-ai/dsh-compaction'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'

type Update<Kind extends CompactionProgressUpdate['kind']> = Extract<CompactionProgressUpdate, { kind: Kind }>
type Facts<Kind extends CompactionProgressUpdate['kind']> = Partial<Omit<Update<Kind>, 'kind' | 'compactionId'>>

/** Updates that name one transaction. */
export interface Updates {
  readonly start: (facts?: Facts<'start'>) => Update<'start'>
  readonly request: (facts?: Facts<'request'>) => Update<'request'>
  readonly chunk: (chunk: StreamChunk) => Update<'chunk'>
  readonly text: (text: string, index?: number) => Update<'chunk'>
  readonly thinking: (text: string, index?: number) => Update<'chunk'>
  readonly commit: () => Update<'commit'>
  readonly end: (outcome?: Facts<'end'>) => Update<'end'>
}

/**
 * Build updates for one transaction.
 * @param id - transaction identity.
 * @returns one builder per update kind, with plausible facts.
 */
export function updates(id = 'compaction-1'): Updates {
  const compactionId = CompactionId(id)
  const chunk = (value: StreamChunk) => ({ compactionId, kind: 'chunk' as const, chunk: value })
  return {
    start: facts => ({ compactionId, kind: 'start', trigger: 'manual', contextTokens: 120_000, shadowedTokens: 100_000, shadowedItems: 42, ...facts }),
    request: facts => ({
      compactionId, kind: 'request', provider: 'openai', model: 'gpt-x', reason: 'initial', inputTokens: 101_000, precomputed: false, ...facts,
    }),
    chunk,
    text: (text, index = 1) => chunk({ type: 'text-delta', index, text }),
    thinking: (text, index = 0) => chunk({ type: 'reasoning-delta', index, text }),
    commit: () => ({ compactionId, kind: 'commit' }),
    end: outcome => ({ compactionId, kind: 'end', ...outcome }),
  }
}
