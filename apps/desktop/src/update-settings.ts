/** 桌面更新通道与更新偏好独立读取，共用设置文件和保存失败处理。 */
import { appendFileSync } from 'node:fs'
import type { DesktopUpdatePreferences } from './ipc.ts'
import {
  DESKTOP_SETTINGS_VERSION, DesktopSettingsFile, DesktopSettingsFileError, type DesktopSettingsField, type DesktopStoredUpdates,
} from './settings-file.ts'
import type { DesktopUpdateChannel } from './update-channel.ts'

/** Config generation reported on feed metadata requests; 0 denotes missing, unmigrated, or suspended settings. */
export type DesktopUpdateConfigVersion = '0' | typeof DESKTOP_SETTINGS_VERSION

/** Invalid explicit fields suspend ordinary updates; only an unlocked installation may select nightly. */
export type DesktopUpdateSettingsResult =
  | {
    kind: 'ready'
    channel: DesktopUpdateChannel
    unlocked: boolean
    configVersion: DesktopUpdateConfigVersion
  }
  | { kind: 'error'; error: DesktopSettingsFileError }

/** 设置文件未指定时使用的更新偏好。 */
export const DEFAULT_DESKTOP_UPDATE_PREFERENCES: DesktopUpdatePreferences = {
  runtimePolicy: 'automatic',
  corePolicy: 'manual',
  idle: 'safe-point',
  awayMinutes: 10,
  nightStartHour: 2,
  nightEndHour: 6,
  composerHint: true,
}

/** 当前生效的更新偏好，以及让自动更新暂停的文件问题。 */
export interface DesktopUpdatePreferencesResult {
  /** 策略无效时该类更新改为手动；空闲条件无效或文件无法读取时两类更新都改为手动。 */
  readonly preferences: DesktopUpdatePreferences
  readonly problems: readonly DesktopSettingsFileError[]
}

/** No file watching; loading and explicit UI saves share shell storage and validation. */
export class DesktopUpdateSettings {
  private readonly file: DesktopSettingsFile
  readonly path: string

  /**
   * @param userData - Electron userData, independent of Host and DSH_HOME.
   * @param defaultChannel - Public channel used when the settings contain no selection.
   * @param availableChannels - Channels offered by this distribution; omitted keeps the default Stable/Development/Nightly gate.
   */
  constructor(
    userData: string,
    private readonly defaultChannel: DesktopUpdateChannel = 'stable',
    private readonly availableChannels?: readonly DesktopUpdateChannel[],
  ) {
    this.file = new DesktopSettingsFile(userData)
    this.path = this.file.path
  }

  /**
   * 读取更新偏好；缺失的字段使用默认值，无效的字段不会按默认值自动更新。
   * @returns 生效的偏好和需要记录的问题。
   */
  async loadPreferences(): Promise<DesktopUpdatePreferencesResult> {
    const defaults = DEFAULT_DESKTOP_UPDATE_PREFERENCES
    const result = await this.file.read()
    if (result.kind === 'missing') return { preferences: defaults, problems: [] }
    if (result.kind === 'error') {
      return { preferences: { ...defaults, runtimePolicy: 'manual', corePolicy: 'manual' }, problems: [result.error] }
    }
    const { runtimePolicy, corePolicy, idle, awayMinutes, nightStartHour, nightEndHour, composerHint } = result.fields
    const conditionInvalid = [idle, awayMinutes, nightStartHour, nightEndHour].some(field => field.kind === 'invalid')
    return {
      preferences: {
        runtimePolicy: conditionInvalid ? 'manual' : resolveField(runtimePolicy, defaults.runtimePolicy, 'manual'),
        corePolicy: conditionInvalid ? 'manual' : resolveField(corePolicy, defaults.corePolicy, 'manual'),
        idle: resolveField(idle, defaults.idle),
        awayMinutes: resolveField(awayMinutes, defaults.awayMinutes),
        nightStartHour: resolveField(nightStartHour, defaults.nightStartHour),
        nightEndHour: resolveField(nightEndHour, defaults.nightEndHour),
        composerHint: resolveField(composerHint, defaults.composerHint),
      },
      problems: [runtimePolicy, corePolicy, idle, awayMinutes, nightStartHour, nightEndHour, composerHint]
        .flatMap(field => field.kind === 'invalid' ? [field.error] : []),
    }
  }

