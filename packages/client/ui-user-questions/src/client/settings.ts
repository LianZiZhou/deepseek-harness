/** Registration of the question preference rows in General settings while the Host serves `user-questions`. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { QuestionWaitRow, SubagentQuestionsRow, type QuestionSettings, type QuestionSettingsInjected } from './QuestionSettingsRows.tsx'

/** Profile entry id of the Host `user-questions` service whose volatile fields the rows edit. */
export const SETTINGS_NAMESPACE = 'user-questions'

/**
 * Register the wait selector and the subagent-question switch in the General
 * interaction group for as long as the Host serves the namespace.
 * @param ctx - client context carrying `configForms`, `slots`, and the `question` dictionaries.
 * @param locale - dictionary namespace holding the rows' copy.
 */
export function registerQuestionSettings(ctx: ClientContext, locale: 'question'): void {
  const form = ctx.configForms.get<QuestionSettings>(SETTINGS_NAMESPACE)
  const inject = (): QuestionSettingsInjected => ({
    hooks: { questionSettings: form },
    setTimeout: seconds => seconds === undefined ? form.unset('timeout') : form.set('timeout', seconds),
    setAllowSubagentQuestions: allowed => form.set('allowSubagentQuestions', allowed),
  })
  const slot = 'settings.general.group.interaction.item'
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NAMESPACE], () => {
    const disposeWait = ctx.slots.inject(slot, () => ctx.slots.register(
      { name: slot, id: 'user-questions-wait', order: 40, locale, inject }, QuestionWaitRow))
    const disposeSubagents = ctx.slots.inject(slot, () => ctx.slots.register(
      { name: slot, id: 'user-questions-subagents', order: 41, locale, inject }, SubagentQuestionsRow))
    return () => {
      disposeWait()
      disposeSubagents()
    }
  }), 'ui-user-questions: settings rows')
}
