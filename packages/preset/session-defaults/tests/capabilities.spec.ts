/** 预览里的技能和 MCP 服务器：各层的次序由本包决定，开关由能力库保存，结果与真正创建的会话一致。 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CapabilityLayerChanges, CapabilityOverrides, CapabilityRef } from '@deepseek-ai/dsh-capability-library'
import type { ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import type { SessionDefaultsPreview, SessionDefaultsPreviewRequest, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults'
import { DEFAULT_ORDER } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { harness, type Composed } from './harness.ts'
import { refusal } from './profile.ts'

const workspaceId = brandString<WorkspaceId>('project')
const GROUP_FIRST: SessionDefaultsSettings['order'] = ['default', 'user', 'workspace', 'group', 'provider', 'model']
const KITS: Record<string, ScenarioKit> = {
  narrow: { name: 'Narrow', skills: { mode: 'only', items: ['git'] }, mcp: { mode: 'only', items: ['repo'] } },
  wide: { name: 'Wide', skills: { mode: 'add', items: ['git', 'office'] } },
}
const composed: Composed = { kits: KITS }
const team = { by: 'group', groupId: 'team' }

const only = (skills: CapabilityOverrides['skills'], mcp: CapabilityOverrides['mcp'] = {}): CapabilityOverrides => ({ skills, mcp })

type Host = Awaited<ReturnType<typeof harness>>

/** 装配服务，项目属于分组 `team`，并且定义了 MCP 服务器 `repo` 和 `docs`。 */
async function grouped(settings: Partial<SessionDefaultsSettings> = {}, options: Parameters<typeof harness>[1] = {}): Promise<Host> {
  const host = await harness(settings, { composed, ...options })
  mkdirSync(join(host.project, '.dsh'), { recursive: true })
  writeFileSync(join(host.project, '.dsh', 'mcp.json'), JSON.stringify({
    version: 1, servers: { repo: { transport: 'stdio', command: 'repo-mcp' }, docs: { transport: 'stdio', command: 'docs-mcp' } },
  }))
  regroup(host, 'team')
  await host.idle()
  host.changed.mockClear()
  return host
}

/** 把项目移到另一个分组，像分组的配置刚被保存那样通知。 */
function regroup({ ctx, groups }: Host, group: string): void {
  groups.splice(0, groups.length, ...['team', 'other'].map(id => ({ id, workspaceIds: id === group ? ['project'] : [] })))
  ctx.emit('settings/document-updated', brandString<SettingsNamespace>('ui-workspace-grouping'), 1)
}

/** 写入项目文件中的开关。 */
function share({ project }: Host, layer: CapabilityOverrides): void {
  writeFileSync(join(project, '.dsh', 'capabilities.json'), JSON.stringify({ version: 1, ...layer }))
}

/** 在读取到的版本上保存分组和工作区的开关。 */
async function saveLayers({ ctx }: Host, changes: CapabilityLayerChanges) {
  const library = ctx.capabilityLibrary
  return library.saveLayers({ ...changes, expectedRevision: (await library.layers()).revision })
}

/** 每一项的结果、决定它的层和没有生效的层。 */
const states = ({ capabilities = [] }: SessionDefaultsPreview) =>
  Object.fromEntries(capabilities.map(({ name, enabled, decidedBy, overridden }) => [name, [enabled, decidedBy, overridden]]))

/** 会话实际能使用的项。 */
async function enabledIn({ ctx }: Host, { agent }: AgentHandle, items: readonly CapabilityRef[]) {
  const set = await ctx.capabilityLibrary.effective(agent.session)
  return Object.fromEntries(items.map(({ kind, name }) => [name, set.enabled({ kind, name })]))
}

/** 核对预览与此刻真正创建的会话一致。 */
async function expectCreated(host: Host, preview: SessionDefaultsPreview, id: string): Promise<void> {
  const session = await host.create(id)
  await host.idle()
  const { capabilities = [] } = preview
  expect(await enabledIn(host, session, capabilities)).toEqual(Object.fromEntries(capabilities.map(({ name, enabled }) => [name, enabled])))
  expect((await host.ctx.scenarioKits.sessionState(session.agent)).kit).toBe(preview.kit?.id ?? null)
}

