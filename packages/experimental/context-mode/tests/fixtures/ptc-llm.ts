/** 记录程序实际展示给模型的结果及该项目的插件统计。 */
import { writeFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'

const code = [
  'const log = await tools.read({ file_path: "build.log" })',
  'inspect(log)',
  'const hit = await tools.grep({ pattern: "apricotmarker", path: "build.log" })',
  'const shell = await tools.bash({ command: "printf ready", description: "Print the readiness marker" })',
  'inspect([log.totalLines, log.lines[249].number, hit.matches[0].lineNumber, shell.stdout.text].join(":"))',
  'const result = await tools.ctx_search({ queries: ["apricotmarker"] })',
  'inspect(result.includes("apricotmarker stored payload") ? "found indexed line" : "missing indexed line")',
].join('\n')

class PtcAdapter extends LlmAdapter {
  private first = true

  constructor(private readonly ctx: Context) { super() }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (this.first) {
      this.first = false
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: {
        type: 'tool-call', id: 'call-ptc' as ToolCallId, name: 'run_code',
        arguments: JSON.stringify({ code, description: 'Inspect and search the build log' }),
      } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const { workspaces } = await this.ctx.contextMode.status(new AbortController().signal)
    writeFileSync('ptc.json', JSON.stringify({ result: options.messages.at(-1), workspaces }))
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'done' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export const name = 'context-mode-ptc-llm'
export const inject = ['llm', 'contextMode']

/** 注册执行单次程序调用的测试模型。
 * @param ctx - 测试配置提供的服务。
 */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['context-mode-ptc'], new PtcAdapter(ctx))
}
