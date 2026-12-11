import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, {
  createToolResultMessage,
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type RequestMessage,
  type StreamChunk,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import ToolResultPruner from '../src/index.ts'
import {
  IDLE_CUT_PLACEHOLDER,
  projectWireToolResultsCut,
  WITHDRAWN_PLACEHOLDER,
} from '../src/wire-cut.ts'

function makeToolMsg(id: string, chars: number, isError = false): RequestMessage {
  return createToolResultMessage({
    callId: brandString<ToolCallId>(id),
    content: [{ type: 'text', text: 'x'.repeat(chars) }],
    isError,
  })
}

describe('Phase 3B (#15): wire-time non-destructive tool-result cut', () => {
  it('does not cut when idleSeconds < minIdleSeconds or cuttable tokens < minCuttableTokens', () => {
    const msgs: RequestMessage[] = [
      makeToolMsg('old-1', 100_000),
      ...Array.from({ length: 12 }, (_, i) => makeToolMsg(`recent-${i}`, 100)),
    ]

    // Too fresh (idleSeconds = 60 < 3900)
    const fresh = projectWireToolResultsCut(msgs, { idleSeconds: 60 })
    expect(fresh.cutCount).toBe(0)
    expect(fresh.cause).toBe('none')
    expect(fresh.messages).toBe(msgs)

    // Idle enough, but old tool results are tiny (< 20,000 tokens)
    const tinyMsgs: RequestMessage[] = [
      makeToolMsg('old-tiny', 400),
      ...Array.from({ length: 12 }, (_, i) => makeToolMsg(`recent-${i}`, 100)),
    ]
    const tiny = projectWireToolResultsCut(tinyMsgs, { idleSeconds: 4000 })
    expect(tiny.cutCount).toBe(0)
    expect(tiny.cause).toBe('none')
  })

  it('cuts old non-error tool results outside recent 12 when idle > 3900s and >= 20k tokens, sparing errors', () => {
    const msgs: RequestMessage[] = [
      createUserMessage({ content: [{ type: 'text', text: 'start' }], source: { kind: 'user' } }),
      makeToolMsg('old-ok-1', 50_000, false),
      makeToolMsg('old-err', 50_000, true),
      makeToolMsg('old-ok-2', 50_000, false),
      ...Array.from({ length: 12 }, (_, i) => makeToolMsg(`recent-${i}`, 200)),
    ]

    const result = projectWireToolResultsCut(msgs, { idleSeconds: 3901 })
    expect(result.cause).toBe('idle_ttl')
    function firstText(msg: RequestMessage | undefined): string {
      if (msg === undefined || !('content' in msg) || !Array.isArray(msg.content)) return ''
      const block = msg.content[0]
      return block !== undefined && block.type === 'text' ? block.text : ''
    }

    expect(result.cutCount).toBe(2)
    expect(result.cutCallIds).toEqual([
      brandString<ToolCallId>('old-ok-1'),
      brandString<ToolCallId>('old-ok-2'),
    ])
    expect(result.savedTokens).toBeGreaterThan(20_000)

    // Non-destructive: original messages untouched
    expect(firstText(msgs[1]).length).toBe(50_000)

    // Projected messages clear old-ok-1 and old-ok-2, spare old-err and recent 12
    expect(firstText(result.messages[1])).toBe(IDLE_CUT_PLACEHOLDER)
    expect(firstText(result.messages[2]).length).toBe(50_000)
    expect(firstText(result.messages[3])).toBe(IDLE_CUT_PLACEHOLDER)
    expect(firstText(result.messages[4]).length).toBe(200)
  })

  it('supports withdrawn_by_tool immediately regardless of idle time or error status', () => {
    const id = brandString<ToolCallId>('w1')
    const msgs: RequestMessage[] = [makeToolMsg('w1', 500, true)]
    const result = projectWireToolResultsCut(msgs, {
      idleSeconds: 0,
      withdrawnCallIds: new Set([id]),
    })
    expect(result.cause).toBe('withdrawn_by_tool')
    expect(result.cutCount).toBe(1)
    const block = result.messages[0] && 'content' in result.messages[0] && Array.isArray(result.messages[0].content)
      ? result.messages[0].content[0]
      : undefined
    expect(block?.type === 'text' ? block.text : '').toBe(WITHDRAWN_PLACEHOLDER)
  })

  it('installWireCut projects wire messages through llm/stream without mutating original request or looping', async () => {
    const seen: GenerateOptions[] = []
    class CaptureAdapter extends LlmAdapter {
      async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        seen.push(options)
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin((await import('@deepseek-ai/dsh-session-projection')).default)
    await ctx.plugin(TokenMeter)
    await ctx.plugin(ToolResultPruner)
    ctx.llm.registerAdapter(['mock'], new CaptureAdapter())
    onTestFinished(() => ctx.fiber.dispose())

    const sessionId = brandString<SessionId>('wire-cut-stream')
    const callId = brandString<ToolCallId>('withdraw-me')
    ctx.toolResultPruner.withdrawToolResult(sessionId, callId)
    const dispose = ctx.toolResultPruner.installWireCut()
    onTestFinished(dispose)

    const originalMessages: RequestMessage[] = [makeToolMsg('withdraw-me', 2000)]
    for await (const _chunk of ctx.llm.stream({
      provider: 'mock',
      model: 'mock',
      sessionId,
      messages: originalMessages,
    })) {
      // drain
    }

    expect(seen).toHaveLength(1)
    const seenMsg = seen[0]!.messages[0]
    const seenBlock = seenMsg && 'content' in seenMsg && Array.isArray(seenMsg.content) ? seenMsg.content[0] : undefined
    expect(seenBlock?.type === 'text' ? seenBlock.text : '').toBe(WITHDRAWN_PLACEHOLDER)
    // Original message stayed intact
    const origMsg = originalMessages[0]
    const origBlock = origMsg && 'content' in origMsg && Array.isArray(origMsg.content) ? origMsg.content[0] : undefined
    expect(origBlock?.type === 'text' ? origBlock.text.length : 0).toBe(2000)
  })
})
