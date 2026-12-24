import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { BasicCompactionConfig } from '../src/index.ts'
import { agentOf, ask, conversation, harness, inTurn, preStep, ScriptedAdapter, TALK, writes } from './scripted-engine.ts'
import type { Reply } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal

/** One long turn on a model, with the shipped pruner. Sizes are estimated tokens. */
async function longTurn({
  contextWindow = 1_000_000, output, size, reply = 'short summary', tools = 0, said = 0, ratio, ...config
}: BasicCompactionConfig & {
  contextWindow?: number
  /** Default output cap of the model. */
  output?: number
  /** Size the user chose. */
  size?: number
  reply?: string | Reply
  /** Size of the tool schemas. */
  tools?: number
  /** Size of the user message that opens the turn. */
  said?: number
  /** Provider tokens per estimated token; without it the responses report no usage. */
  ratio?: number
} = {}) {
  const talk = new ScriptedAdapter(typeof reply === 'string' ? writes(reply) : reply, {
    context: { contextWindow }, ...output === undefined ? {} : { defaultMaxTokens: output },
  })
  const run = await harness({ talk }, config)
  void new ToolResultPruner(run.ctx)
  const session = await conversation(run.ctx, 2_000)
  if (tools > 0) {
    session.append('request/header', {
      reason: 'change',
      header: { config: TALK, tools: [{ name: 'read', description: 'd'.repeat(tools * 4), parameters: { type: 'object' } }] },
    })
  }
  session.append('request/context', { ...TALK, contextWindow })
  if (said > 0) ask(session, said)
  if (size !== undefined) run.control.sizes['talk/talk'] = { kind: 'tokens', tokens: size }
  const agent = agentOf(session)
  let steps = 0
  let unread: readonly SessionSeq[] = []
  let largest = 0
  return {
    ...run,
    agent,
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
      const estimated = tools + run.ctx.tokenMeter.measure(session).surfaceTokens
      session.append('step/start', { turn: 2, step })
      session.append('assistant/message', {
        turn: 2, step, stream: [],
        ...ratio === undefined ? {} : { usage: { inputTokens: Math.round(estimated * ratio), outputTokens: 0 } },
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

/** Text of the checkpoint that opens the surface. */
function checkpointText(session: Session): string {
  const checkpoint = session.snapshotEvents().findLast(event => event.type === 'user/message' && event.surfaceOp !== 'append')
  if (checkpoint?.type !== 'user/message') throw new Error('the session holds no checkpoint')
  return checkpoint.data.content.map(block => block.type === 'text' ? block.text : '').join('')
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

  it.each([
    ['a chosen size', { output: 32_000, tools: 8_000, said: 4_000, size: 20_000, reply: 's'.repeat(20_000) }, 2, 600, 40],
    [
      'a chosen size beside a summary that takes most of the room',
      { output: 32_000, tools: 8_000, said: 4_000, size: 20_000, quoteTokens: 0, reply: 's'.repeat(24_000) }, 2, 600, 40,
    ],
    [
      'the threshold of a 128,000-token window',
      { contextWindow: 128_000, output: 8_000, tools: 20_000, said: 20_000, reply: 's'.repeat(12_000) }, 2, 600, 70,
    ],
    [
      'steps that read 16,000 tokens each',
      { contextWindow: 128_000, output: 8_000, tools: 12_000, said: 20_000, reply: 's'.repeat(12_000) }, 2, 8_000, 14,
    ],
  ])('never pauses while a checkpoint repeats long user messages at %s', async (_case, options, count, size, steps) => {
    const run = await longTurn(options)

    for (let step = 1; step <= steps; step += 1) {
      run.call(count, size)
      await run.check()
    }

    expect(run.warnings).toEqual([])
    expect(starts(run.progress)).toBeGreaterThan(1)
    expect(checkpointText(run.session)).toContain('<user-messages>')
  })

  it.each([
    ['a chosen size', { size: 100_000 }, 105_000],
    ['the threshold of a 200,000-token window', { contextWindow: 200_000 }, 107_000],
  ])('starts at %s when the provider counts more than the estimate', async (_case, model, bound) => {
    const run = await longTurn({ ...model, output: 32_000, tools: 8_000, ratio: 2.4 })

    for (let step = 1; step <= 40 && starts(run.progress) === 0; step += 1) {
      run.call(1, 1_000)
      await run.check()
    }

    // The provider counts 2.4 tokens for each estimated one, also in the tool schemas and the history.
    expect(starts(run.progress)).toBe(1)
    const [start] = run.progress
    expect(start).toMatchObject({ kind: 'start', trigger: 'pressure' })
    expect(start?.kind === 'start' && start.thresholdTokens).toBeLessThan(bound)
    expect(run.largest()).toBeLessThan(bound)
  })

  it('compares the history with the last answered request, not with the results after it', async () => {
    const run = await longTurn({ size: 40_000, tools: 8_000, said: 8_000, ratio: 2.4 })
    run.call(1, 10)
    run.call(4, 12_000)

    // The provider counts 24,000 tokens of history beside 67,000 that stay; 20,000 are its share.
    expect(await run.check()).toBe(true)
    expect(run.warnings).toEqual([])
  })

  it('counts a kept tail as part of the request that stays', async () => {
    const run = await longTurn({
      contextWindow: 100_000, output: 8_000, headroomTokens: 52_000, tools: 20_000, retainTail: true, retainTokens: 8_000,
    })
    while (run.total() < 44_000) {
      run.call(1, 10)
      ask(run.session, 1_000)
    }
    expect(await run.check()).toBe(false)

    while (run.total() < 50_000) {
      run.call(1, 10)
      ask(run.session, 1_000)
    }
    expect(await run.check()).toBe(true)
    expect(run.warnings).toEqual([])
  })

  it('requests no summary of a small history beside unread results that fill the window', async () => {
    const run = await longTurn({ contextWindow: 64_000, output: 8_000, tools: 6_000, size: 40_000 })

    run.call(3, 11_000)
    expect(await run.check()).toBe(false)
    expect(run.talk.requests).toEqual([])

    for (let round = 1; round <= 4; round += 1) {
      run.call(3, 11_000)
      await run.check()
      for (let step = 1; step <= 4; step += 1) {
        run.call(1, 1_000)
        await run.check()
      }
    }

    expect(run.warnings).toEqual([])
  })

  it('summarizes at the largest size of the window when unread results leave less than half of the threshold', async () => {
    const run = await longTurn({ contextWindow: 200_000, output: 8_000 })
    ask(run.session, 45_000)
    run.call(1, 10)
    run.call(5, 23_000)

    // Half of the threshold for the history would allow 178,000 tokens, more than the window has room for.
    expect(await run.check()).toBe(true)

    expect(run.progress[0]).toMatchObject({ kind: 'start', thresholdTokens: 161_770 })
    expect(run.session.surface.nodes).toEqual(expect.arrayContaining([...run.unread()]))
    expect(run.warnings).toEqual([])
  })

  it('keeps the results of a kept tail whole and summarizes the rest', async () => {
    const run = await longTurn({ contextWindow: 200_000, retainTail: true })
    for (let step = 1; step <= 3; step += 1) {
      ask(run.session, 24_000)
      run.call(1, 10)
    }
    for (let step = 1; step <= 8; step += 1) run.call(1, 8_000)

    expect(await run.check()).toBe(true)

    expect(cutResults(run.session.snapshotEvents())).toEqual([])
    expect(run.talk.requests).toHaveLength(1)
    const kept = run.session.surface.nodes.filter(seq => run.session.eventAt(seq)?.type === 'tool/result')
    expect(kept.length).toBeGreaterThan(1)
  })

  it('repeats what the user said in a checkpoint beside unread results that exceed the size', async () => {
    const run = await longTurn({ size: 40_000 })
    for (let step = 1; step <= 3; step += 1) {
      ask(run.session, 8_000)
      run.call(1, 10)
    }
    run.call(4, 12_000)

    expect(await run.check()).toBe(true)

    expect(checkpointText(run.session)).toMatch(/<user-messages>[^]*q{4000}/)
  })

  it('gives what the user said the share of a quote that is not written', async () => {
    const run = await longTurn({ size: 20_000, tools: 16_000, said: 1_500, quoteTokens: 0, reply: 's'.repeat(12_000) })
    do run.call(1, 300)
    while (!await run.check())

    // The summary leaves about 6,400 of 9,700 tokens. Half of them hold all 2,500 that the user said; a quarter would not.
    expect(checkpointText(run.session)).toContain('q'.repeat(4_000))
    expect(checkpointText(run.session)).toContain('q'.repeat(6_000))
  })

  it('starts a background summary as much later as the compaction itself', async () => {
    const run = await longTurn({ size: 40_000, tools: 30_000, enablePrecompute: true })
    const starts: [number, boolean][] = []
    while (run.total() < 49_000) {
      ask(run.session, 1_000)
      run.call(1, 1)
      starts.push([run.total(), await run.engine.maybeSchedulePrecompute(run.agent, 'after_turn')])
    }

    // Tool schemas of 30,000 tokens raise the size from 40,000 to about 50,000.
    const first = starts.find(([, scheduled]) => scheduled)
    expect(first?.[0]).toBeGreaterThan(45_000)
    expect(first?.[0]).toBeLessThan(49_500)
  })

  it('uses a background summary beside unread results that exceed the size', async () => {
    const run = await longTurn({ size: 40_000, enablePrecompute: true })
    for (let step = 1; step <= 4; step += 1) {
      ask(run.session, 9_000)
      run.call(1, 10)
    }
    expect(await run.engine.maybeSchedulePrecompute(run.agent, 'after_turn')).toBe(true)
    await expect.poll(() => run.talk.requests.length).toBe(1)
    await new Promise(resolve => setImmediate(resolve))
    run.call(4, 12_000)

    expect(await run.check()).toBe(true)

    expect(run.talk.requests).toHaveLength(1)
    expect(run.session.surface.nodes).toEqual(expect.arrayContaining([...run.unread()]))
  })

  it('never pauses when background summaries leave newer messages beside their checkpoint', async () => {
    const run = await longTurn({
      auto: true, enablePrecompute: true, output: 32_000, tools: 12_000, said: 4_000, size: 20_000, reply: 's'.repeat(12_000),
    })

    for (let step = 1; step <= 70; step += 1) {
      run.call(1, 200)
      for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve))
      await preStep(run.ctx, run.agent)
    }

    expect(starts(run.progress)).toBeGreaterThan(4)
    expect(run.warnings).toEqual([])
  })

  it('saves the size after a compaction as the provider counts it', async () => {
    const run = await longTurn({ size: 40_000, tools: 8_000, said: 8_000, ratio: 2.4 })
    run.call(1, 10)
    run.call(4, 12_000)

    expect(await run.check()).toBe(true)

    const surface = run.ctx.tokenMeter.measure(run.session).surfaceTokens
    const summary = run.session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    expect(summary?.type === 'compaction/summary' && summary.data.contextTokens).toMatchObject({
      after: expect.closeTo((8_000 + surface) * 2.4, -3) as number,
    })
    expect(run.progress.at(-1)).toMatchObject({ kind: 'end', contextTokens: expect.closeTo((8_000 + surface) * 2.4, -3) as number })
  })

  it('ends the pause after overflow recovery also when the provider counts more than the estimate', async () => {
    const run = await longTurn({
      contextWindow: 200_000, output: 8_000, size: 20_000, tools: 8_000, maxPressureFailures: 1, ratio: 2.4,
      userMessageTokens: 0, quoteTokens: 0,
      reply: inTurn(writes('s'.repeat(56_000)), writes('short summary')),
    })
    ask(run.session, 20_000)
    run.call(1, 10)
    await expect(run.check()).rejects.toThrow('compaction still above threshold')
    ask(run.session, 20_000)
    run.call(1, 10)
    expect(await run.check()).toBe(false)
    run.call(4, 16_000)

    expect(await run.engine.compactIfNeeded(run.agent, 'context-overflow', SIGNAL)).not.toBeNull()

    ask(run.session, 20_000)
    run.call(1, 10)
    expect(await run.check()).toBe(true)
  })

  it('counts a checkpoint that fills the room as a failure and pauses the size', async () => {
    const run = await longTurn({ size: 20_000, reply: 's'.repeat(56_000), maxPressureFailures: 1 })
    for (let step = 1; step <= 3; step += 1) {
      ask(run.session, 8_000)
      run.call(1, 10)
    }
    run.call(2, 12_000)

    await expect(run.check()).rejects.toThrow(
      /compaction still above threshold \(\d+ estimated tokens >= 34032, where compaction starts for threshold 20000\)/,
    )
    expect(run.talk.requests).toHaveLength(1)

    run.call(1, 10)
    expect(await run.check()).toBe(false)
    expect(run.talk.requests).toHaveLength(1)
    expect(run.warnings).toEqual([expect.stringContaining('is paused after 1 consecutive failure')])
  })

  it('ends the pause of a size when overflow recovery leaves the history enough room', async () => {
    const run = await longTurn({
      size: 20_000, tools: 30_000, maxPressureFailures: 1, userMessageTokens: 0, quoteTokens: 0,
      reply: inTurn(writes('s'.repeat(56_000)), writes('short summary')),
    })
    ask(run.session, 20_000)
    run.call(1, 10)
    await expect(run.check()).rejects.toThrow('compaction still above threshold')
    ask(run.session, 20_000)
    run.call(1, 10)
    expect(await run.check()).toBe(false)

    expect(await run.engine.compactIfNeeded(run.agent, 'context-overflow', SIGNAL)).not.toBeNull()

    // The tool schemas alone exceed the size, but the history has 10,000 tokens of its own.
    const start = run.progress.findLast(update => update.kind === 'start')
    expect(start?.kind === 'start' && start.thresholdTokens).toBeGreaterThan(40_000)
    ask(run.session, 20_000)
    run.call(1, 10)
    expect(await run.check()).toBe(true)
  })
})
