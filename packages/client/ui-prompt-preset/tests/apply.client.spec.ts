/**
 * Registration: one apply mounts the Library page and the task switcher,
 * each deferring until the slot it fills has been declared. A preset edited
 * anywhere, and a reconnect, both move every surface that is already showing.
 */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { ModelDirectoryResolver } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PromptPresetInput, PromptPresetRoster } from '@deepseek-ai/dsh-prompt-presets/types'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-prompt-preset/client'
import { PresetsPage } from '../src/client/PresetsPage.tsx'
import type { PromptPresetPageInjected } from '../src/client/PresetsPage.tsx'
import { PromptPresetSeat } from '../src/client/PromptPresetSeat.tsx'
import type { PromptPresetSeatInjected } from '../src/client/PromptPresetSeat.tsx'
import { apply as hostApply } from '../src/index.ts'

// This lane has no jsdom `window`, so browser-language detection never runs and
// a fresh LocaleRuntime opens on FALLBACK_LOCALE (en); the bench stages zh.

const SHOUT = {
  promptPreset: 'shout',
  name: 'Shout',
  rules: [],
  source: 'user' as const,
  isDefault: false,
  enabled: true,
  order: 0,
  exclusive: false,
}

/** The Host's answer for the chat model catalog: the listed provider ids, each with one model. */
function catalogOf(providers: readonly string[]) {
  return { ok: true as const, value: {
    default: { provider: 'magpie', model: 'chat' }, routableProviders: [], failures: [],
    groups: providers.map(id => ({ id, name: id, models: [{ id: 'chat', name: 'Chat' }] })),
  } }
}

/** The context, the slot registry, and every Remote call this apply makes. */
async function bench() {
  const ctx = new Context()
  await ctx.use(SlotRegistry)
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const calls: string[] = []
  // The host's roster, moved by the writes below so a surface that re-reads
  // after a write sees what it just wrote.
  let rows = [SHOUT]
  const roster = (): PromptPresetRoster => ({
    presets: rows,
    default: '',
    revision: 2,
    writable: true,
    limits: { maxPresets: 8, maxRules: 8, maxPatternLength: 64, maxTextBytes: 1024 },
    protectedSections: [],
  })
  const promptPresets = {
    list: () => { calls.push('list'); return Promise.resolve({ ok: true as const, value: roster() }) },
    create: (id: string, document: PromptPresetInput) => {
      calls.push(`create:${id}`)
      const row = { ...SHOUT, promptPreset: id, name: document.name }
      rows = [...rows, row]
      return Promise.resolve({ ok: true as const, value: row })
    },
    update: (id: string, document: PromptPresetInput) => {
      calls.push(`update:${id}`)
      rows = rows.map(row => row.promptPreset === id ? { ...row, name: document.name } : row)
      return Promise.resolve({ ok: true as const, value: rows[0] })
    },
    deletePreset: (id: string) => {
      calls.push(`delete:${id}`)
      rows = rows.filter(row => row.promptPreset !== id)
      return Promise.resolve({ ok: true as const, value: undefined })
    },
    setDefault: (id: string) => { calls.push(`default:${id}`); return Promise.resolve({ ok: true as const, value: undefined }) },
    select: (_session: unknown, id: string | null) => {
      calls.push(`select:${String(id)}`)
      return Promise.resolve({ ok: true as const, value: id })
    },
    previewStack: (_session: unknown, stack: readonly { promptPreset: string }[] | null) => {
      calls.push(`preview:${stack?.map(item => item.promptPreset).join('+') ?? 'null'}`)
      return Promise.resolve({
        ok: true as const,
        value: {
          sections: [], prompt: '', baselineSections: [], baselinePrompt: '', warnings: [],
        },
      })
    },
    toggle: (_session: unknown, id: string, state: string) => {
      calls.push(`toggle:${id}:${state}`)
      return Promise.resolve({ ok: true as const, value: { active: [], manual: null } })
    },
    resetToggles: () => {
      calls.push('resetToggles')
      return Promise.resolve({ ok: true as const, value: { active: [], manual: null } })
    },
    reorder: (ids: readonly string[]) => {
      calls.push(`reorder:${ids.join(',')}`)
      return Promise.resolve({ ok: true as const, value: undefined })
    },
  }
  const status = {
    source: 'bundled' as const, url: 'https://models.dev/api.json', retrievedAt: '2026-12-01T00:00:00.000Z',
    checkedAt: '2026-12-01T00:00:00.000Z', modelCount: 0, networkEnabled: true, refreshing: false,
  }
  const modelCatalog = {
    status: () => { calls.push('catalogStatus'); return Promise.resolve({ ok: true as const, value: status }) },
    hierarchy: () => {
      calls.push('catalogHierarchy')
      return Promise.resolve({ ok: true as const, value: { vendors: [], retrievedAt: status.retrievedAt } })
    },
    refresh: () => {
      calls.push('catalogRefresh')
      return Promise.resolve({ ok: true as const, value: { outcome: 'not-modified' as const, status } })
    },
  }
  const models = vi.fn(() => Promise.resolve(catalogOf(['magpie'])))
  const remote = new TestRemote(ctx, { models: { catalog: models }, session: {}, subagents: {} })
  ctx.provide('remote:promptPresets', promptPresets as never)
  ctx.provide('remote:modelCatalog', modelCatalog as never)
  Object.assign(remote, { promptPresets, modelCatalog })
  return { ctx, slots: ctx.get('slots') as SlotRegistry, calls, models, remote }
}

