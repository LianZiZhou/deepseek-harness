import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolUseSummaryService from '../src/index.ts'

class SlowSummaryAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  readonly release = Promise.withResolvers<undefined>()

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    await this.release.promise
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '"Read config and checked tests"' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('Phase 3B (#15): tool-use-summary plugin', () => {
  it('persists heuristic batch summaries non-blockingly and exposes them via SessionProjection', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(ToolUseSummaryService, { useLlm: false })
    onTestFinished(() => ctx.fiber.dispose())

    ctx.tools.register(defineContentToolFixture({
      name: 'read_file',
      description: 'read',
      parameters: { path: { type: 'string' } },
      isConcurrencySafe: () => true,
      async execute() {
        return [{ type: 'text', text: 'contents' }]
      },
    }))

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('tus-heuristic') })
    const agent = { id: session.id, session, options: {} } as Agent
    const ready: string[] = []
    ctx.on('tool-use-summary/ready', ({ record }) => { ready.push(record.summary) })

    await ctx.tools.execute({
      calls: [
        { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'read_file', arguments: '{"path":"a.ts"}' },
        { type: 'tool-call', id: brandString<ToolCallId>('c2'), name: 'read_file', arguments: '{"path":"b.ts"}' },
      ],
      signal: new AbortController().signal,
      agent,
      log: { turn: 1, step: 1 },
    })
    await ctx.toolUseSummary.drain()

    const list = await ctx.toolUseSummary.list(session)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      turn: 1,
      step: 1,
      summary: 'Ran 2 tools (read_file x2)',
      source: 'heuristic',
      errorCount: 0,
    })
    expect(ready).toEqual(['Ran 2 tools (read_file x2)'])
    const { pluginRecordOf } = await import('@deepseek-ai/dsh-session-store')
    expect(session.snapshotEvents().some(e => pluginRecordOf(e)?.type === ToolUseSummaryService.RECORD_TYPE)).toBe(true)
  })

  it('runs helper LLM summarization asynchronously without blocking ctx.tools.execute()', async () => {
    const adapter = new SlowSummaryAdapter()
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(ToolUseSummaryService, { useLlm: true, provider: 'mock', model: 'fast' })
    ctx.llm.registerAdapter(['mock'], adapter)
    onTestFinished(() => ctx.fiber.dispose())

    ctx.tools.register(defineContentToolFixture({
      name: 'grep_code',
      description: 'grep',
      parameters: {},
      async execute() {
        return [{ type: 'text', text: 'match' }]
      },
    }))

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('tus-llm') })
    const agent = { id: session.id, session, options: { provider: 'mock', model: 'fast' } } as Agent

    // execute() MUST resolve even while the LLM summary call is still blocked on adapter.release!
    const batchResult = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'grep_code', arguments: '{}' }],
      signal: new AbortController().signal,
      agent,
      log: { turn: 2, step: 1 },
    })
    expect(batchResult.results[0]?.result.isError).toBe(false)
    expect(await ctx.toolUseSummary.list(session)).toHaveLength(0)

    adapter.release.resolve(undefined)
    await ctx.toolUseSummary.drain()

    const list = await ctx.toolUseSummary.list(session)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      turn: 2,
      summary: 'Read config and checked tests',
      source: 'llm',
    })
    expect(adapter.requests[0]?.purpose).toBe('tool-use-summary')
  })
})
