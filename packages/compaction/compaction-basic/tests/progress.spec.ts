import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import type { CompactionProgressUpdate } from '@deepseek-ai/dsh-compaction'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import {
  CONTEXT_WINDOW_EXCEEDED_CODE, createAssistantMessage, createToolResultMessage, IMAGE_OFFLOAD_REQUIRED_CODE,
} from '@deepseek-ai/dsh-llm'
import type { StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import BasicCompactionEngine from '../src/index.ts'
import type { SummarizationInput, SummaryResult } from '../src/summarizer.ts'
import {
  agentOf, conversation, exchange, fails, harness, inTurn, preStep, ScriptedAdapter, TALK, writes,
} from './scripted-engine.ts'
import type { Reply } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal

/** Each update as its kind, with the reason of a request and the type of a chunk. */
function outline(progress: readonly CompactionProgressUpdate[]): string[] {
  return progress.map((update) => {
    switch (update.kind) {
      case 'request': return `request:${update.reason}${update.precomputed ? ':precomputed' : ''}`
      case 'chunk': return `chunk:${update.chunk.type}`
      case 'end': return update.error === undefined ? 'end' : `end:${update.error}`
      default: return update.kind
    }
  })
}

/** Text of the current request, as a display would accumulate it. */
function shownText(progress: readonly CompactionProgressUpdate[]): string {
  let text = ''
  for (const update of progress) {
    if (update.kind === 'request') text = ''
    if (update.kind === 'chunk' && update.chunk.type === 'text-delta') text += update.chunk.text
  }
  return text
}

const WRITTEN = ['chunk:block-start', 'chunk:text-delta', 'chunk:text-delta', 'chunk:block-end', 'chunk:usage', 'chunk:finish']
const COMPLETE = ['start', 'request:initial', ...WRITTEN, 'commit', 'end']

describe('live progress of a transaction', () => {
  it('reports the sizes, the request, every chunk, the commit, and the end in order', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk })
    const session = await conversation(ctx, 1_000, false)
    const before = ctx.tokenMeter.measure(session)
    const command = brandString<CommandId>('command')
    let committed = 0
    ctx.on('compaction/progress', ({ session: source, update }) => {
      expect(source).toBe(session)
      const types = session.snapshotEvents().map(event => event.type)
      if (update.kind === 'start') expect(types.at(-1)).toBe('compaction/start')
      if (update.kind === 'commit') expect(types).not.toContain('compaction/summary')
      if (update.kind === 'end') committed = types.filter(type => type === 'compaction/end').length
    })

    await engine.compactNow(agentOf(session), SIGNAL, command)

    expect(outline(progress)).toEqual(COMPLETE)
    expect(new Set(progress.map(update => update.compactionId)).size).toBe(1)
    expect(progress[0]).toEqual({
      kind: 'start',
      compactionId: expect.any(String) as string,
      trigger: 'manual',
      sourceCommandId: command,
      contextTokens: before.totalTokens,
      shadowedTokens: before.surfaceTokens,
      shadowedItems: 2,
    })
    expect(progress[1]).toMatchObject({ provider: 'talk', model: 'talk', maxOutputTokens: 65_536, precomputed: false })
    expect(shownText(progress)).toBe('short summary')
    expect(committed).toBe(1)
    const summary = session.snapshotEvents().find(event => event.type === 'compaction/summary')
    const after = ctx.tokenMeter.measure(session).totalTokens
    expect(summary?.data).toMatchObject({ contextTokens: { before: before.totalTokens, after } })
    expect(progress.at(-1)).toMatchObject({ kind: 'end', contextTokens: after })
  })

  it('compacts an idle Agent on request of the idle-context service', async () => {
    const { ctx, progress } = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { auto: false })
    const agent = agentOf(await conversation(ctx, 1_000, false))
    const result = await agentEvents(ctx, agent).waterfall('idle-context/compact', { signal: SIGNAL }, () => Promise.resolve(null))
    expect(result).not.toBeNull()
    expect(progress[0]).toMatchObject({ kind: 'start', trigger: 'idle' })
    expect(progress.at(-1)).toMatchObject({ kind: 'end' })
  })

  it('prices the request input with the directive that was sent', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk })
    await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)
    const { ctx: longer, engine: other, progress: more } = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    await other.compactNow(agentOf(await conversation(longer, 1_000, false)), SIGNAL, undefined, 'x'.repeat(400))

    const inputTokens = (updates: readonly CompactionProgressUpdate[]): number => {
      const request = updates.find(update => update.kind === 'request')
      return request?.inputTokens ?? 0
    }
    // 400 characters of note at four characters a token, after its one-line introduction.
    expect(inputTokens(more) - inputTokens(progress)).toBeGreaterThanOrEqual(100)
  })

  it('names what started each automatic compaction', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk, next: new ScriptedAdapter(writes('')) }, { auto: true, thresholdRatio: 0.35 })
    const session = await conversation(ctx, 40_000)
    const agent = agentOf(session)

    await engine.compactIfNeeded(agent, 'pressure', SIGNAL)
    exchange(session, 1_000, 2, 1)
    await engine.compactIfNeeded(agent, 'context-overflow', SIGNAL)
    exchange(session, 40_000, 2, 2)
    await preStep(ctx, agent, { provider: 'next', model: 'next' })

    expect(progress.flatMap(update => update.kind === 'start' ? [update.trigger] : []))
      .toEqual(['pressure', 'context-overflow', 'model-switch'])
  })

  it('keeps compacting and warns once when a listener throws', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress, warnings } = await harness({ talk })
    ctx.on('compaction/progress', () => { throw new Error('broken display') })

    await expect(engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)).resolves.not.toBeNull()

    expect(outline(progress)).toEqual(COMPLETE)
    expect(warnings).toEqual([expect.stringMatching(/^compaction progress listener failed: .*broken display/)])
  })

  it('reports a smaller request after one that did not fit', async () => {
    const talk = new ScriptedAdapter(inTurn(
      fails({ message: 'too long', code: CONTEXT_WINDOW_EXCEEDED_CODE }), writes('short summary'),
    ))
    const { ctx, engine, progress } = await harness({ talk })
    const session = await conversation(ctx, 1_000)
    exchange(session, 200, 2, 1)

    await engine.compactIfNeeded(agentOf(session), 'context-overflow', SIGNAL)

    expect(outline(progress)).toEqual([
      'start', 'request:initial', 'chunk:finish', 'request:smaller-request', ...WRITTEN, 'commit', 'end',
    ])
  })

  it('reports the repeated request after a recovery', async () => {
    const talk = new ScriptedAdapter(inTurn(
      fails({ message: 'too many images', code: IMAGE_OFFLOAD_REQUIRED_CODE }), writes('short summary'),
    ))
    const { ctx, engine, progress } = await harness({ talk })
    ctx.on('compaction/summary-error', () => true)

    await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)

    expect(outline(progress).filter(step => step.startsWith('request'))).toEqual(['request:initial', 'request:recovered'])
  })

  it('reports a request on another model, also when the first model was never asked', async () => {
    for (const contextWindow of [100_000, 20_000]) {
      const talk = new ScriptedAdapter(writes('short summary'))
      const writer = new ScriptedAdapter(fails({ message: 'no key', code: 'AUTH' }), { context: { contextWindow } })
      const { ctx, engine, control, progress } = await harness({ talk, writer })
      control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }

      await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)

      const asked = contextWindow === 100_000 ? ['request:initial', 'chunk:finish'] : []
      expect(outline(progress)).toEqual(['start', ...asked, 'request:fallback-model', ...WRITTEN, 'commit', 'end'])
    }
  })

  it('closes a transaction that fails before its first request', async () => {
    const { ctx, engine, control, progress } = await harness({ talk: new ScriptedAdapter(writes('')) })
    control.preference = { route: { provider: 'gone', model: 'gone' }, fallback: false }

    await expect(engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)).rejects.toThrow()

    expect(outline(progress)).toEqual(['start', 'end:no adapter registered for provider "gone"'])
  })

  it('closes a cancelled transaction', async () => {
    const controller = new AbortController()
    const talk = new ScriptedAdapter(async function* () {
      yield { type: 'text-delta', index: 0, text: 'half' }
      controller.abort(new Error('stopped'))
      yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'stopped', code: 'ABORTED' } } }
    })
    const { ctx, engine, progress } = await harness({ talk })

    await expect(engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), controller.signal)).rejects.toThrow('stopped')

    expect(outline(progress)).toEqual(['start', 'request:initial', 'chunk:text-delta', 'chunk:finish', 'end:stopped'])
  })

  it('closes a transaction whose checkpoint cannot be committed', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk })
    const session = await conversation(ctx, 1_000, false)
    const append = session.append.bind(session)
    vi.spyOn(session, 'append').mockImplementation(((type: string, ...rest: never[]) => {
      if (type === 'compaction/summary') throw new Error('disk full')
      return (append as (...args: never[]) => unknown)(type as never, ...rest)
    }) as never)

    await expect(engine.compactNow(agentOf(session), SIGNAL)).rejects.toMatchObject({ code: 'commit' })

    expect(outline(progress)).toEqual([...COMPLETE.slice(0, -1), 'end:disk full'])
  })

  it('reports no request for a summarizer that does not support progress', async () => {
    class TemplateEngine extends BasicCompactionEngine {
      protected override summarize(_input: SummarizationInput, _agent: Agent): Promise<SummaryResult> {
        return Promise.resolve({ summary: [{ type: 'text', text: 'template' }], provider: 'template', model: 'template' })
      }
    }
    const { ctx, engine, progress } = await harness({ talk: new ScriptedAdapter(writes('')) }, {}, TemplateEngine)

    await engine.compactNow(agentOf(await conversation(ctx, 1_000, false)), SIGNAL)

    expect(outline(progress)).toEqual(['start', 'commit', 'end'])
  })
})

