/** One compaction folded from its updates: stages, text, and token use. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { CompactionRun } from '../src/run.ts'
import { updates } from './updates.ts'

const { start, request, chunk, text, thinking, commit, end } = updates()

beforeEach(() => { vi.useFakeTimers({ now: 1_700_000_000_000 }) })
afterEach(() => { vi.useRealTimers() })

describe('stages', () => {
  it('follow a compaction from its start to its checkpoint', () => {
    const run = new CompactionRun(start({
      sourceCommandId: brandString<CommandId>('command-1'), contextWindow: 200_000, thresholdTokens: 160_000,
    }))
    expect(run.status()).toEqual({
      compactionId: 'compaction-1', sourceCommandId: 'command-1', trigger: 'manual', stage: 'preparing',
      startedAt: 1_700_000_000_000, elapsedMs: 0, stageStartedMs: { preparing: 0 },
      contextTokens: 120_000, shadowedTokens: 100_000, shadowedItems: 42, contextWindow: 200_000, thresholdTokens: 160_000,
      usage: { inputTokens: 0, outputTokens: 0, exact: false },
    })

    const stages: string[] = []
    const step = (ms: number, update: Parameters<CompactionRun['apply']>[0]): boolean => {
      vi.advanceTimersByTime(ms)
      const urgent = run.apply(update)
      stages.push(run.status().stage)
      return urgent
    }
    expect(step(10, request({ maxOutputTokens: 32_000 }))).toBe(true)
    expect(step(500, thinking('Look back.'))).toBe(true)
    expect(step(100, thinking(' Pick facts.'))).toBe(false)
    expect(step(1_000, text('# Summary'))).toBe(true)
    expect(step(100, text('\nDone so far.'))).toBe(false)
    expect(step(200, commit())).toBe(true)
    expect(step(5, end({ contextTokens: 30_000 }))).toBe(true)
    expect(stages).toEqual(['waiting', 'thinking', 'thinking', 'writing', 'writing', 'committing', 'done'])
    expect(run.ended).toBe(true)
    expect(run.text).toBe('# Summary\nDone so far.')
    expect(run.thinking).toBe('Look back. Pick facts.')

    vi.advanceTimersByTime(60_000)
    const status = run.status()
    // The time stops with the transaction, however late a follower reads the last frame.
    expect(status.elapsedMs).toBe(1_915)
    expect(status.stageStartedMs).toEqual({ preparing: 0, waiting: 10, thinking: 510, writing: 1_610, committing: 1_910, done: 1_915 })
    expect(status.contextTokensAfter).toBe(30_000)
    expect(status.request).toEqual({
      provider: 'openai', model: 'gpt-x', reason: 'initial', attempt: 1, inputTokens: 101_000, maxOutputTokens: 32_000, precomputed: false,
    })
  })

  it('end in failure with its text', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    run.apply(end({ error: 'The model is overloaded.' }))
    expect(run.status()).toMatchObject({ stage: 'failed', error: 'The model is overloaded.' })
    expect(run.status()).not.toHaveProperty('contextTokensAfter')
  })

  it('report reasoning that the provider keeps to itself', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    expect(run.apply(chunk({ type: 'block-start', index: 0, blockType: 'reasoning' }))).toBe(true)
    expect(run.status().stage).toBe('thinking')
    expect(run.apply(chunk({ type: 'block-start', index: 1, blockType: 'text' }))).toBe(false)
    expect(run.status().stage).toBe('thinking')
  })
})

describe('streamed text', () => {
  it('starts over with each request', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    run.apply(thinking('First thoughts'))
    run.apply(text('Half a summary'))
    run.apply(chunk({ type: 'usage', usage: { inputTokens: 9, outputTokens: 9 } }))
    run.apply(request({ reason: 'fallback-model', model: 'gpt-y', inputTokens: 50_000 }))
    expect([run.text, run.thinking]).toEqual(['', ''])
    expect(run.status()).toMatchObject({
      stage: 'waiting', request: { attempt: 2, model: 'gpt-y', reason: 'fallback-model' },
      usage: { inputTokens: 50_000, outputTokens: 0, exact: false },
    })
    run.apply(text('Whole summary'))
    expect(run.text).toBe('Whole summary')
  })

  it('separates blocks and takes a block that arrives without deltas', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    run.apply(text('One', 0))
    run.apply(chunk({ type: 'block-end', index: 0, block: { type: 'text', text: 'One' } }))
    run.apply(chunk({ type: 'block-end', index: 1, block: { type: 'reasoning', text: 'Hm' } }))
    run.apply(chunk({ type: 'block-end', index: 2, block: { type: 'text', text: 'Two' } }))
    expect(run.text).toBe('One\n\nTwo')
    expect(run.thinking).toBe('Hm')
  })

  it('ignores empty deltas and tool calls', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    const { revision } = run
    const id = brandString<ToolCallId>('call')
    run.apply(text(''))
    run.apply(chunk({ type: 'tool-call-delta', index: 3, id, name: 'read', argumentsDelta: '{}' }))
    run.apply(chunk({ type: 'block-end', index: 3, block: { type: 'tool-call', id, name: 'read', arguments: '{}' } }))
    expect(run.revision).toBe(revision)
    expect(run.status()).toMatchObject({ stage: 'waiting', usage: { outputTokens: 0 } })
  })
})

describe('token use', () => {
  it('is an estimate until the complete response reports it', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    run.apply(text('x'.repeat(400)))
    expect(run.status().usage).toEqual({ inputTokens: 101_000, outputTokens: 104, exact: false })

    // An early report knows the input and counts only the first output token.
    run.apply(chunk({ type: 'usage', usage: { inputTokens: 1_000, cacheReadTokens: 99_000, cacheWriteTokens: 500, outputTokens: 1 } }))
    expect(run.status().usage).toEqual({ inputTokens: 100_500, cachedInputTokens: 99_000, outputTokens: 104, exact: false })
    run.apply(chunk({ type: 'usage', usage: { inputTokens: 1_000, outputTokens: 150 } }))
    expect(run.status().usage).toEqual({ inputTokens: 1_000, outputTokens: 150, exact: false })

    run.apply(chunk({ type: 'usage', usage: { inputTokens: 1_000, cacheReadTokens: 99_000, outputTokens: 90, reasoningTokens: 20 } }))
    run.apply(chunk({ type: 'finish', reason: { kind: 'stop' } }))
    expect(run.status().usage).toEqual({
      inputTokens: 100_000, cachedInputTokens: 99_000, outputTokens: 90, reasoningTokens: 20, exact: true,
    })
  })

  it('stays an estimate when the provider reports nothing', () => {
    const run = new CompactionRun(start())
    run.apply(request())
    run.apply(thinking('x'.repeat(40)))
    run.apply(text('x'.repeat(40)))
    run.apply(chunk({ type: 'finish', reason: { kind: 'stop' } }))
    expect(run.status().usage).toEqual({ inputTokens: 101_000, outputTokens: 28, exact: false })
  })
})