  /**
   * @param preferences - 已验证的修改，可覆盖损坏的同名字段；其他字段保持不变。
   * @returns 确认写入后从文件读取的生效偏好；文件损坏或无法确认写入时拒绝。
   */
  async savePreferences(preferences: Partial<DesktopUpdatePreferences>): Promise<DesktopUpdatePreferencesResult> {
    await this.saveUpdates(preferences)
    return this.loadPreferences()
  }

  /** @returns Effective startup channel and unlock state, or an error requiring suspension; never creates a missing file. */
  async load(): Promise<DesktopUpdateSettingsResult> {
    const nightlyPublic = this.availableChannels?.includes('nightly') === true
    const result = await this.file.read()
    if (result.kind === 'error') return result
    if (result.kind === 'missing') return { kind: 'ready', channel: this.defaultChannel, unlocked: nightlyPublic, configVersion: '0' }
    if (result.fields.channel.kind === 'invalid') return { kind: 'error', error: result.fields.channel.error }
    if (result.fields.channelUnlocked.kind === 'invalid') return { kind: 'error', error: result.fields.channelUnlocked.error }
    const configVersion: DesktopUpdateConfigVersion = result.document.version === DESKTOP_SETTINGS_VERSION
      ? DESKTOP_SETTINGS_VERSION : '0'
    const unlocked = nightlyPublic || (configVersion === DESKTOP_SETTINGS_VERSION
      && result.fields.channelUnlocked.kind === 'valid'
      && result.fields.channelUnlocked.value)
    const rawSelected = result.fields.channel.kind === 'valid' ? result.fields.channel.value : this.defaultChannel
    const selected = this.availableChannels !== undefined && !this.availableChannels.includes(rawSelected)
      ? this.defaultChannel : rawSelected
    const channel: DesktopUpdateChannel = selected === 'nightly' && !unlocked ? 'stable' : selected
    return { kind: 'ready', channel, unlocked, configVersion }
  }

  /**
   * Persist the selected channel and effective nightly unlock state while preserving other fields.
   * @param channel - Validated UI selection.
   * @param unlocked - Effective nightly eligibility, including an explicitly confirmed unlock.
   * @returns After a confirmed write, including logged lock-release failures.
   * Uncertain writes reject without retry; diagnostics are appended to settings.json.save.jsonl.
   */
  async save(channel: DesktopUpdateChannel, unlocked: boolean): Promise<void> {
    await this.saveUpdates({ channel, channelUnlocked: unlocked })
  }

  private async saveUpdates(updates: Partial<DesktopStoredUpdates>): Promise<void> {
    try { await this.file.saveUpdates(updates) } catch (error) {
      if (!(error instanceof DesktopSettingsFileError) || error.problem.kind !== 'write') throw error
      const entry = {
        time: new Date().toISOString(),
        event: 'settings-save-failed',
        effect: error.problem.effect,
        path: this.path,
        reason: error.cause instanceof Error ? error.cause.message : String(error.cause),
      }
      try { appendFileSync(`${this.path}.save.jsonl`, `${JSON.stringify(entry)}\n`, { mode: 0o600, flush: true }) } catch (logError) {
        console.error('desktop settings: could not persist save warning', entry, logError)
      }
      if (error.problem.effect !== 'written') throw error
    }
  }
}

function resolveField<T>(field: DesktopSettingsField<T>, absent: T, invalid = absent): T {
  switch (field.kind) {
    case 'valid': return field.value
    case 'invalid': return invalid
    case 'absent': return absent
  }
}
