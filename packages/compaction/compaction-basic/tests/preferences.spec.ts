import { describe, expect, it } from 'vitest'
import { compactionInstruction } from '@deepseek-ai/dsh-compaction'
import type { CompactAt, CompactionBalance } from '@deepseek-ai/dsh-compaction'
import { brandString } from '@deepseek-ai/dsh-brand'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import {
  CONTEXT_WINDOW_EXCEEDED_CODE, createAssistantMessage, createToolResultMessage, createUserMessage, IMAGE_OFFLOAD_REQUIRED_CODE,
} from '@deepseek-ai/dsh-llm'
import type { LlmModelReasoningInfo, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import {
  precomputeThresholdTokens, resolveCompactSpec, resolveConfig, resolveFallbackSpec, resolveTargetPolicy,
} from '../src/config.ts'
import {
  agentOf, ask, conversation, exchange, fails, harness, preStep, ScriptedAdapter, TALK, writes,
} from './scripted-engine.ts'
import type { Reply } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal
const tokens = (size: number): CompactAt => ({ kind: 'tokens', tokens: size })
const percent = (size: number): CompactAt => ({ kind: 'percent', percent: size })
const HIGH = brandString<ReasoningEffortId>('high')
const REASONING: LlmModelReasoningInfo = { efforts: [{ id: HIGH, name: 'High' }] }

function summaryOf(session: Session): SessionEvent<'compaction/summary'>['data'] {
  const event = session.snapshotEvents().find(candidate => candidate.type === 'compaction/summary')
  if (event?.type !== 'compaction/summary') throw new Error('the session holds no summary')
  return event.data
}

/** A reply that must not be requested. */
const unused: Reply = () => { throw new Error('this model must not be asked') }

describe('compact-at size chosen by the user', () => {
  const policy = resolveTargetPolicy(resolveConfig(), TALK)

  it('replaces the ratio, the cap, and the free room of the configured threshold', () => {
    expect(resolveCompactSpec(policy, 1_000_000, 32_000).thresholdTokens).toBe(256_000)
    expect(resolveCompactSpec(policy, 1_000_000, 32_000, tokens(272_000)).thresholdTokens).toBe(272_000)
    expect(resolveCompactSpec(policy, 1_000_000, 32_000, percent(90)).thresholdTokens).toBe(900_000)
    // The reply of the next request and the summary, which reads the same history, still have to fit.
    expect(resolveCompactSpec(policy, 1_000_000, 64_000, percent(100)).thresholdTokens).toBe(936_000)
    expect(resolveCompactSpec(policy, 1_000_000, 8_000, percent(100)).thresholdTokens).toBe(961_770)
  })

  it('gives a pressure budget to a window that a configured headroom fills', () => {
    const wide = resolveTargetPolicy(resolveConfig({ headroomTokens: 60_000 }), TALK)
    expect(() => resolveCompactSpec(wide, 64_000, 8_000)).toThrow(/leaving no pressure budget/)
    expect(resolveCompactSpec(wide, 64_000, 8_000, tokens(30_000)).thresholdTokens).toBe(30_000)
    expect(resolveCompactSpec(wide, 64_000, 8_000, percent(80)).thresholdTokens).toBe(34_154)
  })

  it('still refuses a window without room for messages or for a summary', () => {
    expect(() => resolveCompactSpec(policy, 64_000, 64_000, tokens(30_000))).toThrow(/leaving no message budget/)
    expect(() => resolveCompactSpec(policy, 16_000, 1_000, tokens(10_000)))
      .toThrow('the 16000-token context window of talk/talk has no room for a summary of at least 16384 tokens')
  })

  it('shrinks the recent dialogue with the threshold and never enlarges it', () => {
    const quoteAt = (at?: CompactAt): number => resolveCompactSpec(policy, 1_000_000, 0, at).quoteTokens
    expect(quoteAt()).toBe(32_768)
    expect(quoteAt(tokens(256_000))).toBe(32_768)
    expect(quoteAt(tokens(900_000))).toBe(32_768)
    expect(quoteAt(tokens(128_000))).toBe(16_384)
    expect(quoteAt(tokens(16_000))).toBe(2_048)
    // Without a configured threshold to compare with, the window fraction stands in for it.
    const wide = resolveTargetPolicy(resolveConfig({ headroomTokens: 65_536 }), TALK)
    expect(resolveCompactSpec(wide, 64_000, 8_000, tokens(25_600)).quoteTokens).toBe(5_120)
    // The configured threshold is 464 tokens here, so the proportion alone would keep the whole quote.
    expect(resolveCompactSpec(wide, 66_000, 0, tokens(10_000)).quoteTokens).toBe(5_000)
  })

  it('repeats as much of what the user said as a window of the chosen size would', () => {
    const repeatedAt = (contextWindow: number, at?: CompactAt, config = {}): number => (
      resolveCompactSpec(resolveTargetPolicy(resolveConfig(config), TALK), contextWindow, 0, at).userMessageTokens
    )
    expect(repeatedAt(1_000_000)).toBe(16_384)
    expect(repeatedAt(1_000_000, tokens(272_000))).toBe(16_384)
    expect(repeatedAt(1_000_000, tokens(100_000))).toBe(16_000)
    expect(repeatedAt(1_000_000, tokens(40_000))).toBe(6_400)
    // Where the configured threshold is a small part of the window, the proportion to it allows more.
    expect(repeatedAt(128_000, tokens(40_000), { headroomTokens: 65_536 })).toBe(10_491)
    expect(repeatedAt(1_000_000, tokens(40_000), { quoteRatio: 1 })).toBe(16_384)
    expect(repeatedAt(1_000_000, tokens(20_000), { quoteRatio: 1 })).toBe(10_000)
    expect(repeatedAt(1_000_000, tokens(40_000), { userMessageTokens: 0 })).toBe(0)
  })

  it('shrinks a kept tail below the threshold in both of its forms', () => {
    const tail = (config: { retainRatio?: number; retainTokens?: number }): number => {
      const kept = resolveTargetPolicy(resolveConfig({ retainTail: true, ...config }), TALK)
      return resolveCompactSpec(kept, 1_000_000, 0, tokens(80_000)).retainTokens
    }
    expect(tail({})).toBe(16_000)
    expect(tail({ retainTokens: 32_000 })).toBe(10_000)
    expect(tail({ retainTokens: 700_000 })).toBe(40_000)
  })

  it('applies the configured threshold with its own budgets while a smaller size is paused', () => {
    expect(resolveFallbackSpec(policy, 1_000_000, 0, 50_000)).toEqual(resolveCompactSpec(policy, 1_000_000, 0))
    const kept = resolveTargetPolicy(resolveConfig({ retainTail: true }), TALK)
    expect(resolveFallbackSpec(kept, 1_000_000, 0, 50_000)).toMatchObject({ thresholdTokens: 256_000, retainTokens: 51_200 })
  })

  it.each([
    ['the configured threshold is not larger than the paused size', { headroomTokens: 65_536 }, 100_000, 34_464, 65_654],
    ['the window has no room for the configured headroom', { headroomTokens: 65_536 }, 60_000, 12_000, 30_654],
    ['the configured tail does not fit below the configured threshold', { headroomTokens: 65_536, retainTail: true, retainTokens: 140_000 }, 200_000, 12_000, 161_770],
  ])('applies the largest size when %s', (_case, config, contextWindow, paused, largest) => {
    const fallback = resolveFallbackSpec(resolveTargetPolicy(resolveConfig(config), TALK), contextWindow, 0, paused)
    expect(fallback?.thresholdTokens).toBe(largest)
  })

  it('has no size to apply while the largest one is paused', () => {
    expect(resolveFallbackSpec(policy, 60_000, 0, 30_654)).toBeUndefined()
  })

  it('starts the background summary in the shipped proportion to the threshold', () => {
    const early = (at?: CompactAt, precomputeThresholdRatio = 0.7): number => precomputeThresholdTokens(
      { precomputeThresholdRatio }, resolveCompactSpec(policy, 1_000_000, 100_000, at).thresholdTokens,
    )
    expect(early()).toBe(224_000)
    expect(early(tokens(200_000))).toBe(175_000)
    expect(early(tokens(200_000), 0.9)).toBe(200_000)
  })

  it('decides pressure compaction, below and above the configured threshold', async () => {
    // Window 100,000 with 65,536 headroom: the configured threshold is 34,464 tokens.
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control, progress } = await harness({ talk }, { headroomTokens: 65_536 })
    const session = await conversation(ctx, 40_000)
    const agent = agentOf(session)

    control.sizes['talk/talk'] = tokens(50_000)
    expect(await engine.compactIfNeeded(agent, 'pressure', SIGNAL)).toBeNull()
    control.sizes['talk/talk'] = tokens(12_000)
    expect(await engine.compactIfNeeded(agent, 'pressure', SIGNAL)).not.toBeNull()

    expect(progress[0]).toMatchObject({ kind: 'start', contextWindow: 100_000, thresholdTokens: 12_000 })
  })

  it('compacts a window that the configured headroom fills', async () => {
    const talk = new ScriptedAdapter(writes('short summary'), { context: { contextWindow: 60_000 } })
    const { ctx, engine, control } = await harness({ talk }, { headroomTokens: 65_536 })
    const session = await conversation(ctx, 30_000)
    const agent = agentOf(session)

    await expect(engine.compactIfNeeded(agent, 'pressure', SIGNAL)).rejects.toThrow(/leaving no pressure budget/)
    control.sizes['talk/talk'] = percent(50)
    expect(await engine.compactIfNeeded(agent, 'pressure', SIGNAL)).not.toBeNull()
  })

  it('starts the background summary below the chosen size', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk }, { enablePrecompute: true })
    const agent = agentOf(await conversation(ctx, 11_000))

    control.sizes['talk/talk'] = tokens(20_000)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(false)
    control.sizes['talk/talk'] = tokens(12_000)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
  })

  it.each([
    { contextWindow: 128_000, percentage: 90 },
    { contextWindow: 200_000, percentage: 90 },
    { contextWindow: 200_000, percentage: 100 },
    { contextWindow: 1_000_000, percentage: 100 },
  ].flatMap(row => [row, { ...row, reserved: 8_192 }]))(
    'fits the whole history and the longest prompt in the first request at $percentage% of $contextWindow with $reserved reserved',
    async ({ contextWindow, percentage, reserved }: { contextWindow: number; percentage: number; reserved?: number }) => {
      const talk = new ScriptedAdapter(writes('short summary'), {
        context: { contextWindow }, ...reserved === undefined ? {} : { defaultMaxTokens: reserved },
      })
      const { ctx, engine, control, progress } = await harness({ talk })
      control.sizes['talk/talk'] = percent(percentage)
      control.preference = { fallback: true, guidance: 'g'.repeat(20_000) }
      const session = await conversation(ctx, contextWindow / 2)
      const agent = agentOf(session)

      for (let step = 1; await engine.compactIfNeeded(agent, 'pressure', SIGNAL) === null; step += 1) {
        exchange(session, 4_000, 2, step)
      }

      expect(progress.filter(update => update.kind === 'request')).toMatchObject([{ reason: 'initial' }])
      expect(summaryOf(session)).not.toHaveProperty('omittedSeqs')
    },
  )
})

