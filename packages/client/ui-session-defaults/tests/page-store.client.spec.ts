/** 设置页的读写：未保存的改动不会丢，也不会盖住别处的修改。 */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults/types'
import { SessionDefaultsController } from '../src/client/page-store.ts'
import { hostOf, viewOf } from './fixture.client.tsx'

const permission = (value: string) => (settings: SessionDefaultsSettings): SessionDefaultsSettings =>
  ({ ...settings, user: { ...settings.user, permission: value } })

async function bench(initial = viewOf()) {
  const host = hostOf(initial)
  const controller = new SessionDefaultsController(host.ctx)
  await controller.load()
  return { ...host, controller, state: () => controller.store.getSnapshot() }
}

describe('SessionDefaultsController', () => {
  it('reports a failed first read and recovers on the next one', async () => {
    const { ctx, host } = hostOf(viewOf())
    host.failure = new RemoteError('gateway/internal', 'down', {})
    const controller = new SessionDefaultsController(ctx)
    controller.edit(permission('write'))
    await controller.save()
    await controller.revert()
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'error', draft: null })
    host.failure = undefined
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ status: 'ready', dirty: false })
  })

  it('is dirty only while the draft differs from the saved layers', async () => {
    const { controller, state } = await bench(viewOf({ user: { permission: 'ask' } }))
    controller.edit(permission('write'))
    expect(state().dirty).toBe(true)
    controller.edit(permission('ask'))
    expect(state().dirty).toBe(false)
    controller.edit(settings => ({ ...settings, workspaces: { w: {} } }))
    expect(state().dirty).toBe(false)
  })

  it('saves the draft against the revision it was read at', async () => {
    const { controller, save, state } = await bench()
    await controller.save()
    expect(save).not.toHaveBeenCalled()
    controller.edit(permission('write'))
    const saving = controller.save()
    expect(state().saving).toBe(true)
    controller.edit(permission('auto'))
    await Promise.all([saving, controller.save(), controller.load()])
    expect(save).toHaveBeenCalledOnce()
    expect(state()).toMatchObject({ saving: false, dirty: false, view: { revision: 2 }, draft: { user: { permission: 'write' } } })
  })

  it('ignores edits where the settings cannot be written', async () => {
    const { controller, state } = await bench(viewOf({}, { writable: false }))
    controller.edit(permission('write'))
    expect(state().dirty).toBe(false)
  })

  it('keeps the edits after a conflict and takes the new layers on revert', async () => {
    const { controller, elsewhere, save, state } = await bench()
    controller.edit(permission('write'))
    elsewhere({ user: { permission: 'auto' } })
    await controller.save()
    expect(state()).toMatchObject({ problem: { kind: 'conflict' }, saving: false, draft: { user: { permission: 'write' } } })
    controller.edit(permission('locked'))
    await controller.save()
    expect(save).toHaveBeenCalledOnce()
    expect(state().problem).toEqual({ kind: 'conflict' })
    await controller.revert()
    expect(state()).toMatchObject({ problem: null, dirty: false, draft: { user: { permission: 'auto' } } })
  })

  it('notices a change made elsewhere, unless it is the same change', async () => {
    const { controller, elsewhere, host, state } = await bench()
    controller.edit(permission('write'))
    host.view = { ...host.view, baseline: { ...host.view.baseline, permission: 'auto' } }
    await controller.load()
    expect(state()).toMatchObject({ dirty: true, problem: null, view: { baseline: { permission: 'auto' } } })
    elsewhere({ user: { permission: 'write' } })
    await controller.load()
    expect(state()).toMatchObject({ dirty: false, problem: null })
    controller.edit(permission('ask'))
    elsewhere({})
    await controller.load()
    expect(state()).toMatchObject({ dirty: true, problem: { kind: 'conflict' } })
  })

  it('explains a rejected save and clears the message with the next edit', async () => {
    const { controller, host, state } = await bench()
    controller.edit(permission('write'))
    host.failure = new RemoteError('session-defaults/invalid', 'bad', { reason: 'order' })
    await controller.save()
    expect(state()).toMatchObject({ problem: { kind: 'failed', reason: 'order' }, dirty: true, saving: false })
    controller.edit(permission('auto'))
    expect(state().problem).toBeNull()
    host.failure = new RemoteError('gateway/internal', 'down', {})
    await controller.save()
    expect(state().problem).toEqual({ kind: 'failed' })
    host.failure = undefined
    await controller.revert()
    expect(state()).toMatchObject({ dirty: false, problem: null })
  })

  it('adopts only the latest of two overlapping reads', async () => {
    const { controller, elsewhere, state } = await bench()
    const first = controller.load()
    elsewhere({ user: { permission: 'auto' } })
    const second = controller.load()
    await Promise.all([first, second])
    expect(state().draft?.user.permission).toBe('auto')
  })
})
