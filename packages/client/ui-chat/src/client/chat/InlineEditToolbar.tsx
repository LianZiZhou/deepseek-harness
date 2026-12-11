/**
 * Floating Chat edit-mode bar, pinned above the composer while edit mode is on:
 * the staged-change count with Discard and Apply, Exit, Host refusals, and the
 * apply confirmation. The Session header menu enters edit mode.
 */

import { useState } from 'react'
import { Button, RiskConfirmation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { draftEdits, draftSize, type InlineEditState } from '../contract/inline-edit.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import css from './InlineEdit.module.css'

/**
 * Render the edit-mode bar of one Chat view in edit mode.
 * @param props - the inline-edit state, its commands, and locale.
 * @returns the floating bar.
 */
export function InlineEditToolbar({ state, onExit, onDiscard, onConfirming, onApply, t }: {
  state: InlineEditState
  onExit: () => void
  onDiscard: () => void
  onConfirming: (confirming: boolean) => void
  onApply: () => void
  t: ChatViewSlotProps['t']
}) {
  const [acknowledged, setAcknowledged] = useState(false)
  const staged = draftSize(state.draft)
  const applicable = state.snapshot !== null && draftEdits(state.snapshot, state.draft).length > 0
  return (
    <div className={css.toolbarSlot}>
      <div className={css.toolbar} role="toolbar" aria-label={t('inlineEdit.mode')}>
        <span className={css.toolbarLabel}>
          {state.snapshot === null && state.error === null
            ? t('inlineEdit.loading')
            : staged === 0 ? t('inlineEdit.mode') : t('inlineEdit.staged', { count: String(staged) })}
        </span>
        {staged > 0 && (
          <>
            <Button size="sm" variant="outline" onClick={onDiscard}>{t('inlineEdit.discard')}</Button>
            <Button size="sm" variant="primary" disabled={!applicable || state.busy} onClick={() => { onConfirming(true) }}>
              {t('inlineEdit.apply')}
            </Button>
          </>
        )}
        <button type="button" className={css.textAction} onClick={onExit}>{t('inlineEdit.exit')}</button>
        {state.error !== null && (
          <span className={css.toolbarError} role="alert">{t('inlineEdit.error', { message: state.error })}</span>
        )}
        <RiskConfirmation
          open={state.confirming}
          title={t('inlineEdit.confirmTitle')}
          description={t('inlineEdit.confirm')}
          acknowledgeLabel={t('inlineEdit.acknowledge')}
          cancelLabel={t('inlineEdit.cancel')}
          closeLabel={t('inlineEdit.cancel')}
          confirmLabel={t('inlineEdit.apply')}
          acknowledged={acknowledged}
          disabled={state.busy}
          onAcknowledgedChange={setAcknowledged}
          onCancel={() => {
            onConfirming(false)
            setAcknowledged(false)
          }}
          onConfirm={() => {
            setAcknowledged(false)
            onApply()
          }}
        />
      </div>
    </div>
  )
}
