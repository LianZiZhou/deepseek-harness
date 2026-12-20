import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { PromptPresetInput, PromptPresetRoster, PromptPresetStackItem } from '@deepseek-ai/dsh-prompt-presets/types'
import { PromptPresetSectionController, previewStack } from '../src/client/section-store.ts'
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
function bench(options: { failList?: 'unavailable' | 'error'; refuseReorder?: boolean } = {}) {
  const ctx = new Context()
  const calls: string[] = []
  const documents: PromptPresetInput[] = []
  const fences: (number | undefined)[] = []
  let rows: PromptPresetRoster['presets'] = [SHOUT]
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
      return Promise.resolve({ ok: true as const, value: roster(rows) })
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
  ctx.provide('remote.promptPresets', promptPresets as never)
  Object.assign(remote, { promptPresets })
  return { ctx, calls, documents, fences, controller: new PromptPresetSectionController(ctx) }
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
    // A stored draft is finished, so the editor closes on the updated row.
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null })
    expect(controller.store.getSnapshot().rows[0]).toMatchObject({ name: 'Louder' })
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
    controller.patchCreate({ id: 'other', name: 'Other' })
    await controller.confirmCreate()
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
    controller.moveRule(second!.key, -1)
    expect(controller.store.getSnapshot().draft?.rules.map(rule => rule.key))
      .toEqual([second!.key, first!.key])
    controller.moveRule(second!.key, -1)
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

describe('roster writes', () => {
  it('creates a preset and opens it', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.beginCreate()
    controller.patchCreate({ id: 'terse', name: 'Terse' })
    expect(controller.createBlocker()).toBeUndefined()
    await controller.confirmCreate()
    expect(calls).toContain('create:terse')
    expect(controller.store.getSnapshot()).toMatchObject({ selectedId: 'terse', create: null })
  })

  it('refuses a malformed or taken id before calling the Host', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.beginCreate()
    controller.patchCreate({ id: 'Not Valid' })
    expect(controller.createBlocker()).toEqual({ key: 'idInvalid' })
    await controller.confirmCreate()
    controller.patchCreate({ id: 'shout' })
    expect(controller.createBlocker()).toEqual({ key: 'idTaken' })
    expect(calls.filter(call => call.startsWith('create'))).toEqual([])
  })

  it('deletes after a confirmation and closes the editor when it was open', async () => {
    const { controller, calls } = bench()
    await controller.load()
    controller.select('shout')
    controller.confirmDelete('shout')
    await controller.remove()
    expect(calls).toContain('delete:shout')
    expect(controller.store.getSnapshot()).toMatchObject({ draft: null, selectedId: null })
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
    controller.patchCreate({ id: 'terse' })
    await controller.confirmCreate()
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
    controller.patchCreate({ id: 'terse' })
    await controller.confirmCreate()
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
    exclusive, match: [], revision: undefined, dirty: true,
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