/** The root declarations the Library page waits for. */
function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: {
      'library.page': { kind: 'list', scope: 'root' },
      conversation: { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
}

/** The conversation's own declarations, which both switchers wait for. */
function declareConversation(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'conversation',
    children: {
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.hero.controls': { kind: 'list', scope: 'session-maybe' },
    },
  } as never, () => null)
}

/** One task's binding, with its own fiber so a spec can unbind it. */
async function bindingOf(parent: Context, id: string) {
  let inner: Context | undefined
  const fiber = parent.use({ apply: (scope: Context) => { inner = scope } })
  await fiber
  return { binding: { sessionId: SessionId(id), ctx: inner! }, fiber }
}

/** A sessions double whose list can be moved and whose changes are pushed. */
type SessionRow = {
  id: string
  mainView?: boolean
  displayTitle?: string
  projectionValues?: { promptTemplates?: { active: string[]; manual: null } }
}

function sessionsDouble(ctx: Context, state: { byId: Record<string, SessionRow> }) {
  const listeners = new Set<() => void>()
  const bindings = new Map<string, { sessionId: SessionId; ctx: Context }>()
  return {
    /** Replace the object one id binds to, the way a reconnect does. */
    rebind: (id: string, binding: { sessionId: SessionId; ctx: Context }) => { bindings.set(id, binding) },
    list: {
      getSnapshot: () => ({
        byId: Object.fromEntries(Object.entries(state.byId).map(([id, row]) => [
          id,
          { ...row, retainedBy: row.mainView === true ? { mainView: 1 } : {} },
        ])),
      }),
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    binding: (id: string) => {
      if (state.byId[id] === undefined) return undefined
      let binding = bindings.get(id)
      if (binding === undefined) {
        binding = { sessionId: SessionId(id), ctx }
        bindings.set(id, binding)
      }
      return binding
    },
    /** Push a list change the way the runtime's store does. */
    notify: () => { for (const fn of listeners) fn() },
  }
}

/** Provide a sessions double and the chat model catalog, then mount the plugin over them. */
async function mountOver(ctx: Context, sessions: ReturnType<typeof sessionsDouble>) {
  ctx.provide('conversation', {} as never)
  ctx.provide('sessions', sessions as never)
  await ctx.use(ModelDirectoryResolver)
  const fiber = ctx.use({ inject: [...inject, 'conversation'], apply })
  await fiber
  // A Fiber is thenable, so returning it bare from an async function would await it.
  return { fiber }
}

/** Mount the plugin with both slot declarations and a sessions double in place. */
async function mounted(options: { byId?: Record<string, SessionRow> } = {}) {
  const stage = await bench()
  const root = declareRoot(stage.slots)
  const conversation = declareConversation(stage.slots)
  const sessions = sessionsDouble(stage.ctx, { byId: options.byId ?? {} })
  const { fiber } = await mountOver(stage.ctx, sessions)
  return { ...stage, fiber, sessions, root, conversation }
}

/** The page's injected face, as the renderer reads it. */
function pageFace(slots: SlotRegistry): PromptPresetPageInjected {
  return slots.entries('library.page')[0]!.inject!() as Record<string, unknown> & PromptPresetPageInjected
}

/** The switcher's injected face for one session, as the renderer reads it. */
function seatFace(
  slots: SlotRegistry,
  sessionId: string | undefined,
  slot: 'conversation.session.header.actions' | 'conversation.hero.controls' = 'conversation.session.header.actions',
): PromptPresetSeatInjected {
  const entry = slots.entries(slot)[0]!
  return entry.inject!(sessionId as never) as Record<string, unknown> & PromptPresetSeatInjected
}

describe('the plugin halves', () => {
  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual(['slots', 'sessions', 'locale', 'remote', 'remote:promptPresets', 'remote:modelCatalog', 'modelDirectories'])
  })
})