describe('the skills and MCP servers in a preview', () => {
  it.each([
    {
      name: 'below the switches of the workspace', settings: {}, expected: {
        git: [true, { by: 'private' }, [team]], office: [false, { by: 'shared' }, [team]],
        repo: [false, team, []], docs: [true, { by: 'project-file' }, []],
      },
    },
    {
      name: 'above the switches of the workspace', settings: { order: GROUP_FIRST }, expected: {
        git: [false, team, [{ by: 'private' }]], office: [true, team, [{ by: 'shared' }]],
        repo: [false, team, []], docs: [true, { by: 'project-file' }, []],
      },
    },
    {
      name: 'above the workspace and below a kit with lists of its own',
      settings: { order: GROUP_FIRST, groups: { team: { kit: 'narrow' } } }, expected: {
        git: [true, { by: 'kit', kit: 'narrow' }, [team]], office: [false, { by: 'kit', kit: 'narrow' }, [team]],
        repo: [true, { by: 'kit', kit: 'narrow' }, [team]], docs: [true, { by: 'project-file' }, []],
      },
    },
    {
      name: 'below the workspace and below a kit that adds', settings: { workspaces: { project: { kit: 'wide' } } }, expected: {
        git: [true, { by: 'kit', kit: 'wide' }, [team]], office: [true, { by: 'kit', kit: 'wide' }, [{ by: 'shared' }]],
        repo: [false, team, []], docs: [true, { by: 'project-file' }, []],
      },
    },
  ])('equal those of a created session with the group $name', async ({ settings, expected }) => {
    const host = await grouped(settings)
    share(host, only({ office: 'off' }))
    await saveLayers(host, { groups: { team: only({ git: 'off', office: 'on' }, { repo: 'off' }) }, workspaces: { project: only({ git: 'on' }) } })
    const preview = await host.ctx.sessionDefaults.preview({ workspaceId })
    expect(states(preview)).toEqual(expected)
    expect(preview.capabilities?.find(({ name }) => name === 'office')?.overrides).toEqual({ group: 'on', shared: 'off' })
    await expectCreated(host, preview, 'one')
  })

  it('equal those of a session created after the staged settings and switches are saved', async () => {
    const host = await grouped({ workspaces: { project: { kit: 'narrow' } } })
    const { ctx } = host
    share(host, only({ office: 'on' }))
    await saveLayers(host, { groups: { team: only({ git: 'on' }) }, workspaces: { project: only({ git: 'off' }) } })
    await host.idle()
    host.changed.mockClear()
    const before = await ctx.capabilityLibrary.layers()
    const settings: SessionDefaultsSettings = { ...(await ctx.sessionDefaults.read()).settings, order: GROUP_FIRST, workspaces: {} }
    const capabilities: CapabilityLayerChanges = {
      groups: { team: only({ office: 'off' }, { docs: 'off' }) }, workspaces: { project: only({ git: 'on' }, { docs: 'on' }) },
    }
    const staged = await ctx.sessionDefaults.preview({ workspaceId, settings, capabilities })
    expect(states(staged)).toEqual({
      git: [true, { by: 'private' }, []], office: [false, team, [{ by: 'shared' }]],
      docs: [false, team, [{ by: 'private' }]], repo: [true, { by: 'project-file' }, []],
    })
    await host.idle()
    expect(await ctx.capabilityLibrary.layers()).toEqual(before)
    expect(host.changed).not.toHaveBeenCalled()

    await host.save({ order: settings.order, workspaces: {} })
    await saveLayers(host, capabilities)
    const saved = await ctx.sessionDefaults.preview({ workspaceId })
    expect(saved).toEqual(staged)
    await expectCreated(host, saved, 'one')
  })

  it('check the kit against the staged switches', async () => {
    const host = await grouped({ groups: { team: { kit: 'wide' } } })
    const disabled = async (request: Partial<SessionDefaultsPreviewRequest> = {}) =>
      (await host.ctx.sessionDefaults.preview({ workspaceId, ...request })).kit?.disabled
    expect(await disabled()).toBeUndefined()
    expect(await disabled({ capabilities: { groups: { team: only({ git: 'off' }) } } })).toEqual([{ kind: 'skill', name: 'git' }])
    await saveLayers(host, { groups: { team: only({ git: 'off' }) } })
    expect(await disabled()).toEqual([{ kind: 'skill', name: 'git' }])
    expect(await disabled({ capabilities: { workspaces: { project: only({ git: 'on' }) } } })).toBeUndefined()
  })

  it('refuse staged switches that could not be saved', async () => {
    const { ctx } = await grouped()
    const refused = (capabilities: CapabilityLayerChanges) => refusal(ctx.sessionDefaults.preview({ workspaceId, capabilities }))
    expect(await refused({ groups: { gone: only({}) } })).toMatchObject({ code: 'capability-library/unknown-group' })
    expect(await refused({ workspaces: { gone: only({}) } })).toMatchObject({ code: 'capability-library/unknown-workspace' })
    expect(await refused({ groups: { team: only({ 'Bad Name': 'on' }) } })).toMatchObject({ code: 'capability-library/invalid-name' })
  })
})