describe('live progress of a precomputed summary', () => {
  /** A response that pauses after its first words until the test releases it. */
  function paused(outcome: readonly StreamChunk[]): { reply: Reply; release: () => void; started: Promise<undefined> } {
    const gate = Promise.withResolvers<undefined>()
    const started = Promise.withResolvers<undefined>()
    return {
      release: () => { gate.resolve(undefined) },
      started: started.promise,
      reply: async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'first ' }
        yield { type: 'text-delta', index: 0, text: 'words' }
        started.resolve(undefined)
        await gate.promise
        yield* outcome
      },
    }
  }

  const REST: StreamChunk[] = [
    { type: 'text-delta', index: 0, text: ' and the rest' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'first words and the rest' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const EARLY = { enablePrecompute: true, thresholdRatio: 0.3, precomputeThresholdRatio: 0.1, headroomTokens: 1_000 }

  it('replays a finished response at once, with its deltas joined', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(progress).toEqual([])

    await engine.compactNow(agent, SIGNAL)

    expect(outline(progress)).toEqual([
      'start', 'request:initial:precomputed',
      'chunk:block-start', 'chunk:text-delta', 'chunk:block-end', 'chunk:usage', 'chunk:finish', 'commit', 'end',
    ])
    expect(shownText(progress)).toBe('short summary')
    expect(talk.requests).toHaveLength(1)
  })

  it('replaces only the prepared messages under pressure and keeps the newer ones whole', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const session = await conversation(ctx, 20_000)
    const agent = agentOf(session)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
    const prepared = [...session.surface.nodes]
    exchange(session, 6_000, 2, 1)
    exchange(session, 6_000, 2, 2)
    const newer = session.surface.nodes.slice(prepared.length)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(false)

    const result = await engine.compactIfNeeded(agent, 'pressure', SIGNAL)

    expect(result?.shadowedSeqs).toEqual(prepared)
    expect(session.surface.nodes.slice(1)).toEqual(newer)
    expect(outline(progress)).toContain('request:initial:precomputed')
    expect(talk.requests).toHaveLength(1)
  })

  it.each([
    ['are most of the history', 10_000, 25_000],
    ['leave a checkpoint too little room', 13_000, 20_000],
  ])('summarizes everything again when the messages after the prepared ones %s', async (_case, prepared, later) => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine } = await harness({ talk }, EARLY)
    const session = await conversation(ctx, prepared)
    const agent = agentOf(session)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    exchange(session, later, 2, 1)
    const nodes = [...session.surface.nodes]

    const result = await engine.compactIfNeeded(agent, 'pressure', SIGNAL)

    expect(result?.shadowedSeqs).toEqual(nodes)
    expect(talk.requests).toHaveLength(2)
  })

  it('takes no prepared summary that was written under other guidance', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk }, EARLY)
    const session = await conversation(ctx, 20_000)
    const agent = agentOf(session)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    exchange(session, 12_000, 2, 1)
    const nodes = [...session.surface.nodes]
    control.preference = { fallback: true, guidance: 'Keep every number.' }

    const result = await engine.compactIfNeeded(agent, 'pressure', SIGNAL)

    expect(result?.shadowedSeqs).toEqual(nodes)
    expect(talk.requests).toHaveLength(2)
  })

  it('requests nothing in the background while pruning alone would free enough', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine } = await harness({ talk }, EARLY)
    const session = await conversation(ctx, 2_000)
    const callId = brandString<ToolCallId>('call-1')
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', {
      turn: 2, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }], source: TALK }),
    }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step: 1, callId, name: 'read', arguments: '{}' })
    session.append('tool/result', {
      turn: 2, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(80_000) }], isError: false }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step: 1 })
    exchange(session, 100, 2, 2)
    const agent = agentOf(session)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)

    void new ToolResultPruner(ctx, { keepRecentResults: 0 })
    engine.precomputer.invalidate(session)

    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(false)
  })

  it('replays the response so far and continues with the live chunks', async () => {
    const response = paused(REST)
    const talk = new ScriptedAdapter(response.reply)
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await response.started

    const compaction = engine.compactNow(agent, SIGNAL)
    await vi.waitFor(() => { expect(shownText(progress)).toBe('first words') })
    response.release()
    await compaction

    expect(outline(progress)).toEqual([
      'start', 'request:initial:precomputed', 'chunk:block-start', 'chunk:text-delta',
      'chunk:text-delta', 'chunk:block-end', 'chunk:finish', 'commit', 'end',
    ])
    expect(shownText(progress)).toBe('first words and the rest')
    expect(talk.requests).toHaveLength(1)
  })

  it('sends a normal request when the response it follows fails', async () => {
    const response = paused([{ type: 'finish', reason: { kind: 'error', failure: { message: 'down', code: 'PROVIDER' } } }])
    const talk = new ScriptedAdapter(inTurn(response.reply, writes('short summary')))
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await response.started

    const compaction = engine.compactNow(agent, SIGNAL)
    await vi.waitFor(() => { expect(shownText(progress)).toBe('first words') })
    response.release()
    await compaction

    expect(outline(progress)).toEqual([
      'start', 'request:initial:precomputed', 'chunk:block-start', 'chunk:text-delta', 'chunk:finish',
      'request:initial', ...WRITTEN, 'commit', 'end',
    ])
    expect(shownText(progress)).toBe('short summary')
  })

  it('sends no further request when the compaction is cancelled while it waits for the response', async () => {
    const response = paused(REST)
    const talk = new ScriptedAdapter(response.reply)
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await response.started
    const controller = new AbortController()

    const compaction = engine.compactNow(agent, controller.signal)
    await vi.waitFor(() => { expect(shownText(progress)).toBe('first words') })
    controller.abort(new Error('user stop'))
    response.release()

    await expect(compaction).rejects.toThrow('user stop')
    expect(talk.requests).toHaveLength(1)
    expect(progress.at(-1)).toMatchObject({ kind: 'end', error: 'user stop' })
  })

  it('does not replay a response that already failed', async () => {
    const talk = new ScriptedAdapter(inTurn(fails({ message: 'down', code: 'PROVIDER' }), writes('short summary')))
    const { ctx, engine, progress } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    await new Promise(resolve => setTimeout(resolve, 0))

    await engine.compactNow(agent, SIGNAL)

    expect(outline(progress)).toEqual(COMPLETE)
  })

  it('keeps only the last request of a background summary that changed models', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const writer = new ScriptedAdapter(async function* () {
      yield { type: 'text-delta', index: 0, text: 'void' }
      yield { type: 'finish', reason: { kind: 'error', failure: { message: 'down', code: 'PROVIDER' } } }
    })
    const { ctx, engine, control, progress } = await harness({ talk, writer }, EARLY)
    control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    await new Promise(resolve => setTimeout(resolve, 0))

    await engine.compactNow(agent, SIGNAL)

    expect(outline(progress).slice(0, 2)).toEqual(['start', 'request:fallback-model:precomputed'])
    expect(shownText(progress)).toBe('short summary')
  })

  it.each<[string, string | undefined, (control: Awaited<ReturnType<typeof harness>>['control']) => void]>([
    ['the user adds a note', 'keep the test names', () => undefined],
    ['the guidance changes', undefined, (control) => { control.preference = { fallback: true, guidance: 'Be brief.' } }],
    ['the summary model changes', undefined, (control) => {
      control.preference = { route: { provider: 'writer', model: 'tidy' }, fallback: true }
    }],
  ])('discards the background summary when %s', async (_case, note, change) => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const writer = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control, progress } = await harness({ talk, writer }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))
    await engine.maybeSchedulePrecompute(agent, 'idle')
    await vi.waitFor(() => { expect(talk.requests).toHaveLength(1) })
    change(control)

    await engine.compactNow(agent, SIGNAL, undefined, note)

    expect(outline(progress)).toEqual(COMPLETE)
    expect(talk.requests.length + writer.requests.length).toBe(2)
  })

  it('starts over in the background when a preference changed', async () => {
    const talk = new ScriptedAdapter(writes('short summary'))
    const { ctx, engine, control } = await harness({ talk }, EARLY)
    const agent = agentOf(await conversation(ctx, 20_000, false))

    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(false)
    control.preference = { fallback: true, guidance: 'Be brief.' }
    expect(await engine.maybeSchedulePrecompute(agent, 'idle')).toBe(true)
  })
})
