/** 切到已有草稿的 Workspace 后，聊天框上方的一行说明：刚写的草稿留在了哪里。 */
import { useCallback, useEffect, type ReactNode } from 'react'
import {
  GlyphButton, IconCloseOutlineRegular, IconEditOutlineRegular, IconFolderCloseRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './KeptDraftNotice.module.css'

/** Props of {@link KeptDraftNotice}. */
export interface KeptDraftNoticeProps {
  /** 仍保存着那份草稿的 Session。 */
  readonly from: SessionId
  /** 那个 Session 所属的 Workspace 的名称；它已不属于任何 Workspace 时为 undefined。 */
  readonly workspace: string | undefined
  /** 回到那份草稿。 */
  readonly open: (id: SessionId) => void
  /** 收起说明；离开这个 Session 时也会调用。同一个 Session 期间须保持同一个函数。 */
  readonly dismiss: () => void
  readonly t: TranslateNS<'conversation'>
}

/**
 * 渲染草稿留在原处的说明。
 * @param props - 草稿所在的 Session 和 Workspace，以及打开和关闭操作。
 * @returns 一行说明，Workspace 名称是回到那份草稿的按钮。
 */
export function KeptDraftNotice({ from, workspace, open, dismiss, t }: KeptDraftNoticeProps): ReactNode {
  // “刚写的”只在切换后这一次成立，离开后再回来不应再出现。
  useEffect(() => dismiss, [dismiss])
  const goBack = useCallback((): void => { open(from) }, [open, from])
  return (
    <div className={css.seat}>
      <div className={css.notice} role="status">
        <IconEditOutlineRegular size={16} className={css.icon} aria-hidden="true" />
        <span className={css.body}>
          <span className={css.text}>{t('draft.kept')}</span>
          <Tooltip label={t('draft.keptOpen')} side="top" delayMs={300} portal>
            <button type="button" className={css.jump} onClick={goBack}>
              <IconFolderCloseRegular size={14} aria-hidden="true" />
              <span className={css.name}>{workspace ?? t('draft.keptPrevious')}</span>
            </button>
          </Tooltip>
        </span>
        <GlyphButton label={t('close')} onClick={dismiss}><IconCloseOutlineRegular size={14} /></GlyphButton>
      </div>
    </div>
  )
}
