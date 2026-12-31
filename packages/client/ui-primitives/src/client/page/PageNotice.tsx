/** 页面内容旁边的单行提示。 */
import type { ReactNode } from 'react'
import { IconInfoOutlineRegular, IconWarningOutlineRegular } from '../icons/index.tsx'
import css from './PageNotice.module.css'

/** {@link PageNotice} 的属性。 */
export interface PageNoticeProps {
  /** `warning` 表示有值不能使用，或者保存会改变别的内容。 */
  readonly tone?: 'info' | 'warning'
  /** 提示内容，以及后面的操作。 */
  readonly children: ReactNode
}

/**
 * 画一条提示。
 * @param props - 语气和内容。
 * @returns 提示条。
 */
export function PageNotice({ tone = 'info', children }: PageNoticeProps): ReactNode {
  const Icon = tone === 'warning' ? IconWarningOutlineRegular : IconInfoOutlineRegular
  return (
    <div className={css.notice} data-tone={tone} role="status">
      <span className={css.icon}><Icon size={16} aria-hidden="true" /></span>
      {typeof children === 'string' ? <span className={css.text}>{children}</span> : children}
    </div>
  )
}
