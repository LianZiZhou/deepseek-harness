import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

/** Records what the main model receives and answers with one line. */
class AnswerUiMockAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const tools = (options.tools ?? []).map(tool => tool.name)
    // The Session title request carries no tools.
    if (tools.length > 0) writeFileSync(join(process.cwd(), 'request.json'), JSON.stringify({ tools, messages: options.messages }))
    const text = 'done'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'answer-ui-mock-llm'
export const inject = ['llm']

/** Register the test-only `answer-ui-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['answer-ui-mock'], new AnswerUiMockAdapter())
}
