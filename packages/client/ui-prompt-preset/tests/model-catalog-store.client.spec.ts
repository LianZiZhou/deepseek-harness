import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { PromptPresetModelCatalogController } from '../src/client/model-catalog-store.ts'

const GROUP = { id: 'magpie', name: 'Magpie', models: [{ id: 'kimi/k3.1-pro', name: 'K3.1 Pro' }] }

type Answer = { ok: true; value: unknown } | { ok: false; error: RemoteError }

/** A catalog double whose answers the test settles one by one. */
function bench() {
  const ctx = new Context()
  const pending: ((answer: Answer) => void)[] = []
  const session = {
    modelCatalog: () => new Promise<Answer>((resolve) => { pending.push(resolve) }),
  }
  const remote = new TestRemote(ctx, {})
  Object.assign(remote, { session })
  const catalog = (failures: unknown[] = []): Answer => ({
    ok: true, value: { default: { provider: 'magpie', model: 'x' }, routableProviders: [], groups: [GROUP], failures },
  })
  return { controller: new PromptPresetModelCatalogController(ctx), pending, catalog }
}

describe('the editor model catalog', () => {
  it('reads once on demand and keeps groups through a failed refresh', async () => {
    const { controller, pending, catalog } = bench()
    controller.invalidate()
    expect(pending).toHaveLength(0)

    controller.ensure()
    controller.ensure()
    expect(pending).toHaveLength(1)
    expect(controller.store.getSnapshot().status).toBe('loading')
    pending[0]!(catalog([{ id: 'other', name: 'Other', message: 'down' }]))
    await Promise.resolve()
    expect(controller.store.getSnapshot()).toEqual({ status: 'ready', groups: [GROUP], partial: true })

    const refreshed = controller.refresh()
    pending[1]!({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) })
    await refreshed
    expect(controller.store.getSnapshot()).toEqual({ status: 'error', groups: [GROUP], partial: true })
  })

  it('lets only the newest read land, and forgets the Host on reset', async () => {
    const { controller, pending, catalog } = bench()
    const first = controller.refresh()
    controller.invalidate()
    pending[1]!(catalog())
    pending[0]!({ ok: false, error: new RemoteError('gateway/internal', 'late', {}) })
    await first
    expect(controller.store.getSnapshot().status).toBe('ready')

    controller.reset()
    expect(controller.store.getSnapshot()).toEqual({ status: 'idle', groups: [], partial: false })
    controller.ensure()
    controller.dispose()
    pending[2]!(catalog())
    await Promise.resolve()
    expect(controller.store.getSnapshot().status).toBe('loading')
    await controller.refresh()
    expect(pending).toHaveLength(3)
  })
})
