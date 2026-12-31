/** 页面顶部和聊天框下方的单行提示。 */
import type { ReactNode } from 'react'
import { IconInfoOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './SessionDefaultsPage.module.css'

/**
 * 画一条提示。
 * @param props.tone - `warning` 表示有值没有用上或不能用。
 * @param props.children - 提示内容，以及后面的操作。
 * @returns 提示条。
 */
export function Strip({ tone = 'info', children }: { readonly tone?: 'info' | 'warning'; readonly children: ReactNode }): ReactNode {
  const Icon = tone === 'warning' ? IconWarningOutlineRegular : IconInfoOutlineRegular
  return (
    <div className={css.strip} data-tone={tone} role="status">
      <span className={css.stripIcon}><Icon size={16} aria-hidden="true" /></span>
      {children}
    </div>
  )
}
