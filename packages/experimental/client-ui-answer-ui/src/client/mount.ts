/** Remote contribution and registrations of interactive answers: fence, tool row, turn tail, and settings page. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-answer-ui/remote'
import type { LocalModelStatus } from '@deepseek-ai/dsh-answer-ui/types'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { openHarness, type HarnessFace } from './harness.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { UiPrograms, type ProgramWorker } from './runtime/programs.ts'
import type { OutgoingText } from './runtime/protocol.ts'
import { AnswerUiSettings, type LocalModelInjected, type LocalModelView } from './settings/AnswerUiSettings.tsx'
import { AnswerUiSettingsForm, type AnswerUiSettingsValues } from './settings-form.ts'
import { answerUiDefinition } from './turn-interfaces.ts'
import { GeneratedTail, RenderUiRow, UiFence, type GeneratedInjected, type PlacementInjected } from './view/placements.tsx'

/** Services required to mount the Remote and the page entries. */
export const inject = ['remote', 'slots', 'locale', 'configForms', 'sessions', 'uiConversation']

/** Package whose page carries the settings. */
export const BUNDLE = '@deepseek-ai/dsh-answer-ui-bundle'
/** Row id of the Host plugin in the bundle's patch, which names its settings entry. */
const ROW = 'answer-ui'
const ID = '@deepseek-ai/dsh-client-ui-answer-ui'

/** Write `send()` calls as message text; data stays visible to the user as JSON. */
function promptOf(texts: readonly OutgoingText[]): string {
  return texts.map(({ text, data }) => data === undefined ? text : `${text}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``).join('\n\n')
}

function registerPlacements(ctx: Context, programs: UiPrograms, harness: HarnessFace): void {
  const placement = (session: SessionId): PlacementInjected => ({
    programs, session, harness,
    compose: (texts) => {
      const scope = ctx.sessions.scope(session)
      const binding = ctx.sessions.binding(session)
      const conversation = scope?.get('conversation')
      if (scope === undefined || binding === undefined || conversation === undefined) return
      conversation.input.requestDraftInitialization(binding, { prompt: promptOf(texts), whenDraftExists: 'append' })
      conversation.input.for(scope).focus()
    },
  })
  const settled = createSnapshotStore<ReadonlySet<string>>(new Set())
  const generated = (session: SessionId): GeneratedInjected => ({
    ...placement(session), settled, hooks: { settledInterfaces: settled },
    follow: (callId, onText) => {
      const lifetime = new AbortController()
      void (async () => {
        try {
          for await (const text of ctx.remote.answerUi.follow(session, callId, lifetime.signal)) onText(text)
        } catch (error) {
          // The recorded result shows the interface without its live text.
          if (!lifetime.signal.aborted) ctx.logger.warn(`answer-ui: live text stopped: ${String(error)}`)
        }
      })()
      return () => { lifetime.abort() }
    },
  })
  ctx.uiConversation.events.register(answerUiDefinition)
  ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register(
    { name: 'conversation.chat.markdown.fence', key: 'ui', id: ID, locale: NS, inject: placement }, UiFence))
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'render_ui', locale: NS, inject: generated }, RenderUiRow))
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
    { name: 'conversation.chat.turnTail', id: ID, locale: NS, inject: generated }, GeneratedTail))
}

function registerSettings(ctx: Context, scope: SettingsFormScope<AnswerUiSettingsValues>): void {
  const form = new AnswerUiSettingsForm(scope)
  ctx.effect(() => () => { form.dispose() })
  const status = createSnapshotStore<LocalModelView>({ phase: 'loading' })
  const show = (value: LocalModelStatus | undefined): void => {
    status.set(value === undefined ? { phase: 'unreachable' } : { phase: 'ready', status: value })
  }
  const refresh = async (): Promise<void> => {
    try {
      const result = await ctx.remote.answerUi.localStatus()
      show(result.ok ? result.value : undefined)
    } catch (_unreachable) {
      // A transport failure and a Host refusal read the same on the page.
      show(undefined)
    }
  }
  const act = async (action: () => Promise<unknown>): Promise<void> => {
    await action().catch(() => undefined)
    await refresh()
  }
  const local: LocalModelInjected = {
    hooks: { localModel: status },
    refresh,
    prepareLocal: () => act(() => ctx.remote.answerUi.prepareLocal()),
    stopLocal: () => act(() => ctx.remote.answerUi.stopLocal()),
  }
  const config = form.inject()
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE, locale: NS,
    inject: () => ({ ...config, ...local, hooks: { ...config.hooks, ...local.hooks } }),
  }, AnswerUiSettings))
}

/**
 * Mount the Remote and the page entries.
 * @param ctx - Client plugin lifetime.
 * @param contribution - generated Remote definitions.
 * @param spawn - starts the sandbox Worker on first use.
 * @returns disposer that removes both contributions.
 */
export async function mountAnswerUi(
  ctx: Context, contribution: TypertRemoteContribution, spawn: () => ProgramWorker,
): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:answerUi', ...inject.slice(1)], (child) => {
    child.effect(() => child.locale.register(NS, { en, zh, ja, es, fr, de, ru, pt }))
    const settings = child.configForms.get<AnswerUiSettingsValues>(ROW)
    const harness = openHarness(child, settings, BUNDLE)
    const programs = new UiPrograms(spawn, harness.lists)
    child.effect(() => () => { programs.dispose() })
    registerPlacements(child, programs, harness)
    registerSettings(child, settings)
  })
  const unmount = async (): Promise<void> => {
    await ui.dispose()
    await unmountRemote()
  }
  try { await ui } catch (error) { await unmount(); throw error }
  return unmount
}
