/**
 * Behavior shared by the views that drive a context editor store: reading the
 * model context after the Session log changes, and applying the staged draft
 * as one rewrite.
 */

import { useCallback, useEffect, useRef } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  SessionContextValue, SessionEdit, SessionRewriteValue,
} from '@deepseek-ai/dsh-api-session-controller/types'
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import { draftEdits, draftThrough, editSnapshot } from './model.ts'
import { editorFrozen, type ContextEditorState, type ContextEditorStore } from './store.ts'

/** Delay before rereading the model context after the log changes, so a streaming turn rereads at most this often. */
const REFRESH_DELAY_MS = 500

/** Rewrite request fields a view supplies; the Session id is bound by the registration. */
export interface ContextRewrite {
  readonly expectedCursor: number
  readonly throughSeq: number
  readonly edits: readonly SessionEdit[]
  readonly interrupt?: boolean
  readonly resume?: boolean
}

/** Session-bound context read and log rewrite injected into every view of the plugin. */
export interface ContextEditingRemote {
  /** Read the current model context. */
  load: () => Promise<RemoteResult<SessionContextValue>>
  /** Rewrite the Session log in place. */
  rewrite: (request: ContextRewrite) => Promise<RemoteResult<SessionRewriteValue>>
}

/**
 * Keep the store's snapshot current while `active`: read it at once when
 * none is loaded, and again shortly after each log revision, unless staged
 * changes or open editors address the loaded snapshot.
 * @param options - whether to read, the log revision, the store state and actions, and the read.
 * @returns a refresh that reads now.
 */
export function useContextLoader(options: {
  active: boolean
  revision: number
  state: ContextEditorState
  actions: BoundActions<ContextEditorStore>
  load: ContextEditingRemote['load']
}): () => void {
  const { active, revision, state, actions, load } = options
  const generation = useRef(0)
  const refresh = useCallback((): void => {
    const current = ++generation.current
    void load().then((result) => {
      // A newer read supersedes this response.
      if (current !== generation.current) return
      if (result.ok) actions.setSnapshot(editSnapshot(result.value), null)
      else actions.setSnapshot(null, result.error.message)
    })
  }, [load, actions])
  const frozen = editorFrozen(state)
  const loaded = state.snapshot !== null
  useEffect(() => {
    if (!active || frozen) return
    const timer = setTimeout(refresh, loaded ? REFRESH_DELAY_MS : 0)
    return () => { clearTimeout(timer) }
  }, [active, frozen, loaded, revision, refresh])
  return refresh
}

/**
 * Apply the store's confirmed draft as one rewrite. A restart confirmation
 * cuts the log after its message and resumes the agent loop there.
 * @param state - store state with an open confirmation.
 * @param actions - store actions.
 * @param rewrite - the Session-bound rewrite.
 * @param running - a turn is running and must be interrupted first.
 * @returns when the rewrite settles.
 */
export async function applyDraft(
  state: ContextEditorState,
  actions: BoundActions<ContextEditorStore>,
  rewrite: ContextEditingRemote['rewrite'],
  running: boolean,
): Promise<void> {
  const { snapshot, confirm } = state
  if (snapshot === null || confirm === null) return
  const throughSeq = confirm.kind === 'restart' ? confirm.seq : snapshot.cursor
  const draft = confirm.kind === 'restart' ? draftThrough(state.draft, throughSeq) : state.draft
  actions.startApply()
  const result = await rewrite({
    expectedCursor: snapshot.cursor,
    throughSeq,
    edits: draftEdits(draft),
    interrupt: running,
    ...confirm.kind === 'restart' ? { resume: true } : {},
  })
  actions.settleApply(result.ok ? null : result.error.message)
}