describe('the order of the layers', () => {
  it('decides new sessions as soon as it is saved, while open sessions keep their skills', async () => {
    const host = await grouped()
    await saveLayers(host, { groups: { team: only({ git: 'off' }) }, workspaces: { project: only({ git: 'on' }) } })
    const git = [{ kind: 'skill', name: 'git' }] as const
    const open = await host.create('open')
    expect(await enabledIn(host, open, git)).toEqual({ git: true })
    host.changed.mockClear()
    await host.save({ order: GROUP_FIRST })
    expect(host.changed).toHaveBeenCalledTimes(1)
    expect(await enabledIn(host, open, git)).toEqual({ git: true })
    expect(await enabledIn(host, await host.create('new'), git)).toEqual({ git: false })
    regroup(host, 'other')
    await host.idle()
    expect(host.changed).toHaveBeenCalledTimes(2)
    expect(await enabledIn(host, await host.create('moved'), git)).toEqual({ git: true })
  })

  it('and the switches of a group apply again after a restart', async () => {
    const media = new MemoryMediaPool()
    const first = await grouped({ order: GROUP_FIRST }, { media })
    const saved = await saveLayers(first, { groups: { team: only({ git: 'off' }) }, workspaces: { project: only({ git: 'on' }) } })
    const preview = await first.ctx.sessionDefaults.preview({ workspaceId })
    await first.ctx.fiber.dispose()
    const second = await grouped({ order: GROUP_FIRST }, { media, home: first.home })
    expect(await second.ctx.capabilityLibrary.layers()).toEqual(saved)
    expect(await second.ctx.sessionDefaults.preview({ workspaceId })).toEqual(preview)
    expect(states(preview)).toMatchObject({ git: [false, team, [{ by: 'private' }]] })
    await expectCreated(second, preview, 'one')
  })

  it('reaches a library that starts later, and is withdrawn when the service stops', async () => {
    const host = await grouped({ order: GROUP_FIRST }, { composed: undefined })
    await host.compose(composed)
    regroup(host, 'team')
    await saveLayers(host, { groups: { team: only({ git: 'off' }) }, workspaces: { project: only({ git: 'on' }) } })
    const git = [{ kind: 'skill', name: 'git' }] as const
    expect(await enabledIn(host, await host.create('one'), git)).toEqual({ git: false })
    await host.live.entry.update({ disabled: true })
    expect(await enabledIn(host, await host.create('two'), git)).toEqual({ git: true })
  })

  it('and a layer return to their initial state through the two saves alone', async () => {
    const host = await grouped({ order: GROUP_FIRST, groups: { team: { kit: 'wide', permission: 'danger-full-access' } } })
    const untouched = await grouped()
    await saveLayers(host, { groups: { team: only({ git: 'off' }, { docs: 'off' }) } })
    await host.save({ order: DEFAULT_ORDER, groups: {} })
    expect(await saveLayers(host, { groups: { team: only({}) } })).toMatchObject({ groups: {}, workspaces: {} })
    const [cleared, initial] = await Promise.all([host, untouched].map(({ ctx }) => ctx.sessionDefaults.preview({ workspaceId })))
    expect(cleared).toEqual(initial)
  })

  it('announces a changed switch without a changed setting', async () => {
    const host = await grouped()
    const { revision } = await host.ctx.sessionDefaults.read()
    await saveLayers(host, { groups: { team: only({ git: 'off' }) } })
    await host.idle()
    expect(host.changed).toHaveBeenCalledTimes(1)
    expect((await host.ctx.sessionDefaults.read()).revision).toBe(revision)
  })
})
