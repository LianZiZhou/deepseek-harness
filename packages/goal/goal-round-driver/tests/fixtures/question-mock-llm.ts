/** Keyless adapter that asks one timed question, then answers from the pending tool result. */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type ToolCallId,
  LlmAdapter,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'

const CALL_ID = brandString<ToolCallId>('question-timeout-call')

/** First request: one `ask_user_question` call; any later request: one final text reply. */
class QuestionMockAdapter extends LlmAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model }
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    if (last?.role !== 'tool') {
      const args = JSON.stringify({ questions: [{ id: 'target', question: 'Which environment should receive the release?' }] })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: CALL_ID, name: 'ask_user_question', argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: CALL_ID, name: 'ask_user_question', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const toolText = last.content.filter(block => block.type === 'text').map(block => block.text).join('')
    const reply = `Question result: ${toolText.trim()}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'question-mock-llm'
export const inject = ['llm']

/**
 * Register the keyless `question-mock` adapter.
 * @param ctx - fixture plugin context.
 */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['question-mock'], new QuestionMockAdapter())
}
