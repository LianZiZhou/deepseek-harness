import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createAssistantMessage,
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import PromptSuggestionService from '../src/index.ts'
import { filterPromptSuggestion } from '../src/filter.ts'

class ScriptedSuggestionAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private idx = 0

  constructor(private readonly responses: readonly StreamChunk[][]) {
    super()
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const chunks = this.responses[this.idx++] ?? this.responses.at(-1) ?? []
    for (const chunk of chunks) {
      if (options.signal?.aborted) return
      yield chunk
    }
  }
}

function textChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

describe('Phase 3C (#17): prompt-suggestion filter and service', () => {
  it('enforces all 12 quality filter rules', () => {
    expect(filterPromptSuggestion('   ')).toEqual({ accepted: false, rule: 'empty' })
    expect(filterPromptSuggestion('none')).toEqual({ accepted: false, rule: 'meta_dismissal' })
    expect(filterPromptSuggestion('x'.repeat(130))).toEqual({ accepted: false, rule: 'too_long' })
    expect(filterPromptSuggestion('line 1\nline 2')).toEqual({ accepted: false, rule: 'multiline_or_fence' })
    expect(filterPromptSuggestion('Let me run the tests for you')).toEqual({ accepted: false, rule: 'assistant_voice' })
    expect(filterPromptSuggestion('Suggested prompt: run lint')).toEqual({ accepted: false, rule: 'meta_commentary' })
    expect(filterPromptSuggestion('Would you like me to commit this?')).toEqual({ accepted: false, rule: 'directed_question' })
    expect(filterPromptSuggestion('""')).toEqual({ accepted: false, rule: 'empty_after_strip' })
    expect(filterPromptSuggestion('- run tests')).toEqual({ accepted: false, rule: 'markdown_structure' })
    expect(filterPromptSuggestion('Sorry, I cannot predict that')).toEqual({ accepted: false, rule: 'apology_or_refusal' })
    expect(filterPromptSuggestion('/ broken')).toEqual({ accepted: false, rule: 'malformed_slash_command' })
    expect(filterPromptSuggestion('Run the unit tests', { previousUserPrompt: 'run the unit tests' }))
      .toEqual({ accepted: false, rule: 'duplicate_previous_prompt' })

    expect(filterPromptSuggestion('"Run the typecheck and lint suite"'))
      .toEqual({ accepted: true, text: 'Run the typecheck and lint suite' })
  })

  it('reuses conversation prefix, aborts on tool-call delta, and backs off on unused streak', async () => {
    const adapter = new ScriptedSuggestionAdapter([
      textChunks('Run the integration tests next'),
      // Attempt 2 emits a tool-call delta -> must abort and produce no suggestion!
      [
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'tool-call-delta', index: 0, id: brandString<ToolCallId>('bad'), name: 'bash', argumentsDelta: '{}' },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ],
      textChunks('Check git diff before committing'),
    ])

    let now = 10_000
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    ctx.llm.registerAdapter(['mock'], adapter)
    // Mount with custom clock and maxUnusedStreak = 2, backoffTurns = 2
    const service = new PromptSuggestionService(ctx, {
      enabled: true,
      warmCacheWindowMs: 60_000,
      maxUnusedStreak: 2,
      backoffTurns: 2,
    }, () => now)
    onTestFinished(() => ctx.fiber.dispose())

    const session = await createLiveSession(ctx, { id: brandString<SessionId>('ps-flow') })
    session.append('request/header', { reason: 'initial', header: { config: { provider: 'mock', model: 'mock' } } })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Implement feature X' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Implemented X.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await service.drain()

    expect(service.current(session)?.text).toBe('Run the integration tests next')
    expect(adapter.requests[0]?.purpose).toBe('prompt-suggestion')
    // Prefix reuse: original user + assistant messages precede the suggestion directive
    expect(adapter.requests[0]?.messages.length).toBe(3)

    // Turn 2 starts without accepting -> unusedStreak becomes 1, and attempt 2 emits tool-call -> aborted
    session.append('turn/start', { turn: 2 })
    expect(service.stats(session).unusedStreak).toBe(1)
    session.append('assistant/message', {
      turn: 2,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Step 2.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    await service.drain()

    expect(adapter.requests[1]?.signal?.aborted).toBe(true)
    expect(service.current(session)).toBeNull()

    // Turn 3 arms suggestion #3; dismissing hits maxUnusedStreak (2) -> enters backoff (2 turns)
    session.append('turn/start', { turn: 3 })
    session.append('assistant/message', {
      turn: 3,
      step: 1,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Step 3.' }], source: { provider: 'mock', model: 'mock' } }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await service.drain()
    expect(service.current(session)?.text).toBe('Check git diff before committing')

    service.dismiss(session)
    expect(service.stats(session)).toEqual({ unusedStreak: 2, backoffRemaining: 2 })

    // Turn 4 is skipped due to backoff (no 4th LLM request!)
    session.append('turn/start', { turn: 4 })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    await service.drain()
    expect(adapter.requests).toHaveLength(3)

    // Cold cache gate (> warmCacheWindowMs) also suppresses arming
    service.accept(session) // resets backoff
    now += 120_000
    expect(service.armAfterTurn(session, 5)).toBe(false)
  })
})
