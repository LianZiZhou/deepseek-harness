/** 供其他设置页为新会话选择模式：名单与会话模式页一致，名称也用同一份文案。 */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { presetDisplayText, type AgentPresetSettingsKey } from './locales.ts'
import { currentPreset, type AgentPresetSettingsController, type AgentPresetSettingsState } from './settings-store.ts'

/** `ctx.sessionModes`：为新会话选择模式所需的名单和名称。 */
export interface SessionModes {
  /** 模式名单；设置、连接变化后自动更新。 */
  readonly roster: HostObservable<AgentPresetSettingsState>
  /** 读取名单。 */
  load(): Promise<void>
  /**
   * 按当前语言得出模式的名称。
   * @param id - 模式 id。
   * @returns 名称；名单中没有时为 id 本身。
   */
  nameOf(id: string): string
}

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
