/** Held-message fixtures and hook stand-ins for the debugger tests. */
import { useSyncExternalStore } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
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

/** The `useX(select)` hook the slot renderer derives from an injected observable. */
export function hook<T>(source: ObservableSnapshot<T>) {
  return function useSource<R>(select: (state: T) => R): R {
    return select(useSyncExternalStore(listener => source.subscribe(listener), () => source.getSnapshot()))
  }
}
