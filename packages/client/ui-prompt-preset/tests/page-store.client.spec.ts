import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PromptPresetInput, PromptPresetRoster, PromptPresetStackItem } from '@deepseek-ai/dsh-prompt-presets/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DefaultTargetsEditor, DefaultTargetsState } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import { PromptPresetPageController, previewedPreset, previewStack } from '../src/client/page-store.ts'
import type { PresetDraft } from '../src/client/preset-model.ts'

const SESSION = SessionId('task')

/** One roster the double answers `list` with. */
function roster(presets: PromptPresetRoster['presets']): PromptPresetRoster {
  return {
    presets,
    default: '',
    revision: 3,
    writable: true,
    limits: { maxPresets: 8, maxRules: 8, maxPatternLength: 64, maxTextBytes: 1024 },
    protectedSections: ['guard'],
  }
}

const SHOUT = {
  promptPreset: 'shout',
  name: 'Shout',
  rules: [{ kind: 'append' as const, text: 'BE LOUD.' }],
  source: 'user' as const,
  isDefault: false,
  enabled: true,
  order: 0,
  exclusive: false,
}

/** The Remote double, with every call recorded. */
function bench(options: { failList?: 'unavailable' | 'error'; refuseReorder?: boolean; refuseDefault?: boolean; conflict?: boolean } = {}) {
  const ctx = new Context()
  const calls: string[] = []
  const documents: PromptPresetInput[] = []
  const fences: (number | undefined)[] = []
  let rows: PromptPresetRoster['presets'] = [SHOUT]
  let revision = 3
  const change = (next: PromptPresetRoster['presets'], at: number): void => {
    rows = next
    revision = at
  }
  const promptPresets = {
    list: () => {
      calls.push('list')
      if (options.failList === 'unavailable') {
        return Promise.resolve({
          ok: false as const,
          error: new RemoteError('gateway/invocation-unavailable', 'no store', { endpoint: 'promptPresets.list' }),
        })
      }
      if (options.failList === 'error') {
        return Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'boom', {}) })
      }
      return Promise.resolve({ ok: true as const, value: { ...roster(rows), revision } })
    },
    create: (id: string, document: PromptPresetInput) => {
      calls.push(`create:${id}`)
      rows = [...rows, { ...SHOUT, promptPreset: id, name: document.name, rules: [] }]
      return Promise.resolve({ ok: true as const, value: { ...SHOUT, promptPreset: id, name: document.name } })
    },
    update: (id: string, document: PromptPresetInput, expectedRevision?: number) => {
      calls.push(`update:${id}:${String(document.rules.length)}`)
      documents.push(document)
      fences.push(expectedRevision)
      if (options.conflict === true) {
        return Promise.resolve({ ok: false as const, error: new RemoteError('prompt-preset/conflict', 'moved', { promptPreset: id, revision }) })
      }
      rows = rows.map(row => row.promptPreset === id
        ? { ...row, name: document.name, rules: [...document.rules], enabled: document.enabled ?? true }
        : row)
      return Promise.resolve({ ok: true as const, value: rows[0] })
    },
    deletePreset: (id: string) => {
      calls.push(`delete:${id}`)
      rows = rows.filter(row => row.promptPreset !== id)
      return Promise.resolve({ ok: true as const, value: undefined })
    },
    setDefault: (id: string) => {
      calls.push(`default:${id}`)
      if (options.refuseDefault === true) {
        return Promise.resolve({ ok: false as const, error: new RemoteError('prompt-preset/read-only', 'no writes', { promptPreset: id }) })
      }
      return Promise.resolve({ ok: true as const, value: undefined })
    },
    select: () => Promise.resolve({ ok: true as const, value: null }),
    reorder: (ids: readonly string[]) => {
      calls.push(`reorder:${ids.join(',')}`)
      if (options.refuseReorder === true) {
        return Promise.resolve({ ok: false as const, error: new RemoteError('prompt-preset/conflict', 'moved', { promptPreset: ids[0] ?? '', revision: 4 }) })
      }
      rows = ids.map((id, order) => ({ ...rows.find(row => row.promptPreset === id)!, order }))
      return Promise.resolve({ ok: true as const, value: undefined })
    },
    previewStack: (_session: unknown, stack: readonly PromptPresetStackItem[] | null) => {
      const document = stack?.at(-1)?.document
      calls.push(`preview:${String(document?.rules.length ?? 'null')}`)
      return Promise.resolve({
        ok: true as const,
        value: {
          sections: [{ name: 'harness:identity', text: 'identity' }],
          prompt: 'identity',
          baselineSections: [{ name: 'harness:identity', text: 'identity' }],
          baselinePrompt: 'identity',
          ruleSectionNames: document?.rules.map(() => ['harness:identity']),
          warnings: [],
        },
      })
    },
  }
  const remote = new TestRemote(ctx, {})
  ctx.provide('remote:promptPresets', promptPresets as never)
  Object.assign(remote, { promptPresets })
  return { ctx, calls, documents, fences, change, options, controller: new PromptPresetPageController(ctx) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('reading the roster', () => {
  it('publishes the stored presets', async () => {
    const { controller } = bench()
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'ready', writable: true })
    expect(controller.store.getSnapshot().rows).toHaveLength(1)
  })

  it('renders nothing when the deployment composes no store, and reports any other failure', async () => {
    const missing = bench({ failList: 'unavailable' })
    await missing.controller.load()
    expect(missing.controller.store.getSnapshot()).toMatchObject({ status: 'unavailable', error: null })

    const broken = bench({ failList: 'error' })
    await broken.controller.load()
    expect(broken.controller.store.getSnapshot()).toMatchObject({ status: 'error', error: 'boom' })
  })

  it('coalesces concurrent reads and re-runs once for the ones that arrived meanwhile', async () => {
    const { controller, calls } = bench()
    await Promise.all([controller.load(), controller.load(), controller.load()])
    expect(calls.filter(call => call === 'list')).toHaveLength(2)
  })
})

