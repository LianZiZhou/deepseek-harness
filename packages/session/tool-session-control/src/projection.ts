/** 从收件箱提交记录恢复委派关系，回放时不发送消息。@module */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { WorkspaceGroupId, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import type {} from './types.ts'

const sessionId = z.string().transform(brandString<SessionId>)
const workspaceId = z.string().transform(brandString<WorkspaceId>)
const summary = z.object({
  groupId: z.string().transform(brandString<WorkspaceGroupId>),
  sourceWorkspaceId: workspaceId,
  targetWorkspaceId: workspaceId,
  sourceSessionId: sessionId,
  targetSessionId: sessionId,
  title: z.string(),
  status: z.enum(['accepted', 'completed', 'failed']),
})

const receipt = summary.omit({ title: true, status: true }).extend({
  key: z.string(),
  fingerprint: z.string(),
  location: z.string(),
})

const messageKey = receipt.pick({ key: true, fingerprint: true })

const stateSchema = z.object({
  sessionId,
  records: z.array(summary),
  receipts: z.array(receipt.extend({ notice: z.string().transform(brandString<MessageId>).optional() })),
  messages: z.array(z.object({ sender: sessionId, key: z.string(), fingerprint: z.string(), id: z.string() })),
  answer: z.union([z.number().int().nonnegative(), z.literal('withheld')]).nullable(),
  settled: z.number().int().nonnegative().nullable(),
})

/** 主机仅保存重试、复核和回传需要的任务信息。 */
export type DelegationState = z.output<typeof stateSchema>

/** 客户端摘要不公开本地路径或幂等键。 */
export const delegationProjection = {
  key: 'workspaceDelegations',
  stateSchema,
  stateVersion: 2,
  init: header => ({ sessionId: header.id, records: [], receipts: [], messages: [], answer: null, settled: null }),
  apply(state: DelegationState, event): DelegationState {
    if (event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'turn/end') {
      if (state.settled !== null) return state
      const incoming = state.records.find(item => item.targetSessionId === state.sessionId)
      if (!incoming) return state
      if (event.type === 'user/message') {
        // 同轮中的用户插话或其他会话消息不属于本次任务授权。
        const { source } = event.data
        if (source.kind === 'user' || (source.kind === 'agent-message' && source.senderSessionId !== incoming.sourceSessionId)) {
          return { ...state, answer: 'withheld' }
        }
        return state
      }
      if (event.type === 'assistant/message') return state.answer === 'withheld' ? state : { ...state, answer: event.seq }
      // 只结算新会话的首轮；后续用户对话和追问不能触发第二次回传。
      const status = event.data.reason.kind === 'completed' && state.answer !== null ? 'completed' : 'failed'
      return { ...state, settled: event.seq, records: state.records.map(item => item === incoming ? { ...item, status } : item) }
    }
    if (event.type !== 'agent/inbox/spliced') return state
    for (const { id, source } of event.data.inserted) {
      if (source.kind === 'tool' && 'workspaceDispatch' in source) {
        const binding = receipt.parse(source.workspaceDispatch)
        if (binding.sourceSessionId === state.sessionId && !state.receipts.some(item => item.key === binding.key)) {
          state = { ...state, receipts: [...state.receipts, { ...binding, notice: id }] }
        }
        continue
      }
      if (source.kind !== 'agent-message') continue
      if ('workspaceMessage' in source) {
        const message = messageKey.parse(source.workspaceMessage)
        const sender = source.senderSessionId
        if (state.messages.some(item => item.sender === sender && item.key === message.key)) continue
        state = { ...state, messages: [...state.messages, { ...message, sender, id }] }
      }
      if (!('workspaceDelegation' in source)) continue
      const link = summary.parse(source.workspaceDelegation)
      const sender = state.sessionId === link.targetSessionId ? link.sourceSessionId : link.targetSessionId
      if (state.sessionId !== link.sourceSessionId && state.sessionId !== link.targetSessionId) continue
      if (source.senderSessionId !== sender) continue
      const prior = state.records.find(item => item.targetSessionId === link.targetSessionId)
      if (!prior) {
        const reserved = state.receipts.find(item => item.targetSessionId === link.targetSessionId)
        if (!reserved && link.status !== 'accepted') continue
        // 目标入队才生成公开摘要。重试可能直接核实目标已结束。
        const receipts = reserved ? state.receipts : [...state.receipts, receipt.parse(source.workspaceDelegation)]
        state = { ...state, records: [...state.records, link], receipts }
      } else if (prior.status === 'accepted' && link.status !== 'accepted' && state.sessionId === link.sourceSessionId) {
        state = { ...state, records: state.records.map(item => item === prior ? { ...item, status: link.status } : item) }
      }
    }
    return state
  },
  wire: { viewSchema: z.array(summary), view: state => state.records },
} satisfies ProjectionDefinition<'workspaceDelegations', DelegationState>
