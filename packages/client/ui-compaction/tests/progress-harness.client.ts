/** Shared run fixtures and a scripted progress stream. */

import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { CompactionProgressFrame, CompactionRunRequest, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { en, zh, type ProgressTranslate } from '../src/client/progress/locales.ts'

export const t: ProgressTranslate = makeTranslate(en, commonEn)
export const tZh: ProgressTranslate = makeTranslate(zh, commonZh)

export const REQUEST: CompactionRunRequest = {
  provider: 'deepseek', model: 'deepseek-v4-flash', reason: 'initial', attempt: 1,
  inputTokens: 118_000, maxOutputTokens: 20_000, precomputed: false,
}

/** Four seconds into the summary of a 128K conversation. */
export const WRITING: CompactionRunStatus = {
  compactionId: 'compaction-1' as CompactionRunStatus['compactionId'],
  trigger: 'pressure',
  stage: 'writing',
  startedAt: 1_700_000_000_000,
  elapsedMs: 4_000,
  stageStartedMs: { preparing: 0, waiting: 300, thinking: 1_300, writing: 2_500 },
  contextTokens: 128_000,
  shadowedTokens: 110_000,
  shadowedItems: 214,
  contextWindow: 200_000,
  thresholdTokens: 128_000,
  request: REQUEST,
  usage: { inputTokens: 118_000, outputTokens: 1_000, exact: false },
}

/** The same compaction after the checkpoint landed. */
export const DONE: CompactionRunStatus = {
  ...WRITING,
  stage: 'done',
  elapsedMs: 12_000,
  stageStartedMs: { ...WRITING.stageStartedMs, committing: 11_500, done: 12_000 },
  contextTokensAfter: 20_000,
  usage: { inputTokens: 118_400, cachedInputTokens: 106_560, outputTokens: 2_000, reasoningTokens: 500, exact: true },
}

export const SUMMARY = [
  '## Goal', 'Ship the **live** progress card.', '', '## Steps', '1. Follow the stream', '- Show `usage`',
].join('\n')

/** One Host generation of the progress stream that a test drives by hand. */
export class ScriptedStream {
  private readonly queue: CompactionProgressFrame[] = []
  private wake: (() => void) | undefined
  private finish: { error?: Error } | undefined
  closed = false

  constructor(readonly sessionId: string, readonly signal: AbortSignal) {
    signal.addEventListener('abort', () => { this.wake?.() })
  }

  push(...frames: CompactionProgressFrame[]): void {
    this.queue.push(...frames)
    this.wake?.()
  }

  end(error?: Error): void {
    this.finish = error === undefined ? {} : { error }
    this.wake?.()
  }

  async * read(): AsyncGenerator<CompactionProgressFrame> {
    try {
      while (!this.signal.aborted) {
        const next = this.queue.shift()
        if (next !== undefined) yield next
        else if (this.finish !== undefined) {
          if (this.finish.error !== undefined) throw this.finish.error
          return
        } else await new Promise<void>((resolve) => { this.wake = resolve })
      }
    } finally {
      this.closed = true
    }
  }
}