describe('editing one preset', () => {
  it('stages every edit and writes nothing until save', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    controller.setName('Louder')
    controller.patchRule(
      controller.store.getSnapshot().draft?.rules[0]?.key ?? '',
      { kind: 'append', text: 'LOUDER.' },
    )
    expect(controller.store.getSnapshot().draft).toMatchObject({ name: 'Louder', dirty: true })
    expect(calls.filter(call => call.startsWith('update'))).toEqual([])

    await controller.save()
    expect(calls).toContain('update:shout:1')
    // The page stays on the stored preset and names the write.
    expect(controller.store.getSnapshot()).toMatchObject({
      selectedId: 'shout', draft: { name: 'Louder', dirty: false }, notice: { kind: 'saved', name: 'Louder' },
    })
    expect(controller.store.getSnapshot().rows[0]).toMatchObject({ name: 'Louder' })
    controller.dismissNotice()
    expect(controller.store.getSnapshot().notice).toBeNull()
  })

  it('sends the stored stack fields back with the edited document', async () => {
    const { controller, documents } = bench()
    await controller.load()
    controller.select('shout')
    controller.setName('Louder')
    await controller.save()
    expect(documents.at(-1)).toMatchObject({ name: 'Louder', enabled: true, order: 0, exclusive: false })
  })

  it('refuses to save while a rule is unusable', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    controller.addRule('remove')
    await controller.save()
    expect(calls.filter(call => call.startsWith('update'))).toEqual([])
  })

  it('blocks protected targets and conflicting IDs even on a direct save', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION)
    controller.select('shout')
    await vi.runOnlyPendingTimersAsync()
    const initial = controller.store.getSnapshot()
    expect(initial.protectedSections).toEqual(['guard'])
    expect(initial.preview.ruleSectionNames).toEqual([['harness:identity']])
    const key = initial.draft!.rules[0]!.key
    for (const rule of [
      { kind: 'rewrite', section: 'guard', text: 'x' },
      { kind: 'remove', sections: ['guard'] },
      { kind: 'prepend', sectionId: 'harness:identity', text: 'x' },
    ] as const) {
      controller.patchRule(key, rule)
      expect(controller.store.getSnapshot().preview.ruleSectionNames).toEqual([['harness:identity']])
      await controller.save()
      expect(calls.filter(call => call.startsWith('update'))).toEqual([])
    }
    controller.addRule('append')
    const other = controller.store.getSnapshot().draft!.rules[1]!.key
    controller.patchRule(other, { kind: 'append', text: 'other' })
    controller.patchRule(key, { kind: 'prepend', sectionId: 'prompt-preset:append-1', text: 'x' })
    await controller.save()
    expect(calls.filter(call => call.startsWith('update'))).toEqual([])
    controller.setRuleEnabled(other, false)
    await controller.save()
    expect(calls).toContain('update:shout:2')
  })

  it('asks before abandoning a dirty draft, and honours either answer', async () => {
    const { controller } = bench()
    await controller.load()
    controller.beginCreate()
    controller.setId('other')
    controller.setName('Other')
    await controller.save()
    controller.select('shout')
    controller.setName('Louder')

    controller.select('other')
    expect(controller.store.getSnapshot()).toMatchObject({ pendingSwitch: { to: 'other' }, selectedId: 'shout' })
    controller.cancelSwitch()
    expect(controller.store.getSnapshot().selectedId).toBe('shout')

    controller.select('other')
    controller.confirmSwitch()
    expect(controller.store.getSnapshot()).toMatchObject({ selectedId: 'other', pendingSwitch: null })
  })

  it('moves a rule without remounting it, and stops at the ends', async () => {
    const { controller } = bench()
    await controller.load()
    controller.select('shout')
    controller.addRule('prepend')
    const [first, second] = controller.store.getSnapshot().draft?.rules ?? []
    controller.moveRule(second!.key, 0)
    expect(controller.store.getSnapshot().draft?.rules.map(rule => rule.key))
      .toEqual([second!.key, first!.key])
    for (const to of [-1, 0, 2]) controller.moveRule(second!.key, to)
    expect(controller.store.getSnapshot().draft?.rules.map(rule => rule.key))
      .toEqual([second!.key, first!.key])
  })

  it('turns one rule off and removes another', async () => {
    const { controller } = bench()
    await controller.load()
    controller.select('shout')
    const key = controller.store.getSnapshot().draft?.rules[0]?.key ?? ''
    controller.setRuleEnabled(key, false)
    expect(controller.store.getSnapshot().draft?.rules[0]?.rule.enabled).toBe(false)
    controller.removeRule(key)
    expect(controller.store.getSnapshot().draft?.rules).toEqual([])
  })
})