describe('registration', () => {
  it('mounts the Library page after Skills and MCP servers', async () => {
    const { slots } = await mounted()
    const page = slots.entries('library.page')[0]!
    expect(page.component).toBe(PresetsPage)
    expect(page.options).toMatchObject({ id: 'prompt-presets', order: 20 })
    expect(resolveSlotLabel(page.options.label)).toBe('提示词预设')
  })

  it('mounts the switcher right after the static mode label', async () => {
    const { slots } = await mounted()
    const seat = slots.entries('conversation.session.header.actions')[0]!
    expect(seat.component).toBe(PromptPresetSeat)
    expect(seat.options).toMatchObject({ id: 'prompt-preset', order: -9 })
  })

  it('mounts the same switcher on the Hero, after the mode chip', async () => {
    const { slots } = await mounted({ byId: { task: { id: 'task' } } })
    const hero = slots.entries('conversation.hero.controls')[0]!
    expect(hero.component).toBe(PromptPresetSeat)
    expect(hero.options).toMatchObject({ id: 'prompt-preset', order: 10 })

    // One controller behind both surfaces, so a task picked on the Hero is
    // what the header shows once the task starts.
    expect(seatFace(slots, 'task', 'conversation.hero.controls').hooks.promptPresetSeat)
      .toBe(seatFace(slots, 'task').hooks.promptPresetSeat)
  })

  it('registers into a declaration that arrives after apply', async () => {
    const { ctx, slots } = await bench()
    await mountOver(ctx, sessionsDouble(ctx, { byId: {} }))

    declareRoot(slots)
    declareConversation(slots)

    await vi.waitFor(() => {
      expect(slots.entries('library.page')).toHaveLength(1)
      expect(slots.entries('conversation.session.header.actions')).toHaveLength(1)
      expect(slots.entries('conversation.hero.controls')).toHaveLength(1)
    })
  })

  it('drops every surface on disposal', async () => {
    const { slots, fiber } = await mounted()
    await fiber.dispose()
    expect(slots.entries('library.page')).toHaveLength(0)
    expect(slots.entries('conversation.session.header.actions')).toHaveLength(0)
    expect(slots.entries('conversation.hero.controls')).toHaveLength(0)
  })
})

