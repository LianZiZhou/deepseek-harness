/** 设置的读取、保存和校验，经过真实的 profile、Loader 和设置服务。 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionDefaultsService from '@deepseek-ai/dsh-session-defaults'
import { DEFAULT_ORDER, hasDefaults, orderProblem, tidySettings } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults'
import { omitsGeneratedPage } from '../../../settings/settings/tests/live-config.ts'
import { settled } from './harness.ts'
import { profile, provideHost, refusal } from './profile.ts'

const EMPTY: SessionDefaultsSettings = { order: DEFAULT_ORDER, user: {}, groups: {}, workspaces: {}, providers: {} }

describe('the settings', () => {
  it('are saved without empty layers and read back with the values below them', async () => {
    const { ctx, changed, defaults, patch } = await profile()
    defaults.mode = 'agent'
    defaults.effort = 'low'
    const before = await ctx.sessionDefaults.read()
    expect(before).toEqual({
      settings: EMPTY, revision: before.revision, writable: true, groups: [], kits: {}, sharedKits: {},
      baseline: { agentPreset: 'agent', permission: 'ask', model: { provider: 'acme', model: 'small' }, reasoningEffort: 'low' },
    })
    const settings: SessionDefaultsSettings = {
      order: ['default', 'user', 'provider', 'model', 'group', 'workspace'],
      user: { permission: 'full', startText: { mode: 'append', text: 'Hello' } },
      groups: { team: {} },
      workspaces: { project: { model: { provider: 'acme', model: 'large' } } },
      providers: { acme: { defaults: {}, models: { large: { reasoningEffort: 'high' }, small: {} } }, other: { models: {} } },
    }
    const saved = await ctx.sessionDefaults.save({ settings, expectedRevision: before.revision })
    expect(saved.settings).toEqual({ ...settings, groups: {}, providers: { acme: { models: { large: { reasoningEffort: 'high' } } } } })
    expect(saved.revision).toBeGreaterThan(before.revision)
    expect(patch()).toContain('text: Hello')
    await settled()
    expect(changed).toHaveBeenCalledOnce()
  })

  it('refuse a save that is based on an older version', async () => {
    const { ctx } = await profile()
    const { revision } = await ctx.sessionDefaults.read()
    const { revision: latest } = await ctx.sessionDefaults.save({ settings: { ...EMPTY, user: { permission: 'full' } }, expectedRevision: revision })
    await expect(refusal(ctx.sessionDefaults.save({ settings: EMPTY, expectedRevision: revision })))
      .resolves.toMatchObject({ code: 'session-defaults/conflict', details: { revision: latest } })
  })

  it('refuse an order that leaves a layer out or repeats one', async () => {
    const { ctx } = await profile()
    const { revision } = await ctx.sessionDefaults.read()
    await expect(refusal(ctx.sessionDefaults.save({ settings: { ...EMPTY, order: ['default', 'user'] }, expectedRevision: revision })))
      .resolves.toMatchObject({ code: 'session-defaults/invalid', details: { reason: 'order is missing group, workspace, provider, model' } })
    expect(orderProblem([...DEFAULT_ORDER, 'user'])).toBe('order repeats user')
  })

  it('cannot be saved without a settings service', async () => {
    const { ctx } = await profile({ settings: false, config: { user: { permission: 'full' } } })
    const view = await ctx.sessionDefaults.read()
    expect(view).toMatchObject({ writable: false, revision: 0, settings: { user: { permission: 'full' } } })
    await expect(refusal(ctx.sessionDefaults.save({ settings: EMPTY, expectedRevision: 0 }))).resolves.toMatchObject({ code: 'session-defaults/read-only' })
  })

  it('cannot be saved while a command-line overlay sets them', async () => {
    const { ctx } = await profile({ overlayPatch: [{ id: 'session-defaults', config: { user: { permission: 'full' } } }] })
    const { revision } = await ctx.sessionDefaults.read()
    await expect(refusal(ctx.sessionDefaults.save({ settings: EMPTY, expectedRevision: revision }))).resolves.toMatchObject({ code: 'session-defaults/read-only' })
  })

  it('pass other write failures on', async () => {
    const { ctx } = await profile()
    vi.spyOn(ctx.settings, 'mutate').mockRejectedValue(new Error('disk full'))
    await expect(ctx.sessionDefaults.save({ settings: EMPTY, expectedRevision: 0 })).rejects.toThrow('disk full')
  })

  it('stop the service from starting when the stored order is unusable', () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    provideHost(ctx)
    const config = SessionDefaultsService.Config({ order: ['user'] }) as never
    expect(() => new SessionDefaultsService(ctx, config)).toThrow('session-defaults: order is missing default, group, workspace, provider, model')
  })

  it('stay in use when a hand edit breaks the order', async () => {
    const { ctx, changed } = await profile({ config: { user: { permission: 'full' } } })
    const error = vi.spyOn(ctx.logger, 'error')
    await ctx.settings.mutate('session-defaults', [{ op: 'set', path: ['order'], value: ['user'] }], (await ctx.sessionDefaults.read()).revision)
    await settled()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('keeping the previous ones: order is missing default'))
    expect((await ctx.sessionDefaults.read()).settings).toMatchObject({ order: DEFAULT_ORDER, user: { permission: 'full' } })
    expect(changed).not.toHaveBeenCalled()
  })

  it('have their own page instead of a generated form', async () => {
    await omitsGeneratedPage((ctx) => {
      provideHost(ctx)
      return ctx.use(SessionDefaultsService, {})
    })
  })

  it('count as filled in as soon as one layer has a value', () => {
    expect(hasDefaults(EMPTY)).toBe(false)
    expect(hasDefaults({ ...EMPTY, order: [...DEFAULT_ORDER].reverse(), providers: { acme: { defaults: {} } } })).toBe(false)
    expect(hasDefaults({ ...EMPTY, user: { permission: 'ask' } })).toBe(true)
    expect(hasDefaults({ ...EMPTY, groups: { team: { permission: 'ask' } } })).toBe(true)
    expect(tidySettings({ ...EMPTY, providers: { acme: { defaults: { permission: 'ask' } } } }).providers).toEqual({ acme: { defaults: { permission: 'ask' } } })
  })
})