describe('what the user gives up for what', () => {
  /** One step whose only tool result holds `size` tokens. */
  function toolStep(session: Session, size: number, step: number): void {
    const callId = brandString<ToolCallId>(`call-${step}`)
    session.append('step/start', { turn: 2, step })
    session.append('assistant/message', {
      turn: 2, step, stream: [],
      message: createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }], source: TALK }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 2, step,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(size * 4) }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step })
  }

  /** A checkpoint of one session under the given choices. */
  async function checkpointWith(choices: Partial<CompactionBalance>): Promise<string> {
    const { ctx, engine, control } = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    control.choices = { ...control.choices, ...choices }
    const session = await conversation(ctx, 1_000)
    ask(session, 6_000)
    for (let step = 1; step <= 20; step += 1) toolStep(session, 1_000, step)
    expect(await engine.compactIfNeeded(agentOf(session), 'context-overflow', SIGNAL)).not.toBeNull()
    const checkpoint = session.snapshotEvents().findLast(event => event.type === 'user/message')
    return checkpoint?.type === 'user/message'
      ? checkpoint.data.content.map(block => block.type === 'text' ? block.text : '').join('')
      : ''
  }

  it('repeats fewer or no recent messages', async () => {
    const standard = await checkpointWith({ keepRecent: 'standard' })
    const less = await checkpointWith({ keepRecent: 'less' })
    expect(standard).toContain('<recent-messages>')
    expect(less).toContain('<recent-messages>')
    expect(less.length).toBeLessThan(standard.length)
    expect(await checkpointWith({ keepRecent: 'none' })).not.toContain('<recent-messages>')
  })

  it('repeats less of what the user said', async () => {
    const standard = await checkpointWith({ keepRecent: 'none', keepUserMessages: 'standard' })
    const less = await checkpointWith({ keepRecent: 'none', keepUserMessages: 'less' })
    expect(less.length).toBeLessThan(standard.length * 0.8)
    expect(less).toContain('<user-messages>')
  })

  it('writes no summary in the background once the user turned that off', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk }, { enablePrecompute: true, thresholdRatio: 0.3 })
    const agent = agentOf(await conversation(ctx, 29_000))
    control.choices = { ...control.choices, background: false }
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(false)
    control.choices = { ...control.choices, background: true }
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
  })

  it.each([[true, 0], [false, 1]])('with trimming of old tool results %s, requests %i summaries', async (trimToolResults, summaries) => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk }, { thresholdRatio: 0.3 })
    void new ToolResultPruner(ctx)
    control.choices = { ...control.choices, trimToolResults }
    const session = await conversation(ctx, 1_000)
    for (let step = 1; step <= 8; step += 1) toolStep(session, 4_000, step)
    await engine.compactIfNeeded(agentOf(session), 'pressure', SIGNAL)
    expect(talk.requests).toHaveLength(summaries)
    expect(session.snapshotEvents().some(event => event.type === 'compaction/prune')).toBe(trimToolResults)
  })
})

