/** Live state of one Session's running compaction, followed only while a running row shows it. */

import type { CompactionProgressFrame, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ProgressSample } from '../contract/progress.ts'

/** Everything known about the running compaction. */
export interface LiveRun {
  readonly run: CompactionRunStatus
  readonly text: string
  readonly thinking: string
  readonly samples: readonly ProgressSample[]
  /** `performance.now()` time at which the run started, taken from the frame that arrived with the least delay. */
  readonly startedAt: number
}

/** The part of a reconnecting Remote stream that the source reads. */
export interface ProgressStream extends AsyncIterable<{ readonly value: CompactionProgressFrame; accept(): void }> {
  dispose(): Promise<void>
}

/** Smallest distance between two kept samples. */
const SAMPLE_MS = 500

/** Most samples kept; older ones only matter to a longer speed history than any display shows. */
const MAX_SAMPLES = 120

/** Append the output size; an exact size corrects an estimate and would read as a jump in speed. */
function nextSamples(samples: readonly ProgressSample[], run: CompactionRunStatus): readonly ProgressSample[] {
  const { outputTokens, exact } = run.usage
  if (exact || outputTokens === 0) return samples
  const sample = { atMs: run.elapsedMs, outputTokens }
  const previous = samples.at(-2)
  const kept = previous !== undefined && sample.atMs - previous.atMs < SAMPLE_MS ? samples.slice(0, -1) : samples
  return [...kept.slice(-MAX_SAMPLES + 1), sample]
}

/**
 * Apply one progress frame.
 * @param current - state before the frame.
 * @param frame - next frame of the Session's stream.
 * @param now - `performance.now()` at arrival.
 * @returns the state after the frame; `null` while no compaction runs, and for a delta whose snapshot never arrived.
 */
export function applyFrame(current: LiveRun | null, frame: CompactionProgressFrame, now: number): LiveRun | null {
  if (frame.kind === 'idle') return null
  const { run } = frame
  const same = current !== null && current.run.compactionId === run.compactionId
  const startedAt = Math.min(now - run.elapsedMs, same ? current.startedAt : Infinity)
  if (frame.kind === 'snapshot') {
    return { run, text: frame.text, thinking: frame.thinking, samples: nextSamples([], run), startedAt }
  }
  if (!same) return null
  const before = frame.restarted === true ? { text: '', thinking: '', samples: [] } : current
  return {
    run,
    text: before.text + frame.text,
    thinking: before.thinking + frame.thinking,
    samples: nextSamples(before.samples, run),
    startedAt,
  }
}

/**
 * Build the observable run of one Session. The first subscriber opens the stream and the last one closes it, so a
 * conversation without a running compaction row holds no stream.
 * @param open - opens one reconnecting progress stream.
 * @param failed - receives a terminal stream failure; the state is `null` from then on, so rows keep their native text.
 * @returns the observable run; `null` before the first run frame and after the stream closed.
 */
export function createRunSource(
  open: () => ProgressStream,
  failed: (error: unknown) => void,
): ObservableSnapshot<LiveRun | null> {
  const state = createSnapshotStore<LiveRun | null>(null)
  const start = (): (() => void) => {
    const lifetime = { stopped: false }
    const stream = open()
    void (async () => {
      try {
        for await (const item of stream) {
          if (lifetime.stopped) return
          item.accept()
          state.set(applyFrame(state.getSnapshot(), item.value, performance.now()))
        }
      } catch (error) {
        if (lifetime.stopped) return
        state.set(null)
        failed(error)
      }
    })()
    return () => {
      lifetime.stopped = true
      state.set(null)
      void stream.dispose()
    }
  }
  let subscribers = 0
  let stop: (() => void) | undefined
  return {
    getSnapshot: () => state.getSnapshot(),
    subscribe: (listener) => {
      const unsubscribe = state.subscribe(listener)
      subscribers += 1
      stop ??= start()
      let subscribed = true
      return () => {
        if (!subscribed) return
        subscribed = false
        unsubscribe()
        subscribers -= 1
        if (subscribers > 0) return
        stop?.()
        stop = undefined
      }
    },
  }
}
