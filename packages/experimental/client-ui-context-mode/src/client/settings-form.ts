/** Staged context-mode settings using the shared Plugins form model. */
import { SettingsFormModel, settingsBooleanField, settingsNumberField, type SettingsFieldState, type SettingsFormActions,
  type SettingsFormScope, type SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Smallest result size the Host accepts as the storage threshold, mirroring the Host Config's minimum. */
export const MIN_TRIGGER_BYTES = 256

/** The fields this form edits; `tools`, `storageDir`, and `timeoutMs` stay in the profile. */
export interface ContextModeSettingsValues {
  enabledByDefault: boolean
  projectOverrides: { directory: string; enabled: boolean }[]
  gate: boolean
  executionTools: boolean
  instructions: boolean
  replaceTriggerBytes: number
}

type Overrides = ContextModeSettingsValues['projectOverrides']

function readOverrides(text: string): Overrides {
  const rows: unknown = JSON.parse(text)
  if (Array.isArray(rows) && rows.every((item: unknown): item is Overrides[number] => typeof item === 'object' && item !== null
    && 'directory' in item && typeof item.directory === 'string' && 'enabled' in item && typeof item.enabled === 'boolean')) return rows
  throw new TypeError('Invalid project override draft')
}

/** Current drafts and the shared form status. */
export interface ContextModeFormState extends SettingsFormShell {
  enabledByDefault: SettingsFieldState
  projectOverrides: ContextModeSettingsValues['projectOverrides']
  gate: SettingsFieldState
  executionTools: SettingsFieldState
  instructions: SettingsFieldState
  replaceTriggerBytes: SettingsFieldState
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
      {
        field: 'projectOverrides',
        // 只有项目选择器写入该字段，表单用文本表示草稿，保存时还原为数组。
        format: value => JSON.stringify(value ?? []),
        parse: text => ({ kind: 'set', value: readOverrides(text) }),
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
      gate: this.form.field('gate'),
      executionTools: this.form.field('executionTools'),
      instructions: this.form.field('instructions'),
      replaceTriggerBytes: this.form.field('replaceTriggerBytes'),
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