describe('switching to a model with a chosen compact-at size', () => {
  const NEXT = { provider: 'next', model: 'next' }

  it('proceeds when unanswered input alone exceeds that size', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, control, progress } = await harness({ talk, next: new ScriptedAdapter(unused) }, { auto: true })
    const session = await conversation(ctx, 20_000)
    ask(session, 12_000)
    control.sizes['next/next'] = tokens(10_000)

    await expect(preStep(ctx, agentOf(session), NEXT)).resolves.toMatchObject({ kind: 'enter' })

    // The unanswered input leaves the history no room below 10,000 tokens, so compaction starts later.
    expect(progress[0]).toMatchObject({ kind: 'start', trigger: 'model-switch', thresholdTokens: 17_008 })
    expect(progress.at(-1)).toMatchObject({ kind: 'end', contextTokens: summaryOf(session).contextTokens?.after })
  })

  it('cuts results nobody has read when they alone keep the history from fitting', async () => {
    const { ctx } = await harness({
      talk: new ScriptedAdapter(writes('short summary')),
      next: new ScriptedAdapter(unused, { context: { contextWindow: 20_000 } }),
    }, { auto: true, headroomTokens: 4_000, maxTokens: 4_000, minSummaryTokens: 1_000 })
    void new ToolResultPruner(ctx)
    const session = await conversation(ctx, 20_000)
    const calls = ['a', 'b', 'c'].map(id => brandString<ToolCallId>(id))
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', {
      turn: 2, step: 1, stream: [],
      message: createAssistantMessage({ content: calls.map(id => ({ type: 'tool-call', id, name: 'read', arguments: '{}' })), source: TALK }),
    }, { surfaceOp: 'append' })
    for (const callId of calls) {
      session.append('tool/call', { turn: 2, step: 1, callId, name: 'read', arguments: '{}' })
      session.append('tool/result', {
        turn: 2, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(30_000) }], isError: false }),
      }, { surfaceOp: 'append' })
    }
    session.append('step/end', { turn: 2, step: 1 })

    await expect(preStep(ctx, agentOf(session), NEXT)).resolves.toMatchObject({ kind: 'enter' })

    expect(ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(16_000)
  })

  it('leaves results nobody has read whole when only the chosen size is too small for them', async () => {
    const { ctx, control } = await harness({
      talk: new ScriptedAdapter(writes('short summary')),
      next: new ScriptedAdapter(unused, { context: { contextWindow: 200_000 } }),
    }, { auto: true })
    void new ToolResultPruner(ctx)
    control.sizes['next/next'] = tokens(12_000)
    const session = await conversation(ctx, 20_000)
    const callId = brandString<ToolCallId>('a')
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', {
      turn: 2, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }], source: TALK }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step: 1, callId, name: 'read', arguments: '{}' })
    const { seq } = session.append('tool/result', {
      turn: 2, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(160_000) }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step: 1 })

    await expect(preStep(ctx, agentOf(session), NEXT)).resolves.toMatchObject({ kind: 'enter' })

    expect(summaryOf(session).shadowedSeqs).toHaveLength(2)
    expect(session.surface.nodes.at(-1)).toBe(seq)
  })

  it('proceeds without a compaction when nothing can be compacted', async () => {
    const { ctx, control, progress } = await harness({
      talk: new ScriptedAdapter(unused), next: new ScriptedAdapter(unused),
    }, { auto: true })
    const session = await conversation(ctx, 20_000)
    control.sizes['next/next'] = tokens(10_000)
    const { nodes } = session.surface
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'q'.repeat(60_000) }], source: { kind: 'user' },
    }), { surfaceOp: { op: 'replace', startSeq: nodes[0]!, endSeq: nodes.at(-1)! }, sourceEventSeqs: [...nodes] })

    await expect(preStep(ctx, agentOf(session), NEXT)).resolves.toMatchObject({ kind: 'enter' })
    expect(progress).toEqual([])
  })

  it('proceeds after a failed summary when the destination has room for the history', async () => {
    const down = new ScriptedAdapter(fails({ message: 'down', code: 'PROVIDER' }))
    const { ctx, control, warnings } = await harness({ talk: down, next: new ScriptedAdapter(unused) }, { auto: true })
    control.sizes['next/next'] = tokens(10_000)

    await expect(preStep(ctx, agentOf(await conversation(ctx, 20_000)), NEXT)).resolves.toMatchObject({ kind: 'enter' })
    expect(warnings).toEqual(['model switch compaction failed: down; next/next has room for the history'])
  })

  it.each([
    ['cap', {}, 'enter'],
    // This threshold follows from the window that the deployment asks to keep free.
    ['headroom', { headroomTokens: 700_000 }, 'rejected'],
  ] as const)('takes a history above the shipped %s over to a model with room for it', async (_limit, config, outcome) => {
    const model = { context: { contextWindow: 1_000_000 }, defaultMaxTokens: 32_000 }
    const down = new ScriptedAdapter(fails({ message: 'down', code: 'PROVIDER' }), model)
    const { ctx } = await harness({ talk: down, next: new ScriptedAdapter(unused, model) }, { auto: true, ...config })
    const switching = preStep(ctx, agentOf(await conversation(ctx, 300_000)), NEXT)

    if (outcome === 'enter') await expect(switching).resolves.toMatchObject({ kind: 'enter' })
    else await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
  })

  it.each([
    ['takes a short history over', 5_000, true, []],
    ['compacts a history that does not fit', 60_000, true, ['model-switch']],
    ['refuses a history that does not fit and cannot be compacted', 60_000, false, ['model-switch']],
  ] as const)('%s to a model that has no default threshold', async (_case, history, answers, triggers) => {
    const { ctx, progress, warnings } = await harness({
      talk: new ScriptedAdapter(answers ? writes('short summary') : fails({ message: 'down', code: 'PROVIDER' })),
      next: new ScriptedAdapter(unused, { context: { contextWindow: 64_000 }, defaultMaxTokens: 8_000 }),
    }, { auto: true })
    const switching = preStep(ctx, agentOf(await conversation(ctx, history)), NEXT)

    if (answers) await expect(switching).resolves.toMatchObject({ kind: 'enter' })
    else await expect(switching).rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    expect(progress.flatMap(event => event.kind === 'start' ? [event.trigger] : [])).toEqual(triggers)
    expect(warnings).toEqual([])
  })

  it('still fails when the destination has no room for the history', async () => {
    const down = new ScriptedAdapter(fails({ message: 'down', code: 'PROVIDER' }))
    const { ctx, control } = await harness({ talk: down, next: new ScriptedAdapter(unused) }, { auto: true })
    control.sizes['next/next'] = tokens(10_000)

    await expect(preStep(ctx, agentOf(await conversation(ctx, 80_000)), NEXT))
      .rejects.toMatchObject({ code: 'MODEL_SWITCH_COMPACTION_FAILED' })
  })
})

