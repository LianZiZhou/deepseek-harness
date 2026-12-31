/** 设置导航里“聊天框预设”的图标。 */
import type { ReactNode } from 'react'
import { IconNewChatOutlineMedium, IconNewChatOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

/**
 * 显示导航图标；选中时加粗。
 * @param props - 设置导航给出的尺寸和选中状态。
 * @returns 图标。
 */
export function ComposerPresetsIcon({ size, active }: PropsRuntime<'settings.section.icon'>): ReactNode {
  return active ? <IconNewChatOutlineMedium size={size} /> : <IconNewChatOutlineRegular size={size} />
}
