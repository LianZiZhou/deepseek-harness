/**
 * Prompt-preset surface plugin, browser half — two surfaces over one roster:
 * a Library page that orders presets, edits their rule stacks and model
 * selectors, and previews the stack they form, and a switcher in the task
 * header beside the mode chip with temporary per-task toggles.
 *
 * The switcher is a live control rather than a label, which is what separates
 * it from the agent-preset surfaces: a task's composition is fixed once it
 * starts, while its prompt is re-rendered every step, so switching mid-task is
 * an honest offer.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: pulls the Session Controller service merge (ctx.sessions).
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ctx.remote merge and the forwarded-event key face.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the ctx.modelDirectories merge.
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
// Type-only: pulls the Library's SlotMap merge (the 'library.page' entry).
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// 只有类型：ctx.defaultTargets，以及默认值部件的插槽。
import type {} from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values'
import { PresetsPage } from './PresetsPage.tsx'
import type { PromptPresetPageInjected } from './PresetsPage.tsx'
import { PromptPresetSeat } from './PromptPresetSeat.tsx'
import type { PromptPresetSeatInjected } from './PromptPresetSeat.tsx'
import { PromptPresetPageController } from './page-store.ts'
import { PromptPresetRosterReader, PromptPresetSeatController } from './seat-store.ts'
import { PromptPresetModelsDevController } from './models-dev-store.ts'
import { de, en, es, fr, ja, pt, ru, zh, type PromptPresetKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Prompt-preset surface copy. */
    'settings.promptPreset': PromptPresetKey
  }
}

/** The settings namespace whose commits move both surfaces. */
export const PROMPT_PRESET_SETTINGS_NS = 'prompt-presets'

export type { PromptPresetPageInjected, PromptPresetPageProps } from './PresetsPage.tsx'
export type { PromptPresetSeatInjected, PromptPresetSeatProps } from './PromptPresetSeat.tsx'
export type { PromptPresetPageState, PreviewState, PreviewScope, PageNotice } from './page-store.ts'
export type { ModelsDevState } from './models-dev-store.ts'
export type { PromptPresetSeatState, PresetOption } from './seat-store.ts'
export type { Blocker, DraftRule, PresetDraft } from './preset-model.ts'

/** Required services (cordis fiber inject). */
export const inject = [
  'slots', 'sessions', 'locale', 'remote', 'remote:promptPresets', 'remote:modelCatalog', 'modelDirectories',
]