describe('the page face', () => {
  it('routes every editor action to one controller', async () => {
    const { slots, calls } = await mounted()
    const page = pageFace(slots)

    await page.load()
    page.beginCreate()
    page.setId('terse')
    page.setName('Terse')
    expect(page.idBlocker()).toBeUndefined()
    await page.save()
    page.setName('Terser')
    page.setDescription('short')
    page.addRule('append')
    const key = page.hooks.promptPresetPage.getSnapshot().draft?.rules[0]?.key ?? ''
    page.patchRule(key, { kind: 'append', text: 'BE BRIEF.' })
    page.setRuleEnabled(key, false)
    page.moveRule(key, 1)
    page.removeRule(key)
    await page.save()
    page.select('terse')
    page.closeEditor()
    expect(page.hooks.promptPresetPage.getSnapshot().draft).toBeNull()
    await page.setDefault('shout')
    page.confirmDelete('shout')
    await page.remove()

    expect(calls).toContain('create:terse')
    expect(calls).toContain('update:terse')
    expect(calls).toContain('default:shout')
    expect(calls).toContain('delete:shout')
  })

  it('routes the switch guard and a discarded new preset', async () => {
    const { slots } = await mounted()
    const page = pageFace(slots)
    await page.load()

    page.beginCreate()
    page.discard()
    expect(page.hooks.promptPresetPage.getSnapshot().draft).toBeNull()

    page.select('shout')
    page.setName('Louder')
    page.select('shout')
    page.cancelSwitch()
    page.confirmSwitch()
    expect(page.hooks.promptPresetPage.getSnapshot().selectedId).toBe('shout')
  })

  it('reports whether a task is open for the preview to run against', async () => {
    const blank = await mounted()
    expect(pageFace(blank.slots).hooks.promptPresetPage.getSnapshot().previewTask).toBeNull()

    const open = await mounted({ byId: { task: { id: 'task', mainView: true, displayTitle: 'Speed up the page' } } })
    const page = pageFace(open.slots)
    expect(page.hooks.promptPresetPage.getSnapshot().previewTask).toBe('Speed up the page')
    await page.load()
    page.select('shout')
    page.refreshPreview()
    await vi.waitFor(() => { expect(open.calls).toContain('preview:shout') })
  })

  it('follows whichever task the main view shows', async () => {
    const state: Record<string, SessionRow> = {}
    const { slots, sessions, calls } = await mounted({ byId: state })
    const page = pageFace(slots)
    await page.load()
    page.select('shout')
    page.refreshPreview()
    await Promise.resolve()
    // No retained task yet, so the preview has nothing to assemble against.
    expect(calls.some(call => call.startsWith('preview'))).toBe(false)

    state['task'] = { id: 'task', mainView: true }
    sessions.notify()
    page.refreshPreview()
    await vi.waitFor(() => { expect(calls).toContain('preview:shout') })
  })

  it('previews the draft over the templates the shown task runs, and again when that stack moves', async () => {
    const state: Record<string, SessionRow> = {
      task: { id: 'task', mainView: true, projectionValues: { promptTemplates: { active: [], manual: null } } },
    }
    const { slots, sessions, calls } = await mounted({ byId: state })
    const page = pageFace(slots)
    page.beginCreate()
    page.setId('terse')
    page.setName('Terse')
    await page.save()
    page.refreshPreview()
    await vi.waitFor(() => { expect(calls).toContain('preview:terse') })

    state['task'] = { id: 'task', mainView: true, projectionValues: { promptTemplates: { active: ['shout'], manual: null } } }
    sessions.notify()
    await vi.waitFor(() => { expect(calls).toContain('preview:shout+terse') })

    page.setPreviewScope('alone')
    await vi.waitFor(() => { expect(calls.at(-1)).toBe('preview:terse') })
  })

  it('writes the global order, a preset switch, and stack fields through the page', async () => {
    const { slots, calls } = await mounted()
    const page = pageFace(slots)
    page.beginCreate()
    page.setId('terse')
    page.setName('Terse')
    await page.save()
    await page.move('terse', 0)
    expect(calls).toContain('reorder:terse,shout')

    await page.setEnabled('shout', false)
    expect(calls).toContain('update:shout')

    page.setExclusive(true)
    // 没有加载管理会话默认值的插件时，没有可以修改的层。
    page.changeTargets(settings => settings)
    page.dropDefault()
    page.reloadTargets()
    page.duplicate('missing', 'Copy')
    page.setMatch([{ family: 'claude' }])
    expect(page.hooks.promptPresetPage.getSnapshot().draft).toMatchObject({ exclusive: true, match: [{ family: 'claude' }] })
  })
})

