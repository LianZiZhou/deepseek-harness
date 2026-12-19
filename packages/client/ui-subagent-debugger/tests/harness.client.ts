/** Held-message fixtures for the debugger tests. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SubagentDebuggerInterceptRequest } from '@deepseek-ai/dsh-subagent-message-debugger/types'

/** A held request with the given id. */
export function request(id: string, overrides: Partial<SubagentDebuggerInterceptRequest> = {}): Omit<SubagentDebuggerInterceptRequest, 'agent'> {
  return {
    id,
    kind: 'request',
    direction: 'main-to-sub',
    initial: true,
    senderSessionId: 'root' as SessionId,
    senderName: 'lead',
    targetName: 'researcher',
    text: `TASK ${id}`,
    attachments: 0,
    subagent: { name: 'researcher', label: 'Research the API', placement: { provider: 'spawn', local: true, creatorName: 'lead', depth: 1 } },
    readOnly: false,
    ...overrides,
  }
}