describe('closing the editor', () => {
  it('closes a clean draft at once', async () => {
    const { controller } = bench()
    await controller.load()
    controller.select('shout')
    controller.close()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null, pendingSwitch: null })
  })

  it('asks before dropping unsaved edits, and honours either answer', async () => {
    const { controller } = bench()
    await controller.load()
    controller.select('shout')
    controller.setName('Louder')

    controller.close()
    expect(controller.store.getSnapshot()).toMatchObject({ pendingSwitch: { to: null }, selectedId: 'shout' })
    controller.cancelSwitch()
    expect(controller.store.getSnapshot().draft).toMatchObject({ name: 'Louder', dirty: true })

    controller.close()
    controller.confirmSwitch()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null, pendingSwitch: null })
  })

  it('drops a preview still pending for the closed draft', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION)
    controller.select('shout')
    // The opening redraw is in flight; a rule edit queues a debounced one.
    controller.addRule('append')
    controller.close()
    controller.confirmSwitch()
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls.filter(call => call.startsWith('preview'))).toHaveLength(1)
    expect(controller.store.getSnapshot().preview).toMatchObject({ status: 'idle', prompt: '' })
  })
})

describe('the preview', () => {
  it('collapses a burst of edits into one call, and only the newest answer lands', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION)
    controller.select('shout')
    await vi.runOnlyPendingTimersAsync()
    const before = calls.filter(call => call.startsWith('preview')).length

    controller.setName('a')
    controller.addRule('append')
    controller.addRule('append')
    await vi.advanceTimersByTimeAsync(400)
    expect(calls.filter(call => call.startsWith('preview')).length).toBe(before + 1)
    expect(controller.store.getSnapshot().preview).toMatchObject({ status: 'ready', prompt: 'identity' })
  })

  it('drops stale per-rule choices after the first edited rule while the next preview is pending', async () => {
    const { controller } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION)
    controller.select('shout')
    controller.addRule('insert')
    await vi.advanceTimersByTimeAsync(400)
    expect(controller.store.getSnapshot().preview.ruleSectionNames).toHaveLength(2)
    const first = controller.store.getSnapshot().draft!.rules[0]!
    controller.patchRule(first.key, { kind: 'prepend', text: 'new', sectionId: 'custom' })
    expect(controller.store.getSnapshot().preview.ruleSectionNames).toEqual([['harness:identity']])
    controller.removeRule(controller.store.getSnapshot().draft!.rules[1]!.key)
    controller.removeRule(first.key)
    expect(controller.store.getSnapshot().preview.ruleSectionNames).toEqual([])
  })

  it('names the task it draws, and starts over for another one', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION, ['shout'], 'Speed up the page')
    controller.select('shout')
    await vi.runOnlyPendingTimersAsync()
    expect(controller.store.getSnapshot()).toMatchObject({ previewTask: 'Speed up the page', preview: { status: 'ready', prompt: 'identity' } })
    const drawn = calls.length
    // A new title alone redraws nothing.
    controller.setPreviewSession(SESSION, ['shout'], 'Speed up the home page')
    expect(controller.store.getSnapshot().previewTask).toBe('Speed up the home page')
    expect(calls).toHaveLength(drawn)
    controller.setPreviewSession(undefined)
    expect(controller.store.getSnapshot()).toMatchObject({ previewTask: null, preview: { prompt: '' } })
  })

  it('draws nothing while no task is open', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    await vi.runOnlyPendingTimersAsync()
    expect(calls.filter(call => call.startsWith('preview'))).toEqual([])
    expect(controller.store.getSnapshot().preview.status).toBe('ready')
  })

  it('fires nothing after teardown', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.setPreviewSession(SESSION)
    controller.select('shout')
    const before = calls.filter(call => call.startsWith('preview')).length
    // A rule edit is what schedules the debounced redraw; a rename redraws
    // nothing, so it would leave no timer for disposal to clear.
    controller.addRule('append')
    controller.dispose()
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls.filter(call => call.startsWith('preview')).length).toBe(before)
  })
})

