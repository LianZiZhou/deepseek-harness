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
  contextWindow = 1_000_000, output, size, reply = 'short summary', tools = 0, said = 0, ratio, next, ...config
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
  /** Context window of a second model, `next/next`. */
  next?: number
} = {}) {
  const talk = new ScriptedAdapter(typeof reply === 'string' ? writes(reply) : reply, {
    context: { contextWindow }, ...output === undefined ? {} : { defaultMaxTokens: output },
  })
  const run = await harness({
    talk,
    ...next === undefined ? {} : { next: new ScriptedAdapter(writes(''), { context: { contextWindow: next }, defaultMaxTokens: 8_000 }) },
  }, config)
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
    ['the threshold of a 200,000-token window', { contextWindow: 200_000 }, 4, 12_000, 160_000],
    ['the threshold of a 128,000-token window', { contextWindow: 128_000 }, 4, 12_000, 90_154],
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
    expect(starts(run.progress)).toBeLessThan(20)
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
      'a chosen size whose room a summary fills to more than half',
      { size: 20_000, output: 32_000, tools: 12_000, said: 4_000, reply: 's'.repeat(24_000) }, 1, 200, 60,
    ],
    [
      'a chosen size whose room a summary fills to two thirds beside a short message',
      { size: 10_000, tools: 12_000, said: 150, reply: 's'.repeat(13_200) }, 1, 300, 60,
    ],
    [
      'a chosen size whose room a summary leaves no quarter free beside what the user said',
      { size: 10_000, tools: 8_000, said: 300, reply: 's'.repeat(13_000) }, 1, 300, 60,
    ],
    [
      'a chosen size whose room a summary fills to more than half as the provider counts',
      { size: 40_000, tools: 8_000, said: 8_000, ratio: 2, reply: 's'.repeat(28_000) }, 1, 200, 60,
    ],
    [
      'a chosen size when the provider counts more than the estimate',
      { size: 40_000, tools: 8_000, said: 8_000, ratio: 2.4 }, 1, 600, 60,
    ],
    [
      'steps that read 16,000 tokens each',
      { contextWindow: 128_000, output: 8_000, tools: 12_000, said: 20_000, reply: 's'.repeat(12_000) }, 2, 8_000, 28,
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
    ['the threshold of a 200,000-token window', { contextWindow: 200_000 }, 156_000],
  ])('starts at %s when the provider counts more than the estimate', async (_case, model, bound) => {
    const run = await longTurn({ ...model, output: 32_000, tools: 8_000, ratio: 2.4 })

    for (let step = 1; step <= 60 && starts(run.progress) === 0; step += 1) {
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
    // The summary request repeats the tool schemas and the history: 18,000 estimated tokens at 2.4.
    const request = run.progress.find(update => update.kind === 'request')
    expect(request?.inputTokens).toBeGreaterThan(43_000)
    expect(request?.inputTokens).toBeLessThan(45_000)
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

  it('takes the budget of a kept tail in the tokens the provider counts', async () => {
    const run = await longTurn({
      contextWindow: 128_000, output: 8_000, tools: 10_000, said: 300, retainTail: true, ratio: 2.4, reply: 's'.repeat(6_000),
    })

    for (let step = 1; step <= 40; step += 1) {
      run.call(2, 3_000)
      await run.check()
    }

    // The tail of 19,200 tokens holds two steps, which leave the history room for several more.
    expect(run.warnings).toEqual([])
    expect(run.talk.requests.length).toBeLessThan(20)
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

  it.each([
    ['a history of less than an eighth of the threshold', 18_000, false],
    ['a larger history', 23_000, true],
  ])('decides by the threshold whether to summarize %s beside unread results that fill the window', async (_case, history, summarized) => {
    const run = await longTurn({ contextWindow: 200_000, output: 8_000 })
    ask(run.session, history - run.total())
    run.call(1, 10)
    run.call(5, 32_000)

    // An eighth of the 160,000-token threshold is 20,000 tokens.
    expect(await run.check()).toBe(summarized)
  })

  it.each([
    ['the summary request', 8_000, 161_770],
    ['the output of the model', 64_000, 136_000],
  ])('summarizes at the largest size that leaves room for %s when unread results leave less than half of the threshold', async (
    _case, output, largest,
  ) => {
    const run = await longTurn({ contextWindow: 200_000, output })
    ask(run.session, 45_000)
    run.call(1, 10)
    run.call(5, 23_000)

    // Half of the threshold for the history would allow 178,000 tokens, more than the window has room for.
    expect(await run.check()).toBe(true)

    expect(run.progress[0]).toMatchObject({ kind: 'start', thresholdTokens: largest })
    expect(run.session.surface.nodes).toEqual(expect.arrayContaining([...run.unread()]))
    expect(run.warnings).toEqual([])
  })

  it('cuts results instead of requesting a summary when they free enough as the provider counts them', async () => {
    const run = await longTurn({ size: 100_000, tools: 8_000, ratio: 2.4 })
    for (let step = 1; step <= 30 && cutResults(run.session.snapshotEvents()).length === 0; step += 1) {
      run.call(1, 3_000)
      expect(await run.check()).toBe(false)
    }

    // The provider counts 2.4 tokens for each estimated one a cut frees, so six of the older results are enough.
    expect(cutResults(run.session.snapshotEvents())).toHaveLength(6)
    expect(run.talk.requests).toEqual([])
  })

  it.each([
    ['repeats every user message when the checkpoint takes less than half of the room', 6_000, true],
    ['shortens the user messages when the checkpoint takes more than half of the room', 12_500, false],
  ])('%s', async (_case, said, whole) => {
    const run = await longTurn({
      contextWindow: 100_000, output: 8_000, headroomTokens: 52_000, tools: 10_000, quoteTokens: 0, userMessageTokens: 20_000,
      reply: 's'.repeat(24_000),
    })
    ask(run.session, said)
    do run.call(1, 1_000)
    while (!await run.check())

    expect(checkpointText(run.session).includes('q'.repeat(said * 4 - 100))).toBe(whole)
  })

  it('cuts unread results on a model switch when they leave a checkpoint less than a quarter of the threshold', async () => {
    const run = await longTurn({ auto: true, headroomTokens: 52_000, next: 100_000 })
    ask(run.session, 8_000)
    run.call(1, 10)
    run.call(3, 11_000)

    await preStep(run.ctx, run.agent, { provider: 'next', model: 'next' })

    // The new model compacts at 40,000 tokens. The results alone take 33,000 of them.
    expect(cutResults(run.session.snapshotEvents())).toEqual(run.unread())
    expect(run.talk.requests).toEqual([])
  })

  it('repeats the words of the user in the room that cut results leave on a model switch', async () => {
    const run = await longTurn({
      auto: true, headroomTokens: 62_000, next: 100_000, userMessageTokens: 20_000, quoteTokens: 0,
    })
    ask(run.session, 45_000)
    run.call(1, 10)
    run.call(3, 8_500)

    await preStep(run.ctx, run.agent, { provider: 'next', model: 'next' })

    // The new model compacts at 30,000 tokens, of which the unread results took 25,500 before they were cut.
    expect(cutResults(run.session.snapshotEvents())).toEqual(run.unread())
    expect(run.talk.requests).toHaveLength(1)
    expect(checkpointText(run.session).length).toBeGreaterThan(40_000)
  })

  it('keeps the results of a kept tail whole and summarizes the rest', async () => {
    const run = await longTurn({ contextWindow: 200_000, retainTail: true })
    for (let step = 1; step <= 4; step += 1) {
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

  it('repeats what the user said again at the step after results filled the window', async () => {
    const run = await longTurn({
      contextWindow: 64_000, output: 4_000, headroomTokens: 8_192, maxTokens: 8_192, minSummaryTokens: 4_096,
      tools: 8_000, said: 300, reply: 's'.repeat(6_000),
    })
    for (let step = 1; step <= 6; step += 1) run.call(1, 1_000)
    run.call(5, 10_000)
    expect(await run.check()).toBe(true)
    expect(checkpointText(run.session)).not.toContain('q'.repeat(1_200))

    // Cutting the five results would free enough by itself, but the checkpoint would stay without the user's words.
    run.call(1, 1_000)
    expect(await run.check()).toBe(true)
    expect(checkpointText(run.session)).toContain('q'.repeat(1_200))

    expect(run.warnings).toEqual([])
  })

  it('repeats the older words of the user again when only the newest had room', async () => {
    const run = await longTurn({
      contextWindow: 64_000, output: 4_000, headroomTokens: 8_192, maxTokens: 8_192, minSummaryTokens: 4_096,
      tools: 8_000, reply: 's'.repeat(6_000),
    })
    for (let message = 1; message <= 8; message += 1) ask(run.session, 300)
    for (let step = 1; step <= 4; step += 1) run.call(1, 1_000)
    run.call(4, 9_500)
    expect(await run.check()).toBe(true)
    expect(checkpointText(run.session)).toMatch(/user messages left out[^]*q{1200}/)

    do run.call(1, 1_000)
    while (run.total() < 51_200)
    expect(await run.check()).toBe(true)
    expect(checkpointText(run.session)).toMatch(/(\[User\] q{1200}\n\n){7}\[User\] q{1200}\n/)
  })

  it.each([
    ['the configuration repeats none', { userMessageTokens: 0 }, 300, 6, 5, 10_000],
    ['the checkpoint had room for them', {}, 300, 8, 3, 11_000],
    ['they exceed their budget in any checkpoint', { userMessageTokens: 1_000 }, 3_000, 45, 1, 1_000],
  ])('requests no summary for the words of the user when %s', async (_case, config, said, steps, count, size) => {
    const run = await longTurn({
      contextWindow: 64_000, output: 4_000, headroomTokens: 8_192, maxTokens: 8_192, minSummaryTokens: 4_096,
      tools: 8_000, said, reply: 's'.repeat(6_000), quoteTokens: 0, ...config,
    })
    for (let step = 1; step <= steps; step += 1) run.call(1, 1_000)
    run.call(count, size)
    expect(await run.check()).toBe(true)

    if (run.total() < 40_000) run.call(4, 11_000)
    do run.call(1, 1_000)
    while (run.total() < 51_200)
    expect(await run.check()).toBe(false)
    expect(run.talk.requests).toHaveLength(1)
    expect(cutResults(run.session.snapshotEvents()).length).toBeGreaterThan(0)
  })

  it('waits for room before it repeats the words of the user again', async () => {
    const run = await longTurn({
      contextWindow: 64_000, output: 4_000, headroomTokens: 8_192, maxTokens: 8_192, minSummaryTokens: 4_096,
      tools: 8_000, said: 300, reply: 's'.repeat(6_000),
    })
    for (let step = 1; step <= 6; step += 1) run.call(1, 1_000)
    run.call(5, 10_000)
    expect(await run.check()).toBe(true)

    // The next results leave a checkpoint too little room as well, and cutting the read ones is enough.
    run.call(3, 10_300)
    expect(await run.check()).toBe(false)
    expect(cutResults(run.session.snapshotEvents())).toHaveLength(5)
    expect(run.talk.requests).toHaveLength(1)

    do run.call(1, 1_000)
    while (run.total() < 51_200)
    expect(await run.check()).toBe(true)
    expect(checkpointText(run.session)).toContain('q'.repeat(1_200))
  })

  it('gives what the user said the share of a quote that is not written', async () => {
    const run = await longTurn({ size: 20_000, tools: 16_000, said: 1_500, quoteTokens: 0, reply: 's'.repeat(12_000) })
    do run.call(1, 300)
    while (!await run.check())

    // The summary leaves about 6,400 of 9,700 tokens. Half of them hold all 2,500 that the user said; a quarter would not.
    expect(checkpointText(run.session)).toContain('q'.repeat(4_000))
    expect(checkpointText(run.session)).toContain('q'.repeat(6_000))
  })

  it.each([
    ['gives what the user said the share of a quote whose newest step is too large', 2_500, 3, 700, false],
    ['leaves out a quote beside which nothing the user said fits', 3_200, 1, 300, true],
  ])('%s', async (_case, summary, count, step, cut) => {
    const run = await longTurn({ size: 10_000, tools: 6_000, said: 750, reply: 's'.repeat(summary * 4) })
    do run.call(count, step)
    while (!await run.check())

    expect(checkpointText(run.session)).toContain('q'.repeat(1_200))
    expect(checkpointText(run.session).includes('user messages left out')).toBe(cut)
    expect(checkpointText(run.session)).not.toContain('<recent-messages>')
  })

  it.each(Array.from({ length: 17 }, (_, index) => 2_400 + 100 * index))(
    'repeats what the user said beside a summary of %i tokens in a room of 5,000', async (summary) => {
      const run = await longTurn({ size: 10_000, tools: 8_000, said: 300, reply: 's'.repeat(summary * 4) })
      do run.call(1, 300)
      while (!await run.check())

      expect(checkpointText(run.session)).toContain('q'.repeat(1_200))
    },
  )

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

  it('starts a background summary later when a kept tail raises the size', async () => {
    const run = await longTurn({
      contextWindow: 100_000, output: 8_000, headroomTokens: 52_000, tools: 20_000, retainTail: true, retainTokens: 8_000,
      enablePrecompute: true,
    })
    const scheduled: number[] = []
    while (run.total() < 48_000) {
      ask(run.session, 1_000)
      run.call(1, 1)
      if (await run.engine.maybeSchedulePrecompute(run.agent, 'after_turn')) scheduled.push(run.total())
    }

    // Without the tail the tool schemas leave half of the 40,000-token threshold, and the start would stay at 35,000.
    expect(scheduled[0]).toBeGreaterThan(42_000)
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

  it.each([
    ['a third of the room', 12_000, 200, 70],
    ['seven tenths of the room', 28_000, 200, 70],
  ])('never pauses when a background summary of %s leaves newer messages beside its checkpoint', async (_case, summary, size, steps) => {
    const run = await longTurn({
      auto: true, enablePrecompute: true, output: 32_000, tools: 12_000, said: 4_000, size: 20_000, reply: 's'.repeat(summary),
    })

    for (let step = 1; step <= steps; step += 1) {
      run.call(1, size)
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

  it('saves the size after a model switch in the estimated tokens of a model without a count', async () => {
    const run = await longTurn({ auto: true, headroomTokens: 52_000, next: 100_000, ratio: 2.4 })
    ask(run.session, 45_000)
    run.call(1, 10)
    run.call(1, 1_000)

    await preStep(run.ctx, run.agent, { provider: 'next', model: 'next' })

    const summary = run.session.snapshotEvents().findLast(event => event.type === 'compaction/summary')
    expect(summary?.type === 'compaction/summary' && summary.data.contextTokens).toMatchObject({
      after: expect.closeTo(run.ctx.tokenMeter.measure(run.session).surfaceTokens, -3) as number,
    })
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

  it('keeps the pause of a size when overflow recovery leaves the history too little room', async () => {
    const run = await longTurn({
      size: 20_000, tools: 30_000, maxPressureFailures: 1, userMessageTokens: 0, quoteTokens: 0, reply: 's'.repeat(56_000),
    })
    ask(run.session, 20_000)
    run.call(1, 10)
    await expect(run.check()).rejects.toThrow('compaction still above threshold')
    ask(run.session, 20_000)
    run.call(1, 10)

    expect(await run.engine.compactIfNeeded(run.agent, 'context-overflow', SIGNAL)).not.toBeNull()

    ask(run.session, 20_000)
    run.call(1, 10)
    expect(await run.check()).toBe(false)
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
