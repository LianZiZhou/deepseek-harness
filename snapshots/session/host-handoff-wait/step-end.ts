/** 交接请求结束当前等待，随后排队的输入由下一步接收。 */
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tools'

/** 仅在此会话中启用的交接场景插件。 */
export const name = 'host-handoff-wait'
/** 监听实际工具执行和模型请求。 */
export const inject = ['tools', 'llm']

/**
 * 在工具订阅交接事件后请求结束步骤，并检查后续模型请求。
 * @param ctx - 场景插件上下文。
 */
export function apply(ctx: Context): void {
  let waitCallId: ToolCallId | undefined
  const inputs = ['First item: amber.', 'Second item: blue.']
  ctx.on('tools/execute', (exec, next) => {
    const result = next()
    if (exec.name === 'wait_agent' && exec.agent !== undefined) {
      waitCallId = exec.callId
      // 若交接未先结束等待，第一条输入会让同一次调用返回 timedOut: false。
      ctx.emit('agent/step-end-requested')
      for (const text of inputs) {
        exec.agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      }
    }
    return result
  })
  ctx.on('llm/stream', (request, next) => {
    if (waitCallId === undefined) return next()
    const results = request.messages.filter(message => message.role === 'tool')
    assert.equal(results.length, 1)
    const [result] = results
    assert(result !== undefined)
    assert.equal(result.toolCallId, waitCallId)
    assert.deepEqual(result.content, [{ type: 'text', text: '{"timedOut":true}' }])
    const queued = request.messages.slice(request.messages.indexOf(result) + 1)
    assert.deepEqual(
      queued.map(({ role, content }) => ({ role, content })),
      inputs.map(text => ({ role: 'user', content: [{ type: 'text', text }] })),
    )
    return next()
  })
}
