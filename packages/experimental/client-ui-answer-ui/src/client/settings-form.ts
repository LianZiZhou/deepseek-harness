/** Staged settings of interactive answers, using the shared Plugins form model. */
import {
  SettingsFormModel, settingsBooleanField, settingsNumberField, settingsTextField,
  type SettingsFieldState, type SettingsFormActions, type SettingsFormScope,
  type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Generator } from '@deepseek-ai/dsh-answer-ui/types'

/** The fields this form edits; token and time limits stay in the profile. */
export interface AnswerUiSettingsValues {
  generator: Generator
  localModel: string
  localServer: string
  localEndpoint: string
  idleMinutes: number
  harnessAccess: boolean
}

/** Current drafts and the shared form status. */
export interface AnswerUiFormState extends SettingsFormShell {
  generator: SettingsFieldState
  localModel: SettingsFieldState
  localServer: SettingsFieldState
  localEndpoint: SettingsFieldState
  idleMinutes: SettingsFieldState
  harnessAccess: SettingsFieldState
}

/** Registration-side form observable and edit callbacks. */
export interface AnswerUiFormInjected extends SettingsFormActions {
  hooks: { answerUiForm: SnapshotStore<AnswerUiFormState> }
}

/** Longest idle time the Host accepts, in minutes. */
const MAX_IDLE_MINUTES = 1_440

/** Stages edits until the reader saves them; a save restarts the Host plugin with the new configuration. */
export class AnswerUiSettingsForm {
  private readonly form: SettingsFormModel<AnswerUiSettingsValues>
  private readonly state: SnapshotStore<AnswerUiFormState>

  /** @param scope - Host-backed configuration form of the `answer-ui` row. */
  constructor(scope: SettingsFormScope<AnswerUiSettingsValues>) {
    const minutes = settingsNumberField('idleMinutes')
    this.form = new SettingsFormModel(scope, [
      {
        // The page shows this choice as a switch, so its draft is the text of a boolean.
        field: 'generator',
        format: value => String(value === 'local'),
        parse: text => ({ kind: 'set', value: text === 'true' ? 'local' : 'agent' }),
      },
      settingsTextField('localModel'),
      settingsTextField('localServer'),
      settingsTextField('localEndpoint'),
      settingsBooleanField('harnessAccess'),
      {
        ...minutes,
        parse: (text) => {
          const parsed = minutes.parse(text)
          const value = parsed?.kind === 'set' ? Number(parsed.value) : 1
          return Number.isInteger(value) && value >= 1 && value <= MAX_IDLE_MINUTES ? parsed : undefined
        },
      },
    ])
    this.state = this.form.bind(() => ({
      ...this.form.shell(),
      generator: this.form.field('generator'),
      localModel: this.form.field('localModel'),
      localServer: this.form.field('localServer'),
      localEndpoint: this.form.field('localEndpoint'),
      idleMinutes: this.form.field('idleMinutes'),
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
