/** 各工作区的默认套件在 scenario-kits 和分层默认值之间的保存，经过真实的 profile 和设置服务。 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { describe, expect, it, vi } from 'vitest'
import { settled } from './harness.ts'
import { profile } from './profile.ts'

const workspaceId = brandString<WorkspaceId>('project')
const KITS: Record<string, ScenarioKit> = { coding: { name: 'Coding', permission: 'full' }, writing: { name: 'Writing' } }

describe('the private default kits of the workspaces', () => {
  it('move here with the first save, except those the deployment supplies', async () => {
    const { ctx } = await profile({ kits: {
      bundle: { kits: KITS, projectDefaults: { supplied: 'writing' } },
      user: { kits: KITS, projectDefaults: { supplied: 'writing', project: 'coding', old: 'writing' } },
    } })
    const before = await ctx.sessionDefaults.read()
    expect(before.settings.workspaces).toEqual({ supplied: { kit: 'writing' }, project: { kit: 'coding' }, old: { kit: 'writing' } })
    expect(before.kits).toEqual({ coding: { permission: 'full', promptTemplates: [] }, writing: { promptTemplates: [] } })

    const { old: _old, ...workspaces } = before.settings.workspaces
    const saved = await ctx.sessionDefaults.save({ settings: { ...before.settings, workspaces }, expectedRevision: before.revision })
    expect(saved.settings.workspaces).toEqual({ supplied: { kit: 'writing' }, project: { kit: 'coding' } })
    expect(ctx.scenarioKits.config.projectDefaults.get()).toEqual({ supplied: 'writing' })
  })

  it('previews a draft as it would apply once saved', async () => {
    const { ctx } = await profile({ kits: {
      bundle: { kits: KITS, projectDefaults: { project: 'writing', supplied: 'writing' } },
      user: { kits: KITS, projectDefaults: { project: 'coding', supplied: 'writing' } },
    } })
    const { settings, revision } = await ctx.sessionDefaults.read()
    expect(settings.workspaces).toEqual({ project: { kit: 'coding' }, supplied: { kit: 'writing' } })
    const draft = { ...settings, workspaces: {} }
    const { resolved: { kit } } = await ctx.sessionDefaults.preview({ workspaceId, settings: draft })
    const saved = await ctx.sessionDefaults.save({ settings: draft, expectedRevision: revision })
    // 保存清除了用户的改动，部署提供的默认套件重新生效。
    expect(saved.settings.workspaces).toEqual({ project: { kit: 'writing' }, supplied: { kit: 'writing' } })
    expect(kit?.value).toBe('writing')
  })

  it('are read and written here through scenario-kits', async () => {
    const { ctx, patch } = await profile({ kits: { bundle: { kits: KITS } }, config: { workspaces: { project: { permission: 'ask' } } } })
    await ctx.scenarioKits.setProjectDefault({ workspaceId, kit: 'coding', layer: 'private' })
    expect((await ctx.sessionDefaults.read()).settings.workspaces).toEqual({ project: { permission: 'ask', kit: 'coding' } })
    expect((await ctx.scenarioKits.list({ workspaceId })).projectDefault).toEqual({ kit: 'coding', layer: 'private' })
    expect(patch()).not.toContain('projectDefaults')
    await ctx.scenarioKits.setProjectDefault({ workspaceId, kit: null, layer: 'private' })
    expect((await ctx.sessionDefaults.read()).settings.workspaces).toEqual({ project: { permission: 'ask' } })
  })

  it('stay in use, with a warning, when scenario-kits cannot give them up', async () => {
    const { ctx } = await profile({ kits: { bundle: { kits: KITS }, user: { kits: KITS, projectDefaults: { project: 'coding' } } } })
    const warn = vi.spyOn(ctx.logger, 'warn')
    const { settings, revision } = await ctx.sessionDefaults.read()
    const mutate = ctx.settings.mutate.bind(ctx.settings)
    vi.spyOn(ctx.settings, 'mutate').mockImplementation((ns, ...rest) => {
      return ns === 'scenario-kits' ? Promise.reject(new Error('disk full')) : mutate(ns, ...rest)
    })
    const saved = await ctx.sessionDefaults.save({ settings: { ...settings, user: { permission: 'full' } }, expectedRevision: revision })
    expect(saved.settings).toMatchObject({ user: { permission: 'full' }, workspaces: { project: { kit: 'coding' } } })
    expect(warn).toHaveBeenCalledWith('session-defaults: the project default kits stored by scenario-kits could not be cleared: disk full')
  })
})

describe('the default kit in the project file', () => {
  it('is reported for its workspace, and a file that cannot be read is reported once', async () => {
    const { ctx, changed, project } = await profile({ kits: { bundle: { kits: KITS } } })
    const warn = vi.spyOn(ctx.logger, 'warn')
    expect((await ctx.sessionDefaults.read()).sharedKits).toEqual({})
    await ctx.scenarioKits.setProjectDefault({ workspaceId, kit: 'writing', layer: 'shared' })
    await settled()
    expect(changed).toHaveBeenCalled()
    expect(await ctx.sessionDefaults.read()).toMatchObject({ sharedKits: { project: 'writing' }, settings: { workspaces: {} } })
    writeFileSync(join(project, '.dsh', 'scenario-kit.json'), '{')
    expect((await ctx.sessionDefaults.read()).sharedKits).toEqual({})
    await ctx.sessionDefaults.read()
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining('session-defaults: the shared default kit of Workspace "project" could not be read: '),
    ])
  })
})

describe('deleting a kit', () => {
  const config = { user: { kit: 'coding', permission: 'full' }, providers: { acme: { models: { large: { kit: 'coding' }, small: { kit: 'writing' } } } } }

  it('clears every layer that names it', async () => {
    const { ctx } = await profile({ kits: { bundle: {}, user: { kits: KITS } }, config })
    await ctx.scenarioKits.deleteKit('coding')
    const { settings, kits } = await ctx.sessionDefaults.read()
    expect(settings).toMatchObject({ user: { permission: 'full' }, providers: { acme: { models: { small: { kit: 'writing' } } } } })
    expect(settings.user.kit).toBeUndefined()
    expect(settings.providers['acme']?.models?.['large']).toBeUndefined()
    expect(Object.keys(kits)).toEqual(['writing'])
    const { revision } = await ctx.sessionDefaults.read()
    await ctx.scenarioKits.save('spare', { name: 'Spare' })
    await ctx.scenarioKits.deleteKit('spare')
    expect((await ctx.sessionDefaults.read()).revision).toBe(revision)
  })

  it('succeeds, with a warning, when the layers cannot be changed', async () => {
    const { ctx } = await profile({ kits: { bundle: {}, user: { kits: KITS } }, overlayPatch: [{ id: 'session-defaults', config }] })
    const warn = vi.spyOn(ctx.logger, 'warn')
    await ctx.scenarioKits.deleteKit('coding')
    expect((await ctx.sessionDefaults.read()).settings.user.kit).toBe('coding')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session-defaults: the defaults that name the deleted kit "coding" could not be cleared: '))
  })
})
