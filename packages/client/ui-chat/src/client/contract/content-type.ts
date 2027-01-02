/** Classifies Chat rows into the content types a reader can fold out of the flow. */
import type { NodeKey, NodeReference } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatContentType } from '../../chat-settings.ts'
import type { ChatNode } from './chat-nodes.ts'
import { isRunningTool } from './chat-nodes.ts'
import type { ProcessActivity } from './process-groups.ts'
import type { ChatNodeStore, ToolCallBlock } from './snapshot.ts'
import { isSubagentDelegationTool } from './turn-process.ts'

function delegates(call: ToolCallBlock): boolean {
  const name = isRunningTool(call) ? call.name : call.call?.name
  return name !== undefined && isSubagentDelegationTool(name)
}

/**
 * Name the foldable content type of one Chat row. A program whose recorded subcalls are all subagent delegations counts as
 * a delegation, so its type can change as subcalls arrive.
 * @param node - Chat Node behind the row.
 * @param groupPart - the Assistant part the row renders, when it renders only one.
 * @returns the content type, or undefined for rows that always stay: messages, replies, errors, Turn controls,
 * and Nodes from other packages.
 */
export function chatContentType(node: ChatNode, groupPart?: NodeReference['groupPart']): ChatContentType | undefined {
  switch (node.kind) {
    case 'assistant-step': return groupPart === 'reasoning' ? 'reasoning' : undefined
    case 'tool-call': {
      const { root } = node.data
      return delegates(root) || (root.subCalls.length > 0 && root.subCalls.every(delegates)) ? 'subagent' : 'tool'
    }
    case 'context': return 'context'
    case 'system-prompt': return 'system-prompt'
    case 'compaction':
    case 'manual-compaction': return 'compaction'
    case 'command': return 'command'
    case 'turn-trigger': return 'notice'
    case 'model-retry': return 'retry'
    default: return undefined
  }
}

/**
 * Keep the row references whose content type is not folded.
 * @param references - Node rows in display order.
 * @param nodes - store that owns the referenced Nodes.
 * @param folded - content types left out of the flow.
 * @returns the same array when nothing is folded, otherwise the remaining references.
 */
export function unfoldedReferences<Reference extends { readonly key: NodeKey; readonly groupPart?: NodeReference['groupPart'] }>(
  references: readonly Reference[],
  nodes: ChatNodeStore,
  folded: readonly ChatContentType[],
): readonly Reference[] {
  if (folded.length === 0) return references
  return references.filter((reference) => {
    const node = nodes.get(reference.key) as ChatNode | undefined
    const type = node === undefined ? undefined : chatContentType(node, reference.groupPart)
    return type === undefined || !folded.includes(type)
  })
}

/**
 * Name the content type that a process-group activity counts.
 * @param activity - ranked or running activity category.
 * @returns the content type whose folding removes that activity's rows.
 */
export function activityContentType(activity: ProcessActivity): ChatContentType {
  if (activity === 'context') return 'context'
  return activity === 'subagents' ? 'subagent' : 'tool'
}