describe('a roster that changes under the open preset', () => {
  /** The controller with the preset open, and the roster the next read answers with. */
  async function opened() {
    const { controller, fences, change, options } = bench()
    await controller.load()
    controller.select('shout')
    return { controller, fences, change, options, draft: () => controller.store.getSnapshot().draft }
  }

  it('shows the stored values of a preset without edits, and closes one that was deleted', async () => {
    const { controller, change, draft } = await opened()
    change([{ ...SHOUT, name: 'Louder' }], 4)
    await controller.load()
    expect(draft()).toMatchObject({ name: 'Louder', revision: 4, dirty: false })
    change([], 5)
    await controller.load()
    expect(draft()).toBeNull()
  })

  it('keeps rule keys when only other presets changed', async () => {
    const { controller, change, draft } = await opened()
    const key = draft()?.rules[0]?.key
    change([SHOUT, { ...SHOUT, promptPreset: 'terse' }], 4)
    await controller.load()
    expect(draft()).toMatchObject({ revision: 4, rules: [{ key }] })
  })

  it('saves edits over changes to other presets, and not over a change to this one', async () => {
    const { controller, change, fences, draft } = await opened()
    controller.setName('Mine')
    // The switch is not part of the edits.
    change([{ ...SHOUT, enabled: false }], 4)
    await controller.load()
    expect(draft()).toMatchObject({ name: 'Mine', revision: 4 })
    change([{ ...SHOUT, name: 'Theirs' }], 5)
    await controller.load()
    expect(draft()).toMatchObject({ name: 'Mine', revision: 4 })
    change([], 6)
    await controller.load()
    expect(draft()).toMatchObject({ name: 'Mine', revision: 4 })
    await controller.save()
    expect(fences).toEqual([4])
  })

  it('reports a refused overwrite, and loads the newer version when the edits are given up', async () => {
    const { controller, change, options, draft } = await opened()
    controller.setName('Mine')
    options.conflict = true
    change([{ ...SHOUT, name: 'Theirs' }], 4)
    await controller.save()
    expect(controller.store.getSnapshot()).toMatchObject({ saving: false, saveConflict: true, draft: { name: 'Mine', dirty: true } })
    controller.setName('Mine again')
    expect(controller.store.getSnapshot()).toMatchObject({ saveConflict: false, saveError: null })
    controller.discard()
    controller.confirmSwitch()
    expect(draft()).toMatchObject({ name: 'Theirs', revision: 4, dirty: false })
  })

  it('closes when the edits of a deleted preset are given up', async () => {
    const { controller, change, draft } = await opened()
    controller.setName('Mine')
    change([], 4)
    await controller.load()
    controller.discard()
    controller.confirmSwitch()
    expect(draft()).toBeNull()
  })

  it('stays on the page while its save runs, and refuses the switch and the default until then', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    controller.setName('Mine')
    const saved = controller.save()
    controller.close()
    const ignored = [controller.setEnabled('shout', false), controller.setDefault('shout')]
    expect(controller.store.getSnapshot()).toMatchObject({ saving: true, pendingSwitch: null, draft: { name: 'Mine' } })
    await Promise.all([saved, ...ignored])
    expect(calls.filter(call => /^(?:update|default)/u.test(call))).toEqual(['update:shout:1'])
  })
})