/**
 * Mount the prompt-preset surfaces: the Library page and the task switcher.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const seats = new WeakMapWithValues<SessionBinding, PromptPresetSeatController>()
  const roster = new PromptPresetRosterReader(ctx)
  const reloadSeats = (): void => {
    roster.invalidate()
    for (const seat of seats.values) void seat.load()
  }
  const page = new PromptPresetPageController(ctx, reloadSeats)
  ctx.effect(() => () => { page.dispose() }, 'ui-prompt-preset: preview debounce')
  // The chat model menu shows this same catalog, so both lists refresh on the same Host changes.
  const directory = ctx.modelDirectories
  const modelsDev = new PromptPresetModelsDevController(ctx)
  ctx.effect(() => () => { modelsDev.dispose() }, 'ui-prompt-preset: models.dev catalog')

  const seatFor = (scope: ClientContext, binding: SessionBinding): PromptPresetSeatController => {
    let seat = seats.get(binding)
    if (seat !== undefined) return seat
    seat = new PromptPresetSeatController(scope, () =>
      scope.sessions.binding(binding.sessionId) === binding ? binding.sessionId : undefined, roster)
    seats.set(binding, seat)
    binding.ctx.effect(() => () => {
      seats.delete(binding)
    }, 'ui-prompt-preset: Provider binding')
    return seat
  }

  ctx.effect(() => ctx.locale.register('settings.promptPreset', { zh, en, ja, es, fr, de, ru, pt }),
    'ui-prompt-preset: dictionaries')

  ctx.effect(() => {
    // A preset edited from either surface, and a reconnect, both move the
    // roster every surface reads.
    const refresh = (): void => {
      if (page.store.getSnapshot().status !== 'idle') void page.load()
      reloadSeats()
    }
    const disposers = [
      ctx.remote.$on('settings/document-updated', (ns) => {
        if (ns !== PROMPT_PRESET_SETTINGS_NS) return
        refresh()
      }),
      ctx.remote.$on('prompt-preset/changed', () => { refresh() }),
      ctx.on('connection/reset', () => {
        modelsDev.reset()
        refresh()
      }),
      ctx.remote.$on('model-catalog/updated', () => { modelsDev.invalidate() }),
    ]
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-prompt-preset: roster refresh')

  // The session the preview runs against: the one the main view is showing,
  // because which sections exist depends on that task's own composition.
  const previewSummary = (scope: ClientContext) => Object.values(scope.sessions.list.getSnapshot().byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)
  const retarget = (scope: ClientContext): void => {
    const summary = previewSummary(scope)
    page.setPreviewSession(summary?.id, summary?.projectionValues?.promptTemplates?.active ?? [], summary?.displayTitle)
  }

  const pageInjected = (): PromptPresetPageInjected => ({
    hooks: {
      promptPresetPage: page.store,
      promptPresetModelCatalog: directory.catalogState,
      promptPresetModelsDev: modelsDev.store,
      locale: ctx.locale,
    },
    pickerGroups: groups => directory.pickerGroups(groups),
    refreshModelCatalog: () => { void directory.refreshCatalog() },
    ensureModelsDev: () => { modelsDev.ensure() },
    refreshModelsDev: () => { void modelsDev.refresh() },
    setEnabled: (id, enabled) => page.setEnabled(id, enabled),
    move: (id, to) => page.move(id, to),
    setExclusive: (exclusive) => { page.setExclusive(exclusive) },
    setMatch: (match) => { page.setMatch(match) },
    setPreviewScope: (scope) => { page.setPreviewScope(scope) },
    load: () => page.load(),
    select: (id: string) => { page.select(id) },
    confirmSwitch: () => { page.confirmSwitch() },
    cancelSwitch: () => { page.cancelSwitch() },
    beginCreate: () => { page.beginCreate() },
    duplicate: (id, name) => { page.duplicate(id, name) },
    changeTargets: (change) => { page.changeTargets(change) },
    reloadTargets: () => { page.reloadTargets() },
    dropDefault: () => { page.dropDefault() },
    discard: () => { page.discard() },
    setId: (id) => { page.setId(id) },
    idBlocker: () => page.idBlocker(),
    setName: (name) => { page.setName(name) },
    setDescription: (description) => { page.setDescription(description) },
    setAutoModels: (autoModels) => { page.setAutoModels(autoModels) },
    setAutoScope: (scope, checked) => { page.setAutoScope(scope, checked) },
    addRule: kind => page.addRule(kind),
    removeRule: (key) => { page.removeRule(key) },
    moveRule: (key, to) => { page.moveRule(key, to) },
    patchRule: (key, rule) => { page.patchRule(key, rule) },
    setRuleEnabled: (key, enabled) => { page.setRuleEnabled(key, enabled) },
    save: () => page.save(),
    closeEditor: () => { page.close() },
    setDefault: id => page.setDefault(id),
    confirmDelete: (id) => { page.confirmDelete(id) },
    remove: () => page.remove(),
    refreshPreview: () => { page.refreshPreview() },
    dismissNotice: () => { page.dismissNotice() },
  })

  ctx.slots.inject('library.page', () => ctx.slots.register({
    name: 'library.page',
    id: 'prompt-presets',
    // After Skills (0) and MCP servers (10).
    order: 20,
    label: () => ctx.locale.bind('settings.promptPreset')('nav'),
    locale: 'settings.promptPreset',
    inject: pageInjected,
  }, PresetsPage))

  ctx.inject(['slots', 'conversation', 'sessions'], (scope: ClientContext) => {
    // The preview follows whichever task the main view shows, so the page
    // answers about the composition the person is looking at.
    scope.effect(() => scope.sessions.list.subscribe(() => {
      retarget(scope)
    }), 'ui-prompt-preset: preview target')
    retarget(scope)

    // One inert controller behind every unbound render, so a header that has
    // no task yet still has a store to read and allocates nothing per frame.
    const unboundSeat = new PromptPresetSeatController(scope, () => undefined, roster)

    const seatInjected = (variant: PromptPresetSeatInjected['variant']) =>
      (sessionId: SessionId | undefined): PromptPresetSeatInjected => {
        const binding = sessionId === undefined ? undefined : scope.sessions.binding(sessionId)
        const seat = binding === undefined ? unboundSeat : seatFor(scope, binding)
        return {
          hooks: { promptPresetSeat: seat.store },
          load: () => seat.load(),
          select: (id: string) => seat.select(id),
          toggle: (id, state) => seat.toggle(id, state),
          reset: () => seat.reset(),
          clearError: () => { seat.clearError() },
          variant,
        }
      }

    // The same control on both surfaces: the Hero, where a task that has not
    // started yet picks what it will run under, and the header, where a
    // running task switches. One is not a staged copy of the other — a blank
    // task is a real task with a real log, so the Hero writes the selection
    // straight through and the first step renders under it.
    const disposers = [
      scope.slots.inject('conversation.hero.controls', () => scope.slots.register({
        name: 'conversation.hero.controls',
        id: 'prompt-preset',
        // After the agent-preset chip: a preset composes the task, a prompt
        // preset shapes the prompt that composition produces.
        order: 10,
        locale: 'settings.promptPreset',
        inject: seatInjected('hero'),
      }, PromptPresetSeat)),
      scope.slots.inject('conversation.session.header.actions', () => scope.slots.register({
        name: 'conversation.session.header.actions',
        id: 'prompt-preset',
        // Right after the static agent-preset label at -10, inside the header's
        // leading band for what a task is running under.
        order: -9,
        locale: 'settings.promptPreset',
        inject: seatInjected('header'),
      }, PromptPresetSeat)),
    ]
    return () => { for (const dispose of disposers) dispose() }
  })
}
