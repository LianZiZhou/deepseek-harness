/** 清空或删除草稿前的确认框。 */
import { useCallback, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './DraftRemovalDialog.module.css'

/** Props of {@link DraftRemovalDialog}. */
export interface DraftRemovalDialogProps<T> {
  /** 要清空或删除的内容，确认后交给 {@link onConfirm}。 */
  readonly target: T
  readonly title: string
  readonly description: string
  /** 确认按钮的文字。 */
  readonly confirmLabel: string
  readonly onConfirm: (target: T) => void
  readonly onCancel: () => void
  readonly t: (key: 'cancel' | 'close') => string
}

/**
 * 询问是否清空或删除草稿；初始焦点在取消按钮上。
 * @param props - 文案和两个结果的回调。
 * @returns 打开的确认框。
 */
export function DraftRemovalDialog<T>({
  target, title, description, confirmLabel, onConfirm, onCancel, t,
}: DraftRemovalDialogProps<T>): ReactNode {
  const confirm = useCallback((): void => { onConfirm(target) }, [onConfirm, target])
  return (
    <Modal open tone="warning" title={title} closeLabel={t('close')} onClose={onCancel}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="outline" className={css.confirm} onClick={confirm}>{confirmLabel}</Button>
        </>
      )}
    >
      <p className={css.description}>{description}</p>
    </Modal>
  )
}
