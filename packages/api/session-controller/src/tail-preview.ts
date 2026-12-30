/** 单会话的纯文本摘录。只进入主机检查点，不随列表或控制流广播。 */
import { isReplacementSurfaceEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

const MAX_PREVIEW_UNITS = 384

/** 只保留最近的可读回复，不持有长消息的底层字符串。 */
function excerpt(text: string): string {
  if (text.length <= MAX_PREVIEW_UNITS) return text
  let end = MAX_PREVIEW_UNITS - 1
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  return Buffer.from(text.slice(0, end), 'utf16le').toString('utf16le') + '…'
}

/** 版本一只持久化助手的可见文本；新用户输入与历史替换使旧摘录失效。 */
export const tailPreview: ProjectionDefinition<'sessionTailPreview', string | null> = {
  key: 'sessionTailPreview',
  stateSchema: z.string().min(1).max(MAX_PREVIEW_UNITS).nullable(),
  stateVersion: 1,
  init: () => null,
  apply(state, event) {
    if (isReplacementSurfaceEvent(event) || (event.type === 'user/message' && event.data.source.kind === 'user')) return null
    if (event.type !== 'assistant/message' || event.surfaceOp !== 'append') return state
    for (const block of event.data.message.content) {
      if (block.type !== 'text') continue
      const text = block.text.trim()
      if (text.length > 0) return excerpt(text)
    }
    return state
  },
}
