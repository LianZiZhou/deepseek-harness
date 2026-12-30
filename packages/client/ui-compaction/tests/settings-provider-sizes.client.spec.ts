/** Reads and immediate writes behind a provider page's compact-at section. */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { ProviderSizesController } from '../src/client/settings/provider-sizes.ts'
import { LARGE, memoryForm, MINI, type MemoryForm } from './settings-harness.client.ts'

function bench(form: MemoryForm = memoryForm()) {
  const ctx = new Context()
  const describeProvider = vi.fn((provider: string) => Promise.resolve({ ok: true, value: { provider, models: [MINI] } } as object))
  void new TestRemote(ctx, { compactionControl: { describeProvider } })
  const controller = new ProviderSizesController(ctx, form.scope)
  const face = controller.inject()
  return { form, describeProvider, controller, face, models: () => face.hooks.providerModels.getSnapshot() }
}

describe('ProviderSizesController reads', () => {
  it('follows the stored sizes', () => {
    const { form, face, controller } = bench(memoryForm({ compactAt: '1m' }))
    expect(face.hooks.storedSizes.getSnapshot()).toEqual({ available: true, writable: true, global: '1m', providers: {} })
    form.publish({ status: 'loading', value: undefined, writable: false })
    expect(face.hooks.storedSizes.getSnapshot()).toEqual({ available: false, writable: false, global: '', providers: {} })
    controller.dispose()
    expect(form.listenerCount()).toBe(0)
  })

  it('reads the models of the shown provider once and again after a change', async () => {
    const { describeProvider, face, controller, models } = bench()
    controller.refresh()
    expect(describeProvider).not.toHaveBeenCalled()
    face.showProvider('openai')
    face.showProvider('openai')
    expect(models()).toEqual({ provider: 'openai', status: 'loading' })
    await vi.waitFor(() => { expect(models()).toEqual({ provider: 'openai', status: 'ready', models: [MINI] }) })
    expect(describeProvider).toHaveBeenCalledTimes(1)
    controller.refresh()
    expect(models()).toEqual({ provider: 'openai', status: 'loading', models: [MINI] })
    await vi.waitFor(() => { expect(models().status).toBe('ready') })
    face.showProvider('anthropic')
    expect(models()).toEqual({ provider: 'anthropic', status: 'loading' })
    await vi.waitFor(() => { expect(models().status).toBe('ready') })
  })

  it('reports a failed read and drops the answer of a replaced one', async () => {
    const { describeProvider, face, controller, models } = bench()
    describeProvider.mockResolvedValueOnce({ ok: false, error: new RemoteError('compaction-control/models-unavailable', 'down', { provider: 'openai' }) })
    face.showProvider('openai')
    await vi.waitFor(() => { expect(models().status).toBe('error') })

    let answer: (value: object) => void = () => {}
    describeProvider.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    face.retryModels()
    face.showProvider('anthropic')
    await vi.waitFor(() => { expect(models().status).toBe('ready') })
    answer({ ok: true, value: { provider: 'openai', models: [LARGE] } })
    await Promise.resolve()
    expect(models()).toEqual({ provider: 'anthropic', status: 'ready', models: [MINI] })
    controller.dispose()
  })
})

describe('ProviderSizesController writes', () => {
  it('stores and clears a size, and leaves no empty object behind', async () => {
    const { form, face } = bench()
    await expect(face.storeSize('openai', undefined, '272k')).resolves.toBe(true)
    await expect(face.storeSize('openai', 'gpt-5.6', '80%')).resolves.toBe(true)
    expect(form.value().providers).toEqual({ openai: { compactAt: '272k', models: { 'gpt-5.6': '80%' } } })
    await face.storeSize('openai', 'gpt-5.6', '')
    expect(form.value().providers).toEqual({ openai: { compactAt: '272k' } })
    await face.storeSize('openai', undefined, '')
    expect(form.value().providers).toEqual({})
  })

  it('writes nothing for the stored size', async () => {
    const { form, face } = bench(memoryForm({ providers: { openai: { compactAt: '1m' } } }))
    await expect(face.storeSize('openai', undefined, '1m')).resolves.toBe(true)
    expect(form.mutate).not.toHaveBeenCalled()
  })

  it('builds each write from what the one before it left', async () => {
    const { form, face } = bench(memoryForm({ providers: { openai: { models: { a: '1m', b: '1m' } } } }))
    await Promise.all([face.storeSize('openai', 'a', ''), face.storeSize('openai', 'b', '')])
    expect(form.value().providers).toEqual({})
    expect(form.mutate.mock.calls.map(call => call[0])).toEqual([
      [{ op: 'unset', path: ['providers', 'openai', 'models', 'a'] }], [{ op: 'unset', path: ['providers'] }],
    ])
  })

  it('reports a refused write, a lost connection, and absent settings, and still accepts the next write', async () => {
    const { form, face } = bench()
    form.mutate.mockResolvedValueOnce(false)
    await expect(face.storeSize('openai', undefined, '1m')).resolves.toBe(false)
    form.mutate.mockRejectedValueOnce(new Error('closed'))
    await expect(face.storeSize('openai', undefined, '1m')).resolves.toBe(false)
    await expect(face.storeSize('openai', undefined, '1m')).resolves.toBe(true)
    form.publish({ value: undefined })
    await expect(face.storeSize('openai', undefined, '2m')).resolves.toBe(false)
  })
})
