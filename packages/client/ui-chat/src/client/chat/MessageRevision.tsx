/** Pencil actions that put a pending steering message or a sent human message back into the composer. */
import { useCallback } from 'react'
import type { ReactNode } from 'react'
import type { ContentBlock, MessageId } from '@deepseek-ai/dsh-llm/types'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconEditOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeStore } from '../contract/snapshot.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import css from './MessageIconActions.module.css'

/** Joined text blocks of wire content. */
function textOf(content: readonly ContentBlock[]): string {
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/**
 * 从气泡对应的节点读取当前正文，避免把通知文本或展示标签放入编辑框。
 * @param nodes - 当前已加载的聊天节点。
 * @param messageId - 被编辑消息的持久标识。
 * @returns 最新正文，消息尚未加载时返回 undefined。
 */
export function currentMessageText(nodes: Pick<ChatNodeStore, 'values'>, messageId: MessageId): string | undefined {
  for (const value of nodes.values()) {
    const node = value as ChatNode
    if ((node.kind === 'user' || node.kind === 'steering') && node.data.messageId === messageId) {
      return node.data.revisedText ?? textOf(node.data.content)
    }
  }
  return undefined
}

/** Pencil button shared by pending steering and sent-message rows. */
export function MessageEditButton({ label, onClick }: { label: string; onClick: () => void }): ReactNode {
  return (
    <Tooltip label={label} side="bottom">
      <button type="button" className={css.action} aria-label={label} onClick={onClick}>
        <IconEditOutlineRegular />
      </button>
    </Tooltip>
  )
}

/** Composer operation injected into the sent-message edit action. */
export interface MessageRevisionInjected {
  /**
   * Put a sent message's current text into the composer as a revision.
   * @returns false while the composer is sending a message.
   */
  revise: (messageId: MessageId, text: string) => boolean
  notify: (text: string) => void
}

/** Full props of the sent-message edit entry. */
export type MessageRevisionActionProps = PropsRuntime<'conversation.chat.user-actions'> & MessageRevisionInjected
  & Pick<ChatViewSlotProps, 't'>

/**
 * Edit action for one sent human message: its current text, including earlier
 * revisions, enters the composer, and sending it revises the message.
 * @param props - owner message id, Chat and Session readers, and composer operation.
 * @returns the pencil button, or nothing for a subagent Session the user does not drive.
 */
export function MessageRevisionAction({ messageId, useChat, useSession, revise, notify, t }: MessageRevisionActionProps): ReactNode {
  const nodes = useChat(snapshot => snapshot.nodes)
  const drivable = useSession(snapshot => snapshot.subagent === null)
  const onClick = useCallback(() => {
    const text = currentMessageText(nodes, messageId)
    if (text !== undefined && !revise(messageId, text)) notify(t('message.edit.unavailable'))
  }, [messageId, nodes, notify, revise, t])
  if (!drivable) return null
  return <MessageEditButton label={t('message.edit')} onClick={onClick} />
}