describe('roster writes', () => {
  it('creates a preset and stays on its page', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.beginCreate()
    expect(controller.store.getSnapshot()).toMatchObject({ selectedId: null, draft: { creating: true, dirty: false } })
    controller.setId('terse')
    controller.setName('Terse')
    const key = controller.addRule('append')
    controller.patchRule(key!, { kind: 'append', text: 'Be brief.' })
    expect(controller.idBlocker()).toBeUndefined()
    await controller.save()
    expect(calls).toContain('create:terse')
    expect(controller.store.getSnapshot()).toMatchObject({
      selectedId: 'terse', draft: { id: 'terse', creating: false, dirty: false }, notice: { kind: 'created', name: 'Terse' },
    })
    // The id of a stored preset is settled.
    controller.setId('other')
    expect(controller.store.getSnapshot().draft?.id).toBe('terse')
    expect(controller.idBlocker()).toBeUndefined()
  })

  it('refuses a malformed or taken id before calling the Host', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.beginCreate()
    controller.setId('Not Valid')
    expect(controller.idBlocker()).toEqual({ key: 'idInvalid' })
    await controller.save()
    controller.setId('shout')
    expect(controller.idBlocker()).toEqual({ key: 'idTaken' })
    await controller.save()
    expect(calls.filter(call => call.startsWith('create'))).toEqual([])
  })

  it('shows the stored values again on discard, and gives a new preset up', async () => {
    const { controller } = bench()
    await controller.load()
    controller.discard()
    controller.select('shout')
    controller.setName('Louder')
    controller.discard()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: { name: 'Louder' }, pendingSwitch: { to: 'shout' } })
    controller.confirmSwitch()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: { name: 'Shout', dirty: false }, pendingSwitch: null })
    controller.beginCreate()
    controller.setId('terse')
    controller.discard()
    controller.confirmSwitch()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null })
    // A new preset that nobody has typed into has nothing to ask about.
    controller.beginCreate()
    controller.discard()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, pendingSwitch: null })
  })

  it('deletes after a confirmation and closes the editor when it was open', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    controller.confirmDelete('shout')
    await controller.remove()
    expect(calls).toContain('delete:shout')
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null, notice: { kind: 'deleted', name: 'Shout' } })
  })

  it('makes one preset the default', async () => {
    const { controller, calls } = bench()
    await controller.load()
    await controller.setDefault('shout')
    expect(calls).toContain('default:shout')
  })
})

describe('automatic selection', () => {
  it('stages patterns and scopes, and sends them on save', async () => {
    const { controller, documents } = bench()
    await controller.load()
    controller.select('shout')
    expect(controller.store.getSnapshot().draft).toMatchObject({ autoModels: '', autoScopes: ['main', 'subagent'] })

    controller.setAutoModels('deepseek-*')
    controller.setAutoScope('main', false)
    controller.setAutoScope('subagent', true)
    expect(controller.store.getSnapshot().draft).toMatchObject({ autoScopes: ['subagent'], dirty: true })

    await controller.save()
    expect(documents.at(-1)?.autoSelect).toEqual({ models: ['deepseek-*'], scopes: ['subagent'] })
  })

  it('refuses to save patterns with no scope, and sends none without patterns', async () => {
    const { controller, calls, documents } = bench()
    await controller.load()
    controller.select('shout')
    controller.setAutoModels('deepseek-*')
    controller.setAutoScope('main', false)
    controller.setAutoScope('subagent', false)
    await controller.save()
    expect(calls.filter(call => call.startsWith('update'))).toEqual([])

    controller.setAutoModels('')
    await controller.save()
    expect(documents.at(-1)).not.toHaveProperty('autoSelect')
  })

  it('ignores a scope change while no draft is open', () => {
    const { controller } = bench()
    controller.setAutoScope('main', false)
    expect(controller.store.getSnapshot().draft).toBeNull()
  })
})