describe('summary model chosen by the user', () => {
  it('writes the summary with the chosen model, effort, and guidance, and logs all three', async () => {
    const writer = new ScriptedAdapter(writes('short summary'), { reasoning: REASONING })
    const { ctx, engine, control } = await harness({ talk: new ScriptedAdapter(unused), writer }, {
      // The user's choice also replaces a configured summary target.
      summarizationProvider: 'configured', summarizationModel: 'configured',
    })
    control.preference = {
      route: { provider: 'writer', model: 'tidy', reasoningEffort: 'high' }, fallback: false, guidance: 'Keep file names.',
    }
    const session = await conversation(ctx, 1_000, false)

    await engine.compactNow(agentOf(session), SIGNAL, undefined, 'drop the logs')

    const instruction = compactionInstruction({ guidance: 'Keep file names.', request: 'drop the logs' })
    expect(writer.requests).toHaveLength(1)
    expect(writer.requests[0]).toMatchObject({ provider: 'writer', model: 'tidy', reasoningEffort: 'high' })
    expect(writer.directive()).toBe(instruction)
    expect(summaryOf(session)).toMatchObject({ provider: 'writer', model: 'tidy', reasoningEffort: 'high', instruction })
  })

  it('sends the chosen effort instead of the conversation effort on the conversation route', async () => {
    const low = brandString<ReasoningEffortId>('low')
    const reasoning: LlmModelReasoningInfo = { efforts: [{ id: HIGH, name: 'High' }, { id: low, name: 'Low' }] }
    const talk = new ScriptedAdapter(writes('short summary'), { reasoning })
    const { ctx, engine, control } = await harness({ talk })
    control.preference = { route: { ...TALK, reasoningEffort: 'high' }, fallback: false }
    const session = await conversation(ctx, 1_000, false)
    session.append('request/header', { reason: 'change', header: { config: { ...TALK, reasoningEffort: low } } })

    await engine.compactNow(agentOf(session), SIGNAL)

    expect(talk.requests[0]).toMatchObject({ ...TALK, reasoningEffort: 'high' })
  })

  it('logs neither an instruction nor an effort without a choice', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine } = await harness({ talk })
    const session = await conversation(ctx, 1_000, false)

    await engine.compactNow(agentOf(session), SIGNAL, undefined, '  \n ')

    expect(talk.directive()).toBe(compactionInstruction())
    expect(summaryOf(session)).not.toHaveProperty('instruction')
    expect(summaryOf(session)).not.toHaveProperty('reasoningEffort')
  })

  it('caps the output of a chosen model at the cap of its ordinary requests', async () => {
    const writer = new ScriptedAdapter(writes('short summary'), { defaultMaxTokens: 4_000 })
    const { ctx, engine, control } = await harness({ talk: new ScriptedAdapter(unused), writer })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: false }

    await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)

    expect(writer.requests[0]?.maxTokens).toBe(4_000)
  })

  it.each<[string, Reply, number]>([
    ['the provider reports an error', fails({ message: 'no key', code: 'AUTH' }), 100_000],
    ['the provider rejects the size', fails({ message: 'too long', code: CONTEXT_WINDOW_EXCEEDED_CODE }), 100_000],
    ['an image has to be offloaded', fails({ message: 'too many images', code: IMAGE_OFFLOAD_REQUIRED_CODE }), 100_000],
    ['the response holds no text', writes(' '), 100_000],
    ['the input does not fit its window', unused, 20_000],
  ])('repeats the summary on the conversation\'s own model when %s', async (_case, reply, contextWindow) => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const writer = new ScriptedAdapter(reply, { context: { contextWindow } })
    const { ctx, engine, control, warnings } = await harness({ talk, writer })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true, guidance: 'Keep file names.' }
    const session = await conversation(ctx, 1_000, false)

    await engine.compactNow(agentOf(session), SIGNAL)

    expect(talk.requests).toHaveLength(1)
    expect(talk.directive()).toBe(compactionInstruction({ guidance: 'Keep file names.' }))
    expect(summaryOf(session)).toMatchObject({ provider: 'talk', model: 'talk' })
    expect(warnings).toEqual([expect.stringMatching(
      /^compaction summary on writer\/tidy failed: .*; retrying on the conversation's own model talk\/talk$/s,
    )])
  })

  it('repeats the summary when no adapter serves the chosen provider', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk })
    control.preference = { route: { provider: 'gone', model: 'gone' }, fallback: true }

    await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)

    expect(talk.requests).toHaveLength(1)
  })

  it('continues to the selected model when the conversation\'s own model fails too', async () => {
    const down = fails({ message: 'down', code: 'PROVIDER' })
    const [talk, writer, selected] = [new ScriptedAdapter(down), new ScriptedAdapter(down), new ScriptedAdapter(writes('short summary'))]
    const { ctx, engine, control } = await harness({ talk, writer, selected })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }
    const session = await conversation(ctx, 1_000, false)

    await engine.compactNow(agentOf(session, { provider: 'selected', model: 'selected' }), SIGNAL)

    expect([writer, talk, selected].map(adapter => adapter.requests.length)).toEqual([1, 1, 1])
    expect(summaryOf(session)).toMatchObject({ provider: 'selected' })
  })

  it('does not ask a chosen model again that already failed as the first one', async () => {
    const down = fails({ message: 'down', code: 'PROVIDER' })
    const [talk, writer] = [new ScriptedAdapter(down), new ScriptedAdapter(down)]
    const { ctx, engine, control } = await harness({ talk, writer })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }

    await expect(engine.compactNow(
      agentOf(await conversation(ctx, 1_000, false), { provider: 'writer', model: 'tidy' }), SIGNAL,
    )).rejects.toMatchObject({ code: 'summary', cause: { message: 'down' } })
    expect(writer.requests).toHaveLength(1)
  })

  it('keeps the rules of the conversation\'s model when the user chose that model', async () => {
    const talk = new ScriptedAdapter(fails({ message: 'down', code: 'PROVIDER' }))
    const selected = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk, selected })
    control.preference = { route: TALK, fallback: true }

    await engine.compactNow(
      agentOf(await conversation(ctx, 1_000, false), { provider: 'selected', model: 'selected' }), SIGNAL,
    )

    expect(talk.requests).toHaveLength(1)
    expect(selected.requests).toHaveLength(1)
  })

  it('reports the failure of the chosen model when fallback is off', async () => {
    const writer = new ScriptedAdapter(fails({ message: 'no key', code: 'AUTH' }))
    const { ctx, engine, control } = await harness({ talk: new ScriptedAdapter(unused), writer })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: false }

    await expect(engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL))
      .rejects.toMatchObject({ code: 'summary', cause: { message: 'no key' } })
  })

  it('does not repeat a cancelled summary', async () => {
    const controller = new AbortController()
    const writer = new ScriptedAdapter(async function* () {
      controller.abort(new Error('stopped'))
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'aborted', code: 'ABORTED' } } }
    })
    const { ctx, engine, control } = await harness({ talk: new ScriptedAdapter(unused), writer })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }

    await expect(engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), controller.signal))
      .rejects.toThrow('stopped')
  })

  it('tries again after a pause once the user changes a preference', async () => {
    const down = fails({ message: 'down', code: 'PROVIDER' })
    const talk = new ScriptedAdapter(writes('short summary'))
    const writer = new ScriptedAdapter(down)
    const { ctx, engine, control } = await harness({ talk, writer }, { maxPressureFailures: 3, thresholdRatio: 0.3 })
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: false }
    const agent = agentOf(await conversation(ctx, 40_000))

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await expect(engine.compactIfNeeded(agent, 'pressure', SIGNAL)).rejects.toThrow('down')
    }
    expect(await engine.compactIfNeeded(agent, 'pressure', SIGNAL)).toBeNull()
    expect(writer.requests).toHaveLength(3)

    control.preference = { fallback: false }
    expect(await engine.compactIfNeeded(agent, 'pressure', SIGNAL)).not.toBeNull()
  })
})
