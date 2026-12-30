/** Staged settings of interactive answers, using the shared Plugins form model. */
import {
  SettingsFormModel, settingsBooleanField,
  type SettingsFieldState, type SettingsFormActions, type SettingsFormScope,
  type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Generator } from '@deepseek-ai/dsh-answer-ui/types'

/** The fields this form edits. */
export interface AnswerUiSettingsValues {
  /** A profile saved by an earlier version can still name the removed local model. */
  generator: Generator | 'local'
  harnessAccess: boolean
}

/** Current drafts and the shared form status. */
export interface AnswerUiFormState extends SettingsFormShell {
  generator: SettingsFieldState
  harnessAccess: SettingsFieldState
}

/** Registration-side form observable and edit callbacks. */
export interface AnswerUiFormInjected extends SettingsFormActions {
  hooks: { answerUiForm: SnapshotStore<AnswerUiFormState> }
}

/**
 * Read who writes interfaces from a saved value or a draft. As on the Host, the removed local model means the default.
 * @param text - saved or staged text.
 * @returns the choice in effect.
 */
export function generatorOf(text: string): Generator {
  return text === 'agent' || text === 'subagent' ? text : 'auto'
}

/** Stages edits until the reader saves them; a save restarts the Host plugin with the new configuration. */
export class AnswerUiSettingsForm {
  private readonly form: SettingsFormModel<AnswerUiSettingsValues>
  private readonly state: SnapshotStore<AnswerUiFormState>

  /** @param scope - Host-backed configuration form of the `answer-ui` row. */
  constructor(scope: SettingsFormScope<AnswerUiSettingsValues>) {
    this.form = new SettingsFormModel(scope, [
      {
        field: 'generator',
        format: value => generatorOf(String(value)),
        parse: text => ({ kind: 'set', value: text }),
      },
      settingsBooleanField('harnessAccess'),
    ])
    this.state = this.form.bind(() => ({
      ...this.form.shell(),
      generator: this.form.field('generator'),
      harnessAccess: this.form.field('harnessAccess'),
    }))
  }

  /**
   * Expose the form to the bundle configuration entry.
   * @returns draft observable and shared edit and save actions.
   */
  inject(): AnswerUiFormInjected { return { hooks: { answerUiForm: this.state }, ...this.form.actions() } }
  /** Release the accepted-value subscription. */
  dispose(): void { this.form.dispose() }
}