describe('the global order and the stack fields', () => {
  it('moves a preset at once, then reads the stored order back', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.beginCreate()
    controller.setId('terse')
    await controller.save()
    const moving = controller.move('terse', 0)
    // The list shows the new order while the write runs.
    expect(controller.store.getSnapshot().rows.map(row => row.promptPreset)).toEqual(['terse', 'shout'])
    await moving
    expect(calls).toContain('reorder:terse,shout')
    expect(controller.store.getSnapshot().rows.map(row => row.promptPreset)).toEqual(['terse', 'shout'])
  })

  it('reports a refused move and shows the stored order again', async () => {
    const { controller } = bench({ refuseReorder: true })
    await controller.load()
    controller.beginCreate()
    controller.setId('terse')
    await controller.save()
    await controller.move('terse', 0)
    expect(controller.store.getSnapshot()).toMatchObject({ error: 'moved', busy: false })
    expect(controller.store.getSnapshot().rows.map(row => row.promptPreset)).toEqual(['shout', 'terse'])
  })

  it('ignores a move to the same place or of an unknown preset', async () => {
    const { controller, calls } = bench()
    await controller.load()
    await controller.move('shout', 0)
    await controller.move('nope', 0)
    expect(calls.some(call => call.startsWith('reorder'))).toBe(false)
  })

  it('switches a preset off with its stored document', async () => {
    const { controller, documents, fences } = bench()
    await controller.load()
    await controller.setEnabled('shout', false)
    expect(documents.at(-1)).toMatchObject({ name: 'Shout', enabled: false, rules: SHOUT.rules })
    // The write is fenced on the roster revision it read.
    expect(fences.at(-1)).toBe(3)
    expect(controller.store.getSnapshot().rows[0]?.enabled).toBe(false)
    // Asking for the state it already has writes nothing.
    const writes = documents.length
    await controller.setEnabled('shout', false)
    expect(documents).toHaveLength(writes)
  })

  it('saves the exclusive flag and the match selectors with the draft', async () => {
    const { controller, documents } = bench()
    await controller.load()
    controller.select('shout')
    controller.setExclusive(true)
    controller.setMatch([{ family: 'claude-haiku' }, { family: 'claude', version: '5.5' }])
    await controller.save()
    expect(documents.at(-1)).toMatchObject({
      exclusive: true,
      enabled: true,
      order: 0,
      match: [{ family: 'claude-haiku' }, { family: 'claude', version: '5.5' }],
    })
  })

  it('refuses to save a selector whose version is not a requirement', async () => {
    const { controller, documents } = bench()
    await controller.load()
    controller.select('shout')
    controller.setMatch([{ family: 'claude', version: 'latest' }])
    await controller.save()
    expect(documents).toHaveLength(0)
  })
})

describe('the stack a preview applies', () => {
  const row = (promptPreset: string, order: number, extra: Partial<typeof SHOUT> = {}) =>
    ({ ...SHOUT, promptPreset, name: promptPreset, order, ...extra })
  const draft = (id: string, exclusive = false): PresetDraft => ({
    id, name: id, description: '', rules: [], autoModels: '', autoScopes: ['main', 'subagent'],
    exclusive, match: [], revision: undefined, creating: false, dirty: true,
  })

  it('places the draft among the task\'s enabled presets in the global order', () => {
    const rows = [row('a', 0), row('b', 1), row('off', 2, { enabled: false }), row('c', 3)]
    expect(previewStack(draft('b'), rows, ['c', 'a', 'off']).map(item => item.promptPreset)).toEqual(['a', 'b', 'c'])
    expect(previewStack(draft('b'), rows, []).map(item => item.promptPreset)).toEqual(['b'])
  })

  it('lets the first exclusive preset apply alone', () => {
    const rows = [row('a', 0), row('b', 1), row('c', 2, { exclusive: true })]
    expect(previewStack(draft('b', true), rows, ['a', 'c']).map(item => item.promptPreset)).toEqual(['b'])
    expect(previewStack(draft('b'), rows, ['a', 'c']).map(item => item.promptPreset)).toEqual(['c'])
  })

  it('applies a draft the roster does not list yet after the others', () => {
    expect(previewStack(draft('new'), [row('a', 0)], ['a']).map(item => item.promptPreset)).toEqual(['a', 'new'])
  })
})

