import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'

/** Two-step adapter: the first request reads the fixture log, the second records what the model received. */
class ContextModeMockAdapter extends LlmAdapter {
  private calls = 0

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls += 1
    if (this.calls === 1) {
      const block = { type: 'tool-call' as const, id: 'call-read' as ToolCallId, name: 'read', arguments: JSON.stringify({ file_path: 'build.log' }) }
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    writeFileSync(join(process.cwd(), 'request.json'), JSON.stringify({
      tools: (options.tools ?? []).map(tool => tool.name),
      messages: options.messages,
    }))
    const text = 'stored'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'context-mode-mock-llm'
export const inject = ['llm']

/** Register the test-only `context-mode-mock` adapter. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['context-mode-mock'], new ContextModeMockAdapter())
}
