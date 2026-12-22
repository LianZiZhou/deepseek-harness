/**
 * Floating Chat edit bar, pinned above the composer while edit mode is on:
 * the staged-change count with Discard and Apply, actions on the selected
 * messages, Exit, Host refusals, and the apply confirmation. While it shows,
 * it keeps the shared snapshot current.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { callResults, draftEdits, draftSize, shiftTarget } from './model.ts'
import type { ContextEditorSettings } from '../settings.ts'
import { DeleteAction, MoveActions } from './EditorParts.tsx'
import type { ContextEditorStore } from './store.ts'
import { applyDraft, useContextLoader, type ContextEditingRemote } from './use-context-editing.ts'
import css from './Editor.module.css'

/** Values the Chat edit bar registration injects. */
export interface ChatOverlayInjected extends ContextEditingRemote {
  hooks: {
    /** Revision of the Session's loaded event window; a change rereads the context. */
    revision: ObservableSnapshot<number>
    /** Accepted context editor preferences. */
    settings: ObservableSnapshot<ContextEditorSettings>
    /** Count of Session header requests to enter edit mode; each change after mount enters it. */
    editRequest: ObservableSnapshot<number>
  }
}

/** Props of the Chat edit bar. */
export type ChatOverlayProps = PropsRuntime<'conversation.chat.overlay'>
  & PropsStore<ContextEditorStore>
  & InjectFace<ChatOverlayInjected>
  & PropsLocale<'contextEditor'>

/**
 * Render the Chat edit bar while edit mode is on and the Peer may rewrite.
 * @param props - the store, Session access, the context read and rewrite, and locale.
 * @returns the bar, or nothing outside edit mode.
 */
export function ChatOverlay(props: ChatOverlayProps): ReactNode {
  const { useStore, useAccess, useEditRequest, actions } = props
  const enabled = useStore(state => state.enabled)
  const canRewrite = useAccess('session/rewrite')
  // The Session header menu enters edit mode; a request made before this view mounted is not replayed.
  const request = useEditRequest(count => count)
  const seenRequest = useRef(request)
  useEffect(() => {
    if (request === seenRequest.current) return
    seenRequest.current = request
    if (canRewrite && !enabled) actions.setEnabled(true)
  }, [request, canRewrite, enabled, actions])
  return enabled && canRewrite ? <EditBar {...props} /> : null
}

function EditBar({ useStore, actions, useSession, useRevision, useSettings, load, rewrite, t }: ChatOverlayProps): ReactNode {
  const state = useStore(current => current)
  const running = useSession(snapshot => snapshot.running)
  const revision = useRevision(value => value)
  const policy = useSettings(settings => settings.toolResults)
  const [acknowledged, setAcknowledged] = useState(false)
  useContextLoader({ active: true, revision, state, actions, load })
  const { snapshot, draft, selected } = state
  const move = useCallback((delta: -1 | 1): void => { actions.shift(selected, delta) }, [actions, selected])
  const remove = useCallback((withResults: boolean): void => { actions.deleteMessages(selected, withResults) }, [actions, selected])
  const clearSelection = useCallback((): void => { actions.select([]) }, [actions])
  const exit = useCallback((): void => { actions.setEnabled(false) }, [actions])
  const confirmApply = useCallback((): void => { actions.setConfirm({ kind: 'apply' }) }, [actions])
  const cancelApply = useCallback((): void => {
    actions.setConfirm(null)
    setAcknowledged(false)
  }, [actions])
  const apply = useCallback((): void => {
    setAcknowledged(false)
    void applyDraft(state, actions, rewrite, running)
  }, [state, actions, rewrite, running])
  const staged = draftSize(draft)
  const applicable = snapshot !== null && draftEdits(draft).length > 0
  const label = snapshot === null && state.error === null
    ? t('loadingContext')
    : staged === 0 ? t('mode') : t('staged', { count: String(staged) })
  return (
    <div className={css.toolbarSlot}>
      <div className={css.toolbar} role="toolbar" aria-label={t('mode')}>
        <span className={css.toolbarLabel}>{label}</span>
        {snapshot !== null && selected.length > 0 && (
          <>
            <span className={css.toolbarLabel}>{t('selected', { count: String(selected.length) })}</span>
            <span className={css.selection}>
              <MoveActions
                canUp={shiftTarget(snapshot, draft, selected, -1) !== undefined}
                canDown={shiftTarget(snapshot, draft, selected, 1) !== undefined}
                onMove={move}
                t={t}
              />
              <DeleteAction
                label={t('deleteSelected')}
                results={callResults(snapshot, draft, selected).length}
                policy={policy}
                onDelete={remove}
                t={t}
              />
            </span>
            <Button size="sm" onClick={clearSelection}>{t('clearSelection')}</Button>
          </>
        )}
        {staged > 0 && (
          <>
            <Button size="sm" variant="outline" onClick={actions.discard}>{t('discard')}</Button>
            <Button size="sm" variant="primary" disabled={!applicable || state.busy} onClick={confirmApply}>
              {t('apply')}
            </Button>
          </>
        )}
        <Button size="sm" className={css.exit} onClick={exit}>{t('exit')}</Button>
        {state.error !== null && (
          <span className={css.toolbarError} role="alert">{t('error', { message: state.error })}</span>
        )}
        <RiskConfirmation
          open={state.confirm !== null}
          title={t('confirm.applyTitle')}
          description={t('confirm.apply')}
          acknowledgeLabel={t('confirm.acknowledge')}
          cancelLabel={t('cancel')}
          closeLabel={t('cancel')}
          confirmLabel={t('apply')}
          acknowledged={acknowledged}
          disabled={state.busy}
          onAcknowledgedChange={setAcknowledged}
          onCancel={cancelApply}
          onConfirm={apply}
        />
      </div>
    </div>
  )
}
