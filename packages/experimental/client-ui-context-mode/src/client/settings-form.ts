/** Staged context-mode settings using the shared Plugins form model. */
import {
  SettingsFormModel, settingsBooleanField, settingsNumberField, type SettingsFieldSpec, type SettingsFieldState, type SettingsFormActions,
  type SettingsFormScope, type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SyncConflictPolicy } from '@deepseek-ai/dsh-context-mode/types'

/** Smallest result size the Host accepts as the storage threshold, mirroring the Host Config's minimum. */
export const MIN_TRIGGER_BYTES = 256

/** 一个目录自己的设置，取代该目录的默认值。 */
export interface DirectoryOverride {
  directory: string
  enabled: boolean
}

/** The fields this form edits; `tools`, `storageDir`, and `timeoutMs` stay in the profile. */
export interface ContextModeSettingsValues {
  enabledByDefault: boolean
  projectOverrides: DirectoryOverride[]
  /** 没有单独设置的目录是否与其他程序的共享目录同步。 */
  syncByDefault: boolean
  syncOverrides: DirectoryOverride[]
  /** 两侧正文都改动过的文档由谁选择保留哪一份。 */
  syncConflicts: SyncConflictPolicy
  gate: boolean
  executionTools: boolean
  instructions: boolean
  replaceTriggerBytes: number
}

function readOverrides(text: string): DirectoryOverride[] {
  const rows: unknown = JSON.parse(text)
  if (Array.isArray(rows) && rows.every((item: unknown): item is DirectoryOverride => typeof item === 'object' && item !== null
    && 'directory' in item && typeof item.directory === 'string' && 'enabled' in item && typeof item.enabled === 'boolean')) return rows
  throw new TypeError('Invalid directory override draft')
}

/** 只有目录列表写入这类字段，表单用文本表示草稿，保存时还原为数组。 */
function overridesField(field: 'projectOverrides' | 'syncOverrides'): SettingsFieldSpec {
  return { field, format: value => JSON.stringify(value ?? []), parse: text => ({ kind: 'set', value: readOverrides(text) }) }
}

function isPolicy(text: string): text is SyncConflictPolicy {
  return text === 'ask' || text === 'agent'
}

/**
 * 读取一个目录的设置。与项目列表一致，只看目录自己的条目。
 * @param overrides - 草稿或已保存的单独设置。
 * @param directory - 要读取的目录。
 * @param fallback - 没有条目的目录跟随的默认值。
 * @returns 条目的值，没有条目时为默认值。
 */
export function directoryChoice(overrides: readonly DirectoryOverride[], directory: string, fallback: boolean): boolean {
  return overrides.find(item => item.directory === directory)?.enabled ?? fallback
}

/**
 * 生成修改一个目录后的草稿。已有条目保持原位，改回已保存的选择后没有待保存的改动。
 * @param overrides - 草稿中的单独设置。
 * @param directory - 要修改的目录。
 * @param enabled - 目录自己的设置；undefined 移除条目，目录重新跟随默认值。
 * @returns 字段的草稿文本。
 */
export function overridesDraft(overrides: readonly DirectoryOverride[], directory: string, enabled: boolean | undefined): string {
  const next = [...overrides]
  const at = next.findIndex(item => item.directory === directory)
  next.splice(at === -1 ? next.length : at, 1, ...enabled === undefined ? [] : [{ directory, enabled }])
  return JSON.stringify(next)
}

/** Current drafts and the shared form status. */
export interface ContextModeFormState extends SettingsFormShell {
  enabledByDefault: SettingsFieldState
  projectOverrides: DirectoryOverride[]
  syncByDefault: SettingsFieldState
  syncOverrides: DirectoryOverride[]
  syncConflicts: SettingsFieldState
  gate: SettingsFieldState
  executionTools: SettingsFieldState
  instructions: SettingsFieldState
  replaceTriggerBytes: SettingsFieldState
  /** Host 当前使用的值，首次读取完成前为 undefined。开关草稿与它比较，得出是否尚未保存。 */
  saved: ContextModeSettingsValues | undefined
}

/** Registration-side form observable and edit callbacks. */
export interface ContextModeFormInjected extends SettingsFormActions {
  hooks: { contextModeForm: SnapshotStore<ContextModeFormState> }
}

/** Stages edits until the reader saves them; a save remounts the Host plugin with the new configuration. */
export class ContextModeSettingsForm {
  private readonly form: SettingsFormModel<ContextModeSettingsValues>
  private readonly state: SnapshotStore<ContextModeFormState>

  /** @param scope - Host-backed configuration form of the `context-mode` row. */
  constructor(scope: SettingsFormScope<ContextModeSettingsValues>) {
    const bytes = settingsNumberField('replaceTriggerBytes')
    this.form = new SettingsFormModel(scope, [
      settingsBooleanField('enabledByDefault'),
      overridesField('projectOverrides'),
      settingsBooleanField('syncByDefault'),
      overridesField('syncOverrides'),
      {
        field: 'syncConflicts',
        format: value => typeof value === 'string' ? value : '',
        parse: text => text === '' ? { kind: 'clear' } : isPolicy(text) ? { kind: 'set', value: text } : undefined,
      },
      settingsBooleanField('gate'),
      settingsBooleanField('executionTools'),
      settingsBooleanField('instructions'),
      {
        ...bytes,
        parse: (text) => {
          const parsed = bytes.parse(text)
          return parsed?.kind === 'set' && (!Number.isInteger(parsed.value) || Number(parsed.value) < MIN_TRIGGER_BYTES) ? undefined : parsed
        },
      },
    ])
    this.state = this.form.bind(() => ({
      ...this.form.shell(),
      enabledByDefault: this.form.field('enabledByDefault'),
      projectOverrides: readOverrides(this.form.field('projectOverrides').text),
      syncByDefault: this.form.field('syncByDefault'),
      syncOverrides: readOverrides(this.form.field('syncOverrides').text),
      syncConflicts: this.form.field('syncConflicts'),
      gate: this.form.field('gate'),
      executionTools: this.form.field('executionTools'),
      instructions: this.form.field('instructions'),
      replaceTriggerBytes: this.form.field('replaceTriggerBytes'),
      saved: scope.getSnapshot().value,
    }))
  }

  /**
   * Expose the form to the bundle configuration entry.
   * @returns draft observable and shared edit and save actions.
   */
  inject(): ContextModeFormInjected { return { hooks: { contextModeForm: this.state }, ...this.form.actions() } }
  /** Release the accepted-value subscription. */
  dispose(): void { this.form.dispose() }
}
