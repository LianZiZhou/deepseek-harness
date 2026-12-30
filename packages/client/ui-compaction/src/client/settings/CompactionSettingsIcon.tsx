/** Navigation icon of the compaction settings page. */

import type { ReactNode } from 'react'
import { IconApiOutlineMedium, IconApiOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/**
 * Draw the icon that marks compaction in the conversation, heavier while its page is open.
 * @param props - size and selection from the settings navigation.
 * @returns the icon.
 */
export function CompactionSettingsIcon({ size, active }: PropsRuntime<'settings.section.icon'>): ReactNode {
  return active ? <IconApiOutlineMedium size={size} /> : <IconApiOutlineRegular size={size} />
}
