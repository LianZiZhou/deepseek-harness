import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { BasicCompactionConfig } from '../src/index.ts'
import { agentOf, ask, conversation, harness, ScriptedAdapter, TALK, writes } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal

/** One long turn on a model, with the shipped pruner. */
async function longTurn({ contextWindow = 1_000_000, size, reply = 'short summary', ...config }: BasicCompactionConfig & {
  contextWindow?: number
  /** Size the user chose. */
  size?: number
  reply?: string
} = {}) {
  const talk = new ScriptedAdapter(writes(reply), { context: { contextWindow } })
  const run = await harness({ talk }, config)
  void new ToolResultPruner(run.ctx)
  const session = await conversation(run.ctx, 2_000)
  if (size !== undefined) run.control.sizes['talk/talk'] = { kind: 'tokens', tokens: size }
  const agent = agentOf(session)
  let steps = 0
  let unread: readonly SessionSeq[] = []
  let largest = 0
  return {
    ...run,
    session,
    talk,
    total: () => run.ctx.tokenMeter.measure(session).totalTokens,
    /** Largest request so far. */
    largest: () => largest,
    /** Results of the last step, which no response has followed. */
    unread: () => unread,
    /** Call `count` tools whose results hold `tokens` each. */
    call(count: number, tokens: number): void {
      const step = steps += 1
      const calls = Array.from({ length: count }, (_, index) => brandString<ToolCallId>(`call-${step}-${index}`))
      session.append('step/start', { turn: 2, step })
      session.append('assistant/message', {
        turn: 2, step, stream: [],
        message: createAssistantMessage({
          content: calls.map(id => ({ type: 'tool-call', id, name: 'read', arguments: '{}' })), source: TALK,
        }),
      }, { surfaceOp: 'append' })
      unread = calls.map((callId) => {
        session.append('tool/call', { turn: 2, step, callId, name: 'read', arguments: '{}' })
        return session.append('tool/result', {
          turn: 2, step,
          message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(tokens * 4) }], isError: false }),
        }, { surfaceOp: 'append' }).seq
      })
      session.append('step/end', { turn: 2, step })
    },
    /** The check before the next request. */
    async check(): Promise<boolean> {
      const result = await run.engine.compactIfNeeded(agent, 'pressure', SIGNAL)
      largest = Math.max(largest, run.ctx.tokenMeter.measure(session).totalTokens)
      return result !== null
    },
  }
}

function cutResults(events: readonly SessionEvent[]): SessionSeq[] {
  return events.flatMap(event => event.type === 'compaction/prune' ? [event.data.shadowedRange.start] : [])
}

function starts(progress: readonly CompactionProgressUpdate[]): number {
  return progress.filter(update => update.kind === 'start').length
}

describe('room for the history below a threshold', () => {
  it.each([
    ['a size smaller than one step of results', { size: 40_000 }, 4, 12_000, 72_000],
    ['a size that one step nearly fills', { size: 40_000 }, 3, 8_000, 48_000],
    ['a larger size', { size: 100_000 }, 4, 12_000, 100_000],
    ['the threshold of a 200,000-token window', { contextWindow: 200_000 }, 4, 12_000, 134_464],
    ['the threshold of a 128,000-token window', { contextWindow: 128_000 }, 4, 12_000, 80_000],
  ])('keeps every request of a long turn bounded and every unread result whole at %s', async (_case, model, count, size, bound) => {
    const run = await longTurn({ ...model, reply: 's'.repeat(6_000) })

    for (let step = 1; step <= 40; step += 1) {
      run.call(count, size)
      const before = run.session.seq
      await run.check()
      expect(run.session.surface.nodes).toEqual(expect.arrayContaining([...run.unread()]))
      expect(cutResults(run.session.snapshotEvents().slice(before)).filter(seq => run.unread().includes(seq))).toEqual([])
    }

    expect(run.largest()).toBeLessThan(bound)
    expect(run.warnings).toEqual([])
    // Cutting results that were read takes most of the pressure; a summary follows after several steps.
    expect(starts(run.progress)).toBeGreaterThan(0)
    expect(starts(run.progress)).toBeLessThan(15)
  })

  it('leaves the history alone until it fills half of a size that unread results exceed', async () => {
    const run = await longTurn({ size: 24_000 })
    run.call(4, 12_000)
    expect(await run.check()).toBe(false)
    expect(cutResults(run.session.snapshotEvents())).toEqual([])
    expect(run.total()).toBeGreaterThan(50_000)

    // Those 48,000 tokens are history once the next response has followed them, and cutting them is enough.
    const read = run.unread()
    run.call(4, 12_000)
    expect(await run.check()).toBe(false)

    expect(cutResults(run.session.snapshotEvents())).toEqual(read)
    expect(run.total()).toBeLessThan(48_000 + 12_000)
    expect(run.progress).toEqual([])
  })

  it('cuts the newest results that were read before it asks for a summary', async () => {
    const run = await longTurn({ size: 60_000 })
    for (let step = 1; step <= 6; step += 1) run.call(1, 10_000)
    const results = run.session.snapshotEvents().flatMap(event => event.type === 'tool/result' ? [event.seq] : [])

    expect(await run.check()).toBe(false)

    // 62,000 tokens have to come down to 75% of the room below 60,000; two cut results free enough.
    expect(cutResults(run.session.snapshotEvents())).toEqual(results.slice(0, 2))
    expect(run.talk.requests).toEqual([])
  })

  it('counts a checkpoint that fills the room as a failure', async () => {
    const run = await longTurn({ size: 20_000, reply: 's'.repeat(56_000), maxPressureFailures: 1 })
    for (let step = 1; step <= 3; step += 1) {
      ask(run.session, 8_000)
      run.call(1, 10)
    }
    run.call(2, 12_000)

    await expect(run.check()).rejects.toThrow(/compaction still above threshold \(\d+ estimated tokens >= threshold \d+\)/)
  })
})
