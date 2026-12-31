/** 部件背后的数据：“默认用于”的草稿与保存、名称，以及只采用最新答复的最终结果。 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { withTarget, type DefaultsTarget } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsPreview } from '@deepseek-ai/dsh-session-defaults/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { NamesController, NO_NAMES } from '../src/client/names.ts'
import { FinalResultController } from '../src/client/result-store.ts'
import { createDefaultTargets, dropTarget, renameTarget } from '../src/client/targets-store.ts'
import { answerOf, APP, FRONT, hostOf, settingsOf, SITE, viewOf } from './fixture.client.tsx'

const REVIEW: DefaultsTarget = { kind: 'kit', id: 'review' }
const A11Y: DefaultsTarget = { kind: 'prompt-preset', id: 'a11y' }
const USER = { kind: 'user' } as const
const GROUP = { kind: 'group', groupId: FRONT } as const

describe('default targets of one item', () => {
  async function open(settings = {}, id: string | undefined = 'review') {
    const bench = hostOf(viewOf(settings))
    const { service, refresh } = createDefaultTargets(bench.ctx)
    const editor = service.edit('kit', id)
    await vi.waitFor(() => { expect(editor.store.getSnapshot().status).toBe('ready') })
    return { ...bench, service, refresh, editor }
  }

  it('saves the staged layers, and reverts them', async () => {
    const { editor, host } = await open()
    editor.change(settings => withTarget(settings, GROUP, REVIEW))
    expect(editor.store.getSnapshot()).toMatchObject({ item: REVIEW, dirty: true })
    await editor.revert()
    expect(editor.store.getSnapshot().dirty).toBe(false)
    editor.change(settings => withTarget(settings, GROUP, REVIEW))
    await expect(editor.save('review')).resolves.toBe(true)
    expect(host.view.settings.groups).toEqual({ [FRONT]: { kit: 'review' } })
  })

  it('gives a new item its id when it is saved', async () => {
    const bench = hostOf(viewOf())
    const editor = createDefaultTargets(bench.ctx).service.edit('prompt-preset', undefined)
    await vi.waitFor(() => { expect(editor.store.getSnapshot().status).toBe('ready') })
    const { item } = editor.store.getSnapshot()
    editor.change(settings => withTarget(settings, USER, item, 'replace'))
    await expect(editor.save('a11y')).resolves.toBe(true)
    expect(editor.store.getSnapshot().item).toEqual(A11Y)
    expect(bench.host.view.settings.user).toEqual({ promptPresets: { mode: 'replace', items: ['a11y'] } })
  })

  it('keeps the layers that were not saved for another attempt', async () => {
    const { editor, host } = await open()
    editor.change(settings => withTarget(settings, USER, REVIEW))
    host.failure = new RemoteError('session-defaults/invalid', 'refused', { reason: 'no such kit' })
    await expect(editor.save('review')).resolves.toBe(false)
    expect(editor.store.getSnapshot()).toMatchObject({ dirty: true, problem: { kind: 'failed', reason: 'no such kit' } })
    host.failure = undefined
    await expect(editor.save('review')).resolves.toBe(true)
  })

  it('follows changes made elsewhere until it is closed', async () => {
    const { editor, elsewhere, refresh, read } = await open()
    elsewhere({ user: { kit: 'review' } })
    refresh()
    await vi.waitFor(() => { expect(editor.store.getSnapshot().draft?.user).toEqual({ kit: 'review' }) })
    editor.close()
    const reads = read.mock.calls.length
    refresh()
    expect(read).toHaveBeenCalledTimes(reads)
  })

  it('takes a deleted item out of every layer', async () => {
    const { service, host } = await open({ user: { kit: 'review' }, groups: { [FRONT]: { kit: 'review', permission: 'write' } } })
    await expect(service.forget(REVIEW)).resolves.toBeUndefined()
    expect(host.view.settings).toMatchObject({ user: {}, groups: { [FRONT]: { permission: 'write' } } })
  })

  it('reports why an item is still in some layer', async () => {
    const { service, host, save } = await open({ user: { kit: 'review' } })
    save.mockResolvedValueOnce({ ok: false, error: new RemoteError('session-defaults/invalid', 'refused', { reason: 'order' }) })
    await expect(service.forget(REVIEW)).resolves.toEqual({ reason: 'order' })
    save.mockResolvedValueOnce({ ok: false, error: new RemoteError('session-defaults/read-only', 'offline', { reason: '' }) })
    await expect(service.forget(REVIEW)).resolves.toEqual({})
    host.failure = new RemoteError('session-defaults/read-only', 'offline', { reason: '' })
    await expect(service.forget(REVIEW)).resolves.toEqual({})
  })

  it('renames an item in place', () => {
    const settings = withTarget(withTarget(settingsOf(), USER, A11Y, 'replace'), GROUP, A11Y)
    expect(renameTarget(settings, A11Y, 'contrast')).toMatchObject({
      user: { promptPresets: { mode: 'replace', items: ['contrast'] } },
      groups: { [FRONT]: { promptPresets: { mode: 'append', items: ['contrast'] } } },
    })
  })

  it('gives a layer back what it had when the item is taken off again', () => {
    const stored = settingsOf({ user: { kit: 'deploy', promptPresets: { mode: 'append', items: ['tone'] } } })
    expect(dropTarget(withTarget(stored, USER, REVIEW), USER, REVIEW, stored).user).toEqual(stored.user)
    expect(dropTarget(withTarget(stored, USER, A11Y, 'replace'), USER, A11Y, stored).user).toEqual(stored.user)
    const used = settingsOf({ user: { kit: 'review', promptPresets: { mode: 'append', items: ['a11y', 'tone'] } } })
    expect(dropTarget(used, USER, REVIEW, used).user.kit).toBeUndefined()
    expect(dropTarget(used, USER, A11Y, used).user.promptPresets?.items).toEqual(['tone'])
  })
})

describe('final result', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  type Answer = RemoteResult<SessionDefaultsPreview>

  function bench() {
    const { ctx, preview, host } = hostOf(viewOf())
    const answers: ((answer: Answer) => void)[] = []
    preview.mockImplementation(() => new Promise((resolve) => { answers.push(resolve) }))
    const controller = new FinalResultController(ctx)
    const answer = async (index: number, permission: string): Promise<void> => {
      const value = answerOf(host.view, {})
      answers[index]?.({ ok: true, value: { ...value, session: { ...value.session, permission } } })
      await vi.advanceTimersByTimeAsync(0)
    }
    const fail = async (index: number): Promise<void> => {
      answers[index]?.({ ok: false, error: new RemoteError('session-defaults/read-only', 'offline', { reason: '' }) })
      await vi.advanceTimersByTimeAsync(0)
    }
    return { controller, preview, answer, fail, state: () => controller.store.getSnapshot() }
  }

  it('shows only the newest answer, and the previous one until it arrives', async () => {
    const { controller, preview, answer, state } = bench()
    controller.show({ workspaceId: APP })
    await vi.advanceTimersByTimeAsync(0)
    await answer(0, 'ask')
    controller.show({ workspaceId: APP })
    expect(state().status).toBe('ready')
    controller.show({ workspaceId: SITE })
    await vi.advanceTimersByTimeAsync(300)
    controller.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(preview).toHaveBeenCalledTimes(3)
    await answer(2, 'write')
    await answer(1, 'auto')
    expect(state()).toMatchObject({ status: 'ready', value: { session: { permission: 'write' } } })
  })

  it('asks once after a run of edits', async () => {
    const { controller, preview } = bench()
    controller.show({})
    await vi.advanceTimersByTimeAsync(0)
    controller.show({ workspaceId: APP })
    controller.show({ workspaceId: SITE })
    await vi.advanceTimersByTimeAsync(300)
    expect(preview.mock.calls).toEqual([[{}], [{ workspaceId: SITE }]])
  })

  it('keeps the last result when a request fails', async () => {
    const { controller, answer, fail, state } = bench()
    controller.show({})
    await vi.advanceTimersByTimeAsync(0)
    await answer(0, 'ask')
    controller.refresh()
    await vi.advanceTimersByTimeAsync(0)
    await fail(1)
    expect(state()).toMatchObject({ status: 'error', error: 'offline', value: { session: { permission: 'ask' } } })
  })

  it('forgets everything when it is closed', async () => {
    const { controller, preview, answer, state } = bench()
    controller.show({})
    await vi.advanceTimersByTimeAsync(0)
    controller.close()
    await answer(0, 'ask')
    controller.refresh()
    await vi.advanceTimersByTimeAsync(300)
    expect(state()).toEqual({ status: 'loading', value: null, answered: null, error: null })
    expect(preview).toHaveBeenCalledOnce()
  })
})

describe('names', () => {
  it('reads both lists, and keeps the names of a list that fails', async () => {
    const ctx = new Context()
    const list = vi.fn(() => Promise.resolve({ ok: true, value: { presets: [
      { promptPreset: 'tone', name: 'Tone', order: 2, enabled: false }, { promptPreset: 'a11y', name: 'Accessibility', order: 1, enabled: true },
    ] } }))
    ctx.provide('remote:scenarioKits', { list: () => Promise.resolve({ ok: true, value: { kits: [
      { kit: 'review', document: { name: 'Review' }, missing: [] }, { kit: 'old', document: { name: 'Old' }, missing: [{ name: 'pdf' }] },
    ] } }) } as never)
    ctx.provide('remote:promptPresets', { list } as never)
    const names = new NamesController(ctx)
    await names.load()
    list.mockResolvedValueOnce({ ok: false } as never)
    await names.load()
    expect(names.store.getSnapshot()).toEqual({
      kits: new Map([['review', 'Review'], ['old', 'Old']]),
      promptPresets: new Map([['a11y', 'Accessibility'], ['tone', 'Tone']]),
      kitMissing: new Map([['old', ['pdf']]]),
      disabledPresets: new Set(['tone']),
      served: { kits: 'read', promptPresets: 'read' },
    })
  })

  it('works without either service, and ignores an older read', async () => {
    const names = new NamesController(new Context())
    await Promise.all([names.load(), names.load()])
    expect(names.store.getSnapshot()).toEqual(NO_NAMES)
  })
})