describe('the switcher face', () => {
  it('hands one controller per bound task, and an inert one without a task', async () => {
    const { slots, calls } = await mounted({ byId: { task: { id: 'task' } } })

    const seat = seatFace(slots, 'task')
    // The header seat takes the header's quieter size; the Hero's is the full chip.
    expect(seat.variant).toBe('header')
    expect(seatFace(slots, 'task', 'conversation.hero.controls').variant).toBe('hero')
    await seat.load()
    await seat.select('shout')
    await seat.toggle('shout', 'off')
    await seat.reset()
    seat.clearError()
    expect(calls).toContain('select:shout')
    expect(calls).toContain('toggle:shout:off')
    expect(calls).toContain('resetToggles')
    // The same binding gets the same controller, so its roster is read once.
    expect(seatFace(slots, 'task').hooks.promptPresetSeat).toBe(seat.hooks.promptPresetSeat)

    // One shared inert controller answers every render that has no task, and
    // writes nothing because there is nothing to write to.
    const unbound = seatFace(slots, undefined)
    const missing = seatFace(slots, 'gone')
    expect(missing.hooks.promptPresetSeat).toBe(unbound.hooks.promptPresetSeat)
    calls.length = 0
    await unbound.load()
    await unbound.select('shout')
    unbound.clearError()
    // Every seat shares the roster the bound seat already read.
    expect(calls).toEqual([])
    expect(unbound.hooks.promptPresetSeat.getSnapshot().status).toBe('ready')
  })

  it('stops writing for a stale binding and forgets it when the task goes', async () => {
    const stage = await bench()
    declareRoot(stage.slots)
    declareConversation(stage.slots)
    const sessions = sessionsDouble(stage.ctx, { byId: { task: { id: 'task' } } })
    await mountOver(stage.ctx, sessions)

    const first = await bindingOf(stage.ctx, 'task')
    sessions.rebind('task', first.binding)
    const seat = seatFace(stage.slots, 'task')
    await seat.select('shout')
    expect(stage.calls).toContain('select:shout')

    // A reconnect hands the same task a new binding; the controller the old
    // one owns must not keep writing on its behalf.
    const second = await bindingOf(stage.ctx, 'task')
    sessions.rebind('task', second.binding)
    stage.calls.length = 0
    await seat.select('terse')
    expect(stage.calls).toEqual([])

    // And the fiber that owned it releases it, so nothing refreshes it later.
    await first.fiber.dispose()
    stage.calls.length = 0
    stage.remote.emit('prompt-preset/changed', [])
    await Promise.resolve()
    await Promise.resolve()
    expect(stage.calls).toEqual([])
    await second.fiber.dispose()
  })
})

