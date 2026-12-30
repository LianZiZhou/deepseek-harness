/** Navigation icon of the idle-context settings page. */

import type { ReactNode } from 'react'
import { IconClockOutlineMedium, IconClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/**
 * Draw the clock, heavier while its page is open.
 * @param props - size and selection from the settings navigation.
 * @returns the icon.
 */
export function IdleSettingsIcon({ size, active }: PropsRuntime<'settings.section.icon'>): ReactNode {
  return active ? <IconClockOutlineMedium size={size} /> : <IconClockOutlineRegular size={size} />
}
