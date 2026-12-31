/**
 * 把各层给出的开场文字放进空白会话的输入框。
 * 用户没有碰过的文字随各层和模型变化；用户改过或删掉的文字不再放回，重新载入后也一样。
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionStart } from '@deepseek-ai/dsh-session-defaults/types'

/** 某个会话里放过的开场文字，保存在本浏览器。 */
interface OfferedText {
  /** 最近放进输入框、用户还没有碰过的文字。 */
  readonly last?: string
  /** 用户改过或删掉的文字。 */
  readonly dropped: readonly string[]
}

const NOTHING: OfferedText = { dropped: [] }
const STORAGE_PREFIX = 'dsh.session-defaults.opening-text.'

/**
 * 跟随每个已载入的空白会话，让它的输入框带上开场文字。
 * @param ctx - 带有会话和聊天框服务的插件上下文。
 * @returns 停止跟随；已经放进输入框的文字不变，此后按用户的草稿处理。
 */
export function followOpeningText(ctx: ClientContext): () => void {
  const following = new Map<SessionId, { readonly binding: SessionBinding; readonly stop: () => void }>()
  const sync = (): void => {
    const { byId } = ctx.sessions.list.getSnapshot()
    for (const [id, { binding, stop }] of following) {
      if (byId[id]?.blank === true && ctx.sessions.binding(id) === binding) continue
      following.delete(id)
      stop()
      // 会话开始之后不再需要记录。
      if (byId[id]?.blank === false) forget(STORAGE_PREFIX + id)
    }
    for (const { id, blank } of Object.values(byId)) {
      if (!blank || following.has(id)) continue
      const binding = ctx.sessions.binding(id)
      if (binding !== undefined) following.set(id, { binding, stop: followSession(ctx, binding) })
    }
  }
  // 放进去而没有碰过的文字不是用户的草稿。
  const unregister = ctx.conversation.input.registerPlacedText((id: SessionId) => recall(STORAGE_PREFIX + id).last)
  const stop = ctx.sessions.list.subscribe(sync)
  sync()
  return () => {
    stop()
    unregister()
    for (const entry of following.values()) entry.stop()
    following.clear()
  }
}

function followSession(ctx: ClientContext, binding: SessionBinding): () => void {
  const face = binding.session.projections.faceOf('sessionDefaults')
  const offer = (): void => { offerText(ctx, binding, face.getSnapshot() as SessionStart | null | undefined) }
  const stop = face.subscribe(offer)
  offer()
  return stop
}

function offerText(ctx: ClientContext, binding: SessionBinding, state: SessionStart | null | undefined): void {
  // 投影还没有到达时不知道该放什么。
  if (state === undefined) return
  const key = STORAGE_PREFIX + binding.sessionId
  if (state === null) {
    forget(key)
    return
  }
  const { input } = ctx.conversation
  const { draft } = input.for(binding.ctx).state.getSnapshot()
  const recorded = recall(key)
  const { last } = recorded
  const touched = last !== undefined && draft !== last
  const dropped = touched ? [...recorded.dropped, last] : recorded.dropped
  const target = state.startText === undefined || dropped.includes(state.startText) ? undefined : state.startText
  if (last !== undefined && !touched) {
    if (target === last) return
    const result = input.requestDraftInitialization(binding, { ...target === undefined ? {} : { prompt: target }, whenDraftExists: 'replace' })
    if (result === 'applied') remember(key, offered(target, dropped))
    return
  }
  const placed = target !== undefined && draft === ''
    && input.requestDraftInitialization(binding, { prompt: target, whenDraftExists: 'keep' }) === 'applied'
  if (placed || touched) remember(key, offered(placed ? target : undefined, dropped))
}

function offered(last: string | undefined, dropped: readonly string[]): OfferedText {
  return { ...last === undefined ? {} : { last }, dropped }
}

/** 读不到或内容不是本模块写的时，按没有放过处理。 */
function recall(key: string): OfferedText {
  try {
    const raw = localStorage.getItem(key)
    const value = raw === null ? undefined : JSON.parse(raw) as Partial<OfferedText> | null
    return Array.isArray(value?.dropped) ? value as OfferedText : NOTHING
  } catch (_storageUnavailable) {
    // 浏览器禁用了存储，或内容损坏；两种情况都只影响重新载入之后的记忆。
    return NOTHING
  }
}

function remember(key: string, value: OfferedText): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (_storageUnavailable) {
    // 存储已满或被禁用；本次的文字仍在输入框里，只是重新载入后不记得。
  }
}

function forget(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch (_storageUnavailable) {
    // 存储被禁用时没有记录需要删除。
  }
}
