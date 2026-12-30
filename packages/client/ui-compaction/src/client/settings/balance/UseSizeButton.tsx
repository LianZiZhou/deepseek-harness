/** 把一个大小设给一个模型的按钮。 */

import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from '../locales.ts'
import css from './UseSizeButton.module.css'

/**
 * 渲染按钮。已经设好时按钮留在原位并停用点击，键盘焦点不会丢失。
 * @param props.size - 显示用的大小，例如 `400K`。
 * @param props.name - 模型名称。
 * @param props.used - 这个模型是否已经设为这个大小。
 * @param props.disabled - 设置当前是否不能修改。
 * @param props.t - 文案。
 * @param props.onUse - 点击时设置。
 * @returns 按钮。
 */
export function UseSizeButton({ size, name, used, disabled, t, onUse }: {
  readonly size: string
  readonly name: string
  readonly used: boolean
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onUse: () => void
}): ReactNode {
  return (
    <Button
      variant={used ? 'ghost' : 'outline'} size="sm" className={clsx(css.button, used && css.used)}
      disabled={disabled} aria-disabled={used || undefined} onClick={used ? undefined : onUse}
      aria-label={used ? undefined : t('advice.useFor', { size, name })}
    >
      {t(used ? 'advice.used' : 'advice.use', { size })}
    </Button>
  )
}
