import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type ContentBlock, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'

/** Records every request; the main model asks for an interface when it can, and the subagent writes one. */
class AnswerUiMockAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const tools = (options.tools ?? []).map(tool => tool.name)
    const messages = JSON.stringify(options.messages)
    const writer = messages.includes('Write this interface:')
    // The Session title request carries no tools.
    if (tools.length > 0 || writer) appendFileSync(join(process.cwd(), 'requests.jsonl'), `${JSON.stringify({ writer, tools, messages })}\n`)
    const block: ContentBlock = tools.includes('render_ui') && !messages.includes('The user sees')
      ? { type: 'tool-call', id: brandString<ToolCallId>('call-1'), name: 'render_ui', arguments: JSON.stringify({ title: 'Loans', brief: 'Compare two loans.' }) }
      : { type: 'text', text: writer ? '```ui\n<Stat label="Monthly payment" value={1200} />\n```' : 'done' }
    yield { type: 'block-start', index: 0, blockType: block.type }
    if (block.type === 'text') yield { type: 'text-delta', index: 0, text: block.text }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
  }
}

export const name = 'answer-ui-mock-llm'
export const inject = ['llm']

/** Register the test-only `answer-ui-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['answer-ui-mock'], new AnswerUiMockAdapter())
}