describe('roster refresh', () => {
  it('re-reads a showing page on its own namespace and ignores others', async () => {
    const { slots, calls, remote } = await mounted()
    const page = pageFace(slots)
    await page.load()
    const before = calls.length

    remote.emit('settings/document-updated', ['prompt-presets', 1])
    await vi.waitFor(() => { expect(calls.length).toBe(before + 1) })
    const settled = calls.length

    remote.emit('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    expect(calls.length).toBe(settled)
  })

  it('leaves a page nobody opened alone', async () => {
    const { calls, remote } = await mounted()
    calls.length = 0

    remote.emit('prompt-preset/changed', [])
    await Promise.resolve()
    await Promise.resolve()

    // Nothing is showing: no page read, and no seat bound to read for.
    expect(calls).toEqual([])
  })

  it('re-reads every showing surface on a preset edit and on a reconnect', async () => {
    const { ctx, slots, calls, remote } = await mounted({ byId: { task: { id: 'task' } } })
    const page = pageFace(slots)
    await page.load()
    await seatFace(slots, 'task').load()
    const before = calls.length

    remote.emit('prompt-preset/changed', [])
    await vi.waitFor(() => { expect(calls.length).toBe(before + 2) })
    const edited = calls.length

    ctx.emit('connection/reset')
    await vi.waitFor(() => { expect(calls.length).toBe(edited + 2) })
  })

  it.each([
    ['a stored provider key', 'credentials/reference-updated'],
    ['a stored sign-in', 'credentials/record-updated'],
    ['a synchronized model list', 'llm/models-updated'],
    ['a changed adapter', 'llm/adapters-updated'],
    ['a changed settings document', 'settings/document-updated'],
  ] as const)('lists the models %s adds without reopening the page', async (_change, event) => {
    const { slots, models, remote } = await mounted()
    const page = pageFace(slots)
    const providers = () => page.hooks.promptPresetModelCatalog.getSnapshot().value?.groups.map(({ id }) => id)
    await vi.waitFor(() => { expect(providers()).toEqual(['magpie']) })

    models.mockResolvedValue(catalogOf(['magpie', 'anthropic']))
    remote.emit(event, [] as never)

    await vi.waitFor(() => { expect(providers()).toEqual(['magpie', 'anthropic']) })
  })

  it('reads the model catalog again on request and names the account provider as the chat menu does', async () => {
    const { slots, models } = await mounted()
    const page = pageFace(slots)
    const groups = () => page.pickerGroups(page.hooks.promptPresetModelCatalog.getSnapshot().value?.groups ?? [])
    await vi.waitFor(() => { expect(groups()).toHaveLength(1) })

    models.mockResolvedValue(catalogOf(['magpie', 'deepseek-account']))
    page.refreshModelCatalog()

    await vi.waitFor(() => { expect(groups().map(({ id }) => id)).toEqual(['deepseek-account', 'magpie']) })
    expect(groups()[0]!.name).not.toBe('deepseek-account')
  })

  it('reads models.dev on demand, refreshes it, re-reads it on a Host update, and forgets it on reconnect', async () => {
    const { ctx, slots, calls, remote } = await mounted()
    const page = pageFace(slots)
    remote.emit('model-catalog/updated', [])
    expect(calls).toEqual([])

    page.ensureModelsDev()
    await vi.waitFor(() => { expect(page.hooks.promptPresetModelsDev.getSnapshot().status).toBe('ready') })
    expect(calls).toEqual(['catalogStatus', 'catalogHierarchy'])

    page.refreshModelsDev()
    await vi.waitFor(() => { expect(page.hooks.promptPresetModelsDev.getSnapshot().refreshed).toBe('not-modified') })
    expect(calls).toContain('catalogRefresh')

    calls.length = 0
    remote.emit('model-catalog/updated', [])
    await vi.waitFor(() => { expect(calls).toEqual(['catalogStatus', 'catalogHierarchy']) })

    ctx.emit('connection/reset')
    expect(page.hooks.promptPresetModelsDev.getSnapshot().status).toBe('idle')
  })

  it('re-reads a bound switcher after the page writes the roster', async () => {
    const { slots, calls } = await mounted({ byId: { task: { id: 'task' } } })
    const page = pageFace(slots)
    await page.load()
    await seatFace(slots, 'task').load()
    calls.length = 0

    await page.setDefault('shout')

    // The switcher shows what the page just stored, without waiting for the
    // Host to push anything back.
    expect(calls).toEqual(['default:shout', 'list', 'list'])
  })
})