/** `ctx.defaultTargets` 的替身，保存的结果按 `saves` 依次给出。 */
function withTargets(ctx: Context, saves: boolean[] = [], refusal?: { reason?: string }) {
  const editors: { id: string | undefined; set: (patch: Partial<DefaultTargetsState>) => void }[] = []
  const saved: string[] = []
  const forgotten: string[] = []
  const reverted = vi.fn()
  const closed = vi.fn()
  const edit = (kind: 'kit' | 'prompt-preset', id: string | undefined): DefaultTargetsEditor => {
    const store = createSnapshotStore<DefaultTargetsState>({
      item: { kind, id: id ?? ':unsaved' }, status: 'ready', view: null, draft: null, dirty: false, saving: false, problem: null,
    })
    const set = (patch: Partial<DefaultTargetsState>): void => { store.set({ ...store.getSnapshot(), ...patch }) }
    editors.push({ id, set })
    return {
      store,
      change: () => { set({ dirty: true }) },
      revert: () => { reverted(); set({ dirty: false }); return Promise.resolve() },
      save: (target) => {
        saved.push(target)
        const done = saves.shift() ?? true
        set(done ? { dirty: false } : { problem: { kind: 'failed', reason: 'offline' } })
        return Promise.resolve(done)
      },
      close: closed,
    }
  }
  ctx.provide('defaultTargets', { edit, forget: ({ id }) => { forgotten.push(id); return Promise.resolve(refusal) } })
  return { editors, saved, forgotten, reverted, closed }
}

const same = <Value>(value: Value): Value => value

describe('where the open preset is a default', () => {
  it('creates the preset first and saves its layers second, on the same page', async () => {
    const { ctx, calls, controller } = bench()
    const { editors, saved } = withTargets(ctx)
    await controller.load()
    expect(controller.store.getSnapshot().layeredDefaults).toBe(true)
    controller.beginCreate()
    controller.setId('loud')
    controller.changeTargets(same)
    await controller.save()
    expect(calls).toContain('create:loud')
    expect(saved).toEqual(['loud'])
    expect(controller.store.getSnapshot()).toMatchObject({ targetsUnsaved: false, targets: { dirty: false }, notice: { kind: 'created' } })
    // 保存之后，页面继续编辑同一组层。
    controller.select('loud')
    expect(editors.map(({ id }) => id)).toEqual([undefined])
    controller.dispose()
  })

  it('keeps the layers that were not saved, and writes only them the next time', async () => {
    const { ctx, calls, controller } = bench()
    const { saved } = withTargets(ctx, [false, true])
    await controller.load()
    controller.select('shout')
    controller.setName('Louder')
    controller.changeTargets(same)
    await controller.save()
    expect(controller.store.getSnapshot()).toMatchObject({
      draft: { dirty: false }, targets: { dirty: true }, targetsUnsaved: true, saving: false, notice: null,
    })
    await controller.save()
    expect(saved).toEqual(['shout', 'shout'])
    expect(calls.filter(call => call.startsWith('update:'))).toHaveLength(1)
    expect(controller.store.getSnapshot()).toMatchObject({ targetsUnsaved: false, notice: { kind: 'saved' } })
  })

  it('does not write the layers after the Host refused the preset', async () => {
    const { ctx, controller } = bench({ conflict: true })
    const { saved } = withTargets(ctx)
    await controller.load()
    controller.select('shout')
    controller.setName('Louder')
    controller.changeTargets(same)
    await controller.save()
    expect(saved).toEqual([])
    expect(controller.store.getSnapshot()).toMatchObject({ saveConflict: true, targets: { dirty: true } })
  })

  it('asks before leaving changed layers, and reads them again when they are given up', async () => {
    const { ctx, controller } = bench()
    const { editors, reverted, closed } = withTargets(ctx)
    await controller.load()
    controller.select('shout')
    controller.changeTargets(same)
    controller.close()
    expect(controller.store.getSnapshot().pendingSwitch).toEqual({ to: null })
    controller.cancelSwitch()
    controller.discard()
    controller.confirmSwitch()
    expect(reverted).toHaveBeenCalledOnce()
    expect(controller.store.getSnapshot()).toMatchObject({ draft: { id: 'shout' }, targets: { dirty: false } })
    controller.close()
    expect(closed).toHaveBeenCalledOnce()
    // 关闭之后，这些层的变化不再进入页面。
    editors[0]?.set({ dirty: true })
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, targets: null })
  })

  it('stops being the deployment’s default when it is saved, and tries again after a refusal', async () => {
    const { ctx, calls, options, controller } = bench({ refuseDefault: true })
    withTargets(ctx)
    await controller.load()
    controller.select('shout')
    controller.dropDefault()
    controller.close()
    expect(controller.store.getSnapshot().pendingSwitch).toEqual({ to: null })
    controller.cancelSwitch()
    await controller.save()
    expect(controller.store.getSnapshot()).toMatchObject({ defaultDropped: true, targetsUnsaved: true })
    options.refuseDefault = false
    await controller.save()
    expect(calls.filter(call => call.startsWith('default:'))).toEqual(['default:', 'default:'])
    expect(calls.filter(call => call.startsWith('update:'))).toEqual([])
    expect(controller.store.getSnapshot()).toMatchObject({ defaultDropped: false, targetsUnsaved: false, notice: { kind: 'saved' } })

    controller.store.set({ ...controller.store.getSnapshot(), saving: true })
    controller.dropDefault()
    expect(controller.store.getSnapshot().defaultDropped).toBe(false)
  })

  it('accepts no change to the layers during a save, and has none without the plugin', async () => {
    const { ctx, controller } = bench()
    withTargets(ctx)
    await controller.load()
    controller.select('shout')
    controller.store.set({ ...controller.store.getSnapshot(), saving: true })
    controller.changeTargets(same)
    expect(controller.store.getSnapshot().targets?.dirty).toBe(false)

    const plain = bench().controller
    await plain.load()
    plain.select('shout')
    plain.changeTargets(same)
    plain.reloadTargets()
    expect(plain.store.getSnapshot()).toMatchObject({ layeredDefaults: false, targets: null, targetsUnsaved: false })
  })

  it('removes a preset from the layers before deleting it, and keeps it when that fails', async () => {
    const { ctx, calls, controller } = bench()
    const { forgotten } = withTargets(ctx, [], { reason: 'offline' })
    await controller.load()
    controller.confirmDelete('shout')
    await controller.remove()
    expect(forgotten).toEqual(['shout'])
    expect(calls).not.toContain('delete:shout')
    expect(controller.store.getSnapshot()).toMatchObject({ pendingDelete: 'shout', deleting: false, deleteRefused: { reason: 'offline' } })
    controller.confirmDelete(null)
    expect(controller.store.getSnapshot().deleteRefused).toBeNull()
  })
})

