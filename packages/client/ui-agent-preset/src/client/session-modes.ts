/** 供其他设置页为新会话选择模式：名单与会话模式页一致，名称也用同一份文案。 */
import type { SessionModes } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import { presetDisplayText, type AgentPresetSettingsKey } from './locales.ts'
import { currentPreset, type AgentPresetSettingsController } from './settings-store.ts'

/**
 * 组合出 `ctx.sessionModes`。
 * @param controller - 会话模式名单。
 * @param t - 当前语言的文案。
 * @returns 服务。
 */
export function createSessionModes(
  controller: AgentPresetSettingsController,
  t: (key: AgentPresetSettingsKey) => string,
): SessionModes {
  return {
    roster: controller.store,
    load: () => controller.load(),
    nameOf: id => presetDisplayText(currentPreset(controller.store.getSnapshot(), id), t).name,
  }
}
