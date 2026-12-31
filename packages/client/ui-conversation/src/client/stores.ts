/** Per-session Conversation store shared by the shell body and header. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConversationFocus, ConversationStoreState, ConversationViewRequest } from './contract/views.ts'
import type { DraftInput, DraftSnapshot } from './contract/draft-editor.ts'
import { isBlankDraft, parseStoredDraft, sameDraftContent } from './draft.ts'

const CONVERSATION_STORE_KEY = 'dsh.conversation'

/** Declared write set for the Conversation shell. */
type ConversationActions = {
  setDraft: (draft: ConversationStoreState, text: DraftInput) => void
  setView: (draft: ConversationStoreState, view: string) => void
  openView: (draft: ConversationStoreState, view: string, focus: ConversationFocus) => void
  completeViewRequest: (draft: ConversationStoreState) => void
}

/**
 * Declare per-session draft persistence and View selection.
 * @returns the store handle.
 */
export function createConversationStore(): EngineStoreHandle<ConversationStoreState, ConversationActions> {
  return defineStore({
    init: (): ConversationStoreState => ({ draft: '', view: null, viewRequest: null }),
    persist: CONVERSATION_STORE_KEY,
    actions: {
      setDraft: (d, text: DraftInput) => {
        // 打开 Session 会把原样的草稿再写一次，那不算编辑。
        const changed = !sameDraftContent(d.draft, text)
        d.draft = text
        if (isBlankDraft(text)) delete d.draftUpdatedAt
        else if (changed) d.draftUpdatedAt = Date.now()
      },
      setView: (d, view: string) => { d.view = view },
      openView: (d, view: string, focus: ConversationFocus) => {
        d.view = view
        d.viewRequest = { view, focus }
      },
      completeViewRequest: (d) => { d.viewRequest = null },
    },
  })
}

/**
 * Read the pending focus request restored from storage. The request is returned only when its `focus`
 * is an object with a string `kind`; any other value is dropped because the request is a one-shot jump.
 * Payload fields are not validated, because plugins add kinds; Views read them defensively.
 * @param request - `viewRequest` as rehydrated from the persisted store value.
 * @returns the request when its focus carries a kind tag, otherwise null.
 */
export function restoredViewRequest(request: unknown): ConversationViewRequest | null {
  if (typeof request !== 'object' || request === null) return null
  if (!('view' in request) || typeof request.view !== 'string') return null
  if (!('focus' in request) || typeof request.focus !== 'object' || request.focus === null) return null
  if (!('kind' in request.focus) || typeof request.focus.kind !== 'string') return null
  // The kind tag is the persisted discriminant; Views switch on it and ignore kinds they do not accept.
  return request as ConversationViewRequest
}

/**
 * Read a Session's draft before its input source is published to React.
 * @param sessionId - Session-scoped persistence suffix.
 * @returns saved semantic content, or an empty document when storage is absent or invalid.
 */
export function readConversationDraft(sessionId: SessionId): DraftSnapshot {
  const empty: DraftSnapshot = { text: '', references: [] }
  if (typeof localStorage === 'undefined') return empty
  try {
    const raw = localStorage.getItem(`${CONVERSATION_STORE_KEY}.${sessionId}`)
    if (raw === null) return empty
    const stored: unknown = JSON.parse(raw)
    if (typeof stored !== 'object' || stored === null || !('draft' in stored)) return empty
    return parseStoredDraft(stored.draft) ?? empty
  } catch (_error: unknown) {
    // Unavailable browser storage or malformed JSON has no usable saved draft.
    return empty
  }
}

/** 本设备保存的一份非空草稿。 */
export interface StoredDraft {
  readonly sessionId: SessionId
  readonly draft: DraftSnapshot
  /** 最后编辑时间（毫秒时间戳）；旧版本保存的草稿没有。 */
  readonly updatedAt?: number
}

/** 解析一条保存的对话状态；不是对象或无法解析时返回 undefined。 */
function parseConversationRecord(raw: string | null): Record<string, unknown> | undefined {
  try {
    const stored: unknown = JSON.parse(raw ?? 'null')
    return typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? { ...stored } : undefined
  } catch (_error: unknown) {
    // 损坏的 JSON 里没有可用的草稿。
    return undefined
  }
}

/**
 * 判断一个存储键是否属于某个 Session 的对话状态。
 * @param key - 浏览器存储键。
 * @returns 键带有对话状态前缀时为 true；同前缀的其他偏好值不是对象，枚举时会被跳过。
 */
export function isConversationKey(key: string): boolean {
  return key.startsWith(`${CONVERSATION_STORE_KEY}.`)
}

/**
 * 枚举本设备保存的全部非空草稿。
 * @returns 每个 Session 一份，顺序不定；存储不可用时为空。
 */
export function listStoredDrafts(): readonly StoredDraft[] {
  return conversationKeys().flatMap((key): StoredDraft[] => {
    const stored = parseConversationRecord(localStorage.getItem(key))
    const draft = parseStoredDraft(stored?.draft)
    if (stored === undefined || draft === undefined || isBlankDraft(draft)) return []
    const { draftUpdatedAt } = stored
    return [{
      sessionId: key.slice(CONVERSATION_STORE_KEY.length + 1) as SessionId,
      draft,
      ...typeof draftUpdatedAt === 'number' ? { updatedAt: draftUpdatedAt } : {},
    }]
  })
}

function conversationKeys(): readonly string[] {
  try {
    return Object.keys(localStorage).filter(isConversationKey)
  } catch (_error: unknown) {
    // 浏览器禁用或没有存储时，访问会抛错；这时没有保存的草稿。
    return []
  }
}

/**
 * 清空一个 Session 保存的草稿，保留同一条记录里的 View 选择和跳转请求。
 * @param sessionId - 草稿所属的 Session。
 */
export function clearStoredDraft(sessionId: SessionId): void {
  const key = `${CONVERSATION_STORE_KEY}.${sessionId}`
  const stored = parseConversationRecord(localStorage.getItem(key))
  if (stored === undefined) return
  const { draftUpdatedAt: _updatedAt, ...rest } = stored
  localStorage.setItem(key, JSON.stringify({ ...rest, draft: '' }))
}

/**
 * Read the persisted View preference before the Slot store is materialized.
 * @param sessionId - Session-scoped persistence suffix.
 * @returns the preferred View id, or null when storage has no usable value.
 */
export function readConversationViewPreference(sessionId: SessionId): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(`${CONVERSATION_STORE_KEY}.${sessionId}`)
    if (raw === null) return null
    const stored: unknown = JSON.parse(raw)
    if (typeof stored !== 'object' || stored === null || !('view' in stored)) return null
    return typeof stored.view === 'string' ? stored.view : null
  } catch {
    return null
  }
}