describe('a copy of a preset', () => {
  it('opens as a new preset under an unused id', async () => {
    const { change, controller } = bench()
    change([SHOUT, { ...SHOUT, promptPreset: 'shout-copy' }], 3)
    await controller.load()
    controller.duplicate('shout', 'Shout copy')
    expect(controller.store.getSnapshot().draft).toMatchObject({
      id: 'shout-copy-2', name: 'Shout copy', creating: true, dirty: true, rules: [{ rule: { kind: 'append', text: 'BE LOUD.' } }],
    })
    // 未保存的副本不会被另一个副本换掉。
    controller.duplicate('shout-copy', 'Other')
    expect(controller.store.getSnapshot().draft?.name).toBe('Shout copy')
  })
})

describe('the preset a result is asked for', () => {
  const DRAFT: PresetDraft = {
    id: 'shout', name: 'Shout', description: '', rules: [], autoModels: 'deepseek-*', autoScopes: ['main'], exclusive: false,
    match: [{ vendor: 'anthropic' }], revision: 3, creating: false, dirty: true,
  }

  it('holds the draft with the stored order and switch', () => {
    expect(previewedPreset([{ ...SHOUT, enabled: false, order: 4 }], DRAFT, 'New')).toEqual({
      id: 'shout',
      document: {
        name: 'Shout', rules: [], enabled: false, order: 4, exclusive: false,
        autoSelect: { models: ['deepseek-*'], scopes: ['main'] }, match: [{ vendor: 'anthropic' }],
      },
    })
  })

  it('leaves out what the Host would refuse', () => {
    const unfinished: PresetDraft = {
      ...DRAFT, creating: true, name: ' ', autoScopes: [], match: [{ vendor: 'anthropic', version: 'five' }],
      rules: [{ key: 'a', rule: { kind: 'append', text: '' } }],
    }
    expect(previewedPreset([SHOUT], unfinished, 'New')).toEqual({
      id: 'new-preset', document: { name: 'New', rules: [{ kind: 'append', text: '', enabled: false }], exclusive: false },
    })
  })
})
