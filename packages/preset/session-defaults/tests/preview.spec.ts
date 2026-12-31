/** 预览一个新会话：结果与真正创建的会话一致，并说明每个值的来源。 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import type { ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import type { ModelRoute, SessionDefaultsPreview, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it } from 'vitest'
import { harness, recordsOf, type Composed } from './harness.ts'
import { refusal } from './profile.ts'

const FULL = 'danger-full-access'
const ASK = 'workspace-write'
const large = { provider: 'acme', model: 'large' }
const plain = { provider: 'acme', model: 'plain' }
const workspaceId = brandString<WorkspaceId>('project')
const inProject = { kind: 'workspace', workspaceId } as const

const PROMPTS: Record<string, PromptPreset> = {
  matched: { name: 'Matched', order: 3, rules: [], match: [{ model: 'small' }] },
  style: { name: 'Style', order: 1, rules: [] },
  notes: { name: 'Notes', order: 2, rules: [] },
  fallback: { name: 'Fallback', order: 4, rules: [] },
  alone: { name: 'Alone', order: 5, exclusive: true, rules: [] },
  parked: { name: 'Parked', enabled: false, rules: [] },
}

const KITS: Record<string, ScenarioKit> = {
  coding: {
    name: 'Coding', agentPreset: 'plan', permission: FULL, model: large, reasoningEffort: 'high',
    promptTemplates: ['style'], startText: { mode: 'append', text: 'Fix ' }, skills: { mode: 'only', items: ['git'] },
  },
  writing: { name: 'Writing', agentPreset: 'chat', promptTemplates: ['notes'] },
  broken: { name: 'Broken', agentPreset: 'gone', permission: FULL },
  bare: { name: 'Bare', promptTemplates: ['parked', 'style'] },
}

const composed: Composed = { kits: KITS, promptPresets: PROMPTS, defaultPromptPreset: 'fallback' }

/** 一种新会话：保存的层，项目文件里的套件，以及用户在会话里自己选的内容。 */
interface Case {
  readonly settings: Partial<SessionDefaultsSettings>
  readonly sharedKit?: string
  readonly route?: ModelRoute
  readonly kit?: string | null
}

const CASES: Record<string, Case> = {
  'no layer': { settings: {} },
  'plain values on several layers': {
    settings: {
      user: { agentPreset: 'chat', permission: FULL, startText: { mode: 'append', text: 'Hello' } },
      groups: { team: { model: large, startText: { mode: 'append', text: 'Team' } } },
      workspaces: { project: { agentPreset: 'plan', reasoningEffort: 'low', promptPresets: { mode: 'append', items: ['style'] } } },
      providers: { acme: { defaults: { permission: ASK }, models: { large: { startText: { mode: 'append', text: 'Large' } } } } },
    },
  },
  'kits on the group and workspace layers': {
    settings: {
      user: { kit: 'writing', permission: ASK },
      groups: { team: { kit: 'writing', startText: { mode: 'append', text: 'Team' } } },
      workspaces: { project: { kit: 'coding', reasoningEffort: 'low' } },
    },
  },
  'a kit of a model layer that replaces the kit which picked the model': {
    settings: { workspaces: { project: { kit: 'coding' } }, providers: { acme: { models: { large: { kit: 'writing' } } } } },
  },
  'a shared kit that hides a kit with a permission': { settings: { user: { kit: 'coding' } }, sharedKit: 'writing' },
  'a shared kit with a permission of its own': { settings: {}, sharedKit: 'coding' },
  'a model the user picked': {
    settings: { user: { kit: 'coding' }, providers: { acme: { models: { plain: { permission: ASK, promptPresets: { mode: 'replace', items: ['notes'] } } } } } },
    route: plain,
  },
  'a kit the user picked': { settings: { workspaces: { project: { kit: 'writing', permission: ASK } } }, kit: 'coding' },
  'a kit the user picked while no layer is filled in': { settings: {}, kit: 'bare' },
  'no kit, picked by the user': { settings: { workspaces: { project: { kit: 'coding', permission: FULL } } }, kit: null },
  'a kit that cannot be used': { settings: { user: { kit: 'writing' }, workspaces: { project: { kit: 'broken' } } } },
  'a mode, a permission, and a model that cannot be used': {
    settings: { user: { agentPreset: 'faulty', permission: 'gone', model: { provider: 'acme', model: 'gone' }, reasoningEffort: 'high' } },
  },
  'an effort the model does not offer': { settings: { user: { model: plain, reasoningEffort: 'high' } } },
  'prompt presets that replace the ordinary ones': {
    settings: { user: { kit: 'coding' }, workspaces: { project: { promptPresets: { mode: 'replace', items: ['notes', 'parked', 'gone'] } } } },
  },
  'an empty list of prompt presets': { settings: { user: { promptPresets: { mode: 'append', items: [] } } } },
  'an exclusive prompt preset': { settings: { user: { kit: 'writing', promptPresets: { mode: 'append', items: ['alone'] } } } },
}

describe('a preview', () => {
  it.each(Object.entries(CASES))('equals the session that is created: %s', async (_name, { settings, sharedKit, route, kit }) => {
    const host = await harness(settings, { composed })
    host.groups.push({ id: 'team', workspaceIds: ['project'] })
    if (sharedKit !== undefined) host.shareKit(sharedKit)
    const request = { workspaceId, ...route === undefined ? {} : { route }, ...kit === undefined ? {} : { kit } }
    const preview = await host.ctx.sessionDefaults.preview(request)

    const session = await host.create('one')
    await host.idle()
    if (kit !== undefined) await host.pickKit(session, kit)
    if (route !== undefined) session.agent.model.select(route)
    await host.idle()

    const set = await host.ctx.capabilityLibrary.effective(session.agent.session)
    const actual = host.stateOf(session)
    expect(preview.session).toEqual({
      agentPreset: actual.mode, permission: actual.permission, model: actual.model, startText: recordsOf(session).at(-1)?.startText ?? '',
    })
    const { kit: recorded, expansion } = await host.ctx.scenarioKits.sessionState(session.agent)
    expect([preview.kit?.id ?? null, preview.kit?.expansion ?? null]).toEqual([recorded, expansion])
    expect(preview.promptPresets?.active.map(({ id }) => id)).toEqual(host.promptPresetsOf(session) ?? [])
    expect(preview.capabilities?.map(({ kind, name, enabled }) => [name, enabled, kind]))
      .toEqual((preview.capabilities ?? []).map(({ kind, name }) => [name, set.enabled({ kind, name }), kind]))
    // 会话创建之后再预览，结果不变。
    expect(await host.ctx.sessionDefaults.preview(request)).toEqual(preview)
  })
})

/** 一个会话的全部能力，写成 名称: 是否可用、由谁决定。 */
const decisions = ({ capabilities = [] }: SessionDefaultsPreview) =>
  Object.fromEntries(capabilities.map(({ name, enabled, decidedBy }) => [name, [enabled, decidedBy]]))

describe('the sources in a preview', () => {
  it('name the hidden kit whose permission still applies below a kit of the project file', async () => {
    const host = await harness({ user: { kit: 'coding' } }, { composed })
    host.shareKit('writing')
    const { session, resolved, kit, conflicts } = await host.ctx.sessionDefaults.preview({ workspaceId })
    expect(session.permission).toBe(FULL)
    expect(resolved.permission?.contributions.at(-1)).toEqual({ scope: { kind: 'user' }, via: 'coding', value: FULL, effect: 'applied' })
    expect(kit).toMatchObject({ id: 'writing', scope: inProject, fromSharedFile: true, missing: [] })
    expect(conflicts).toEqual([{ field: 'kit', applied: { scope: inProject }, overridden: [{ scope: { kind: 'user' } }] }])
  })

  it('give every reason a prompt preset runs, or why it does not', async () => {
    const host = await harness({
      user: { kit: 'writing', promptPresets: { mode: 'append', items: ['matched', 'notes'] } },
    }, { composed })
    const user = { kind: 'layer', scope: { kind: 'user' } }
    expect((await host.ctx.sessionDefaults.preview({ workspaceId })).promptPresets).toEqual({
      active: [{ id: 'notes', reasons: [{ ...user, via: 'writing' }, user] }, { id: 'matched', reasons: [user, { kind: 'match' }] }],
      dropped: [],
    })
    await host.save({
      user: { promptPresets: { mode: 'append', items: ['matched', 'style'] } },
      workspaces: { project: { promptPresets: { mode: 'replace', items: ['notes', 'alone'] } } },
    })
    expect((await host.ctx.sessionDefaults.preview({ workspaceId })).promptPresets).toEqual({
      active: [{ id: 'alone', reasons: [{ kind: 'layer', scope: inProject }] }],
      dropped: [
        { id: 'matched', reasons: [{ kind: 'match' }, user], cause: 'replaced' },
        { id: 'notes', reasons: [{ kind: 'layer', scope: inProject }], cause: 'exclusive' },
        { id: 'style', reasons: [user], cause: 'replaced' },
      ],
    })
  })

  it('name what decides each skill and MCP server, and what the kit cannot use yet', async () => {
    const tools: ScenarioKit = { name: 'Tools', skills: { mode: 'add', items: ['git'] }, mcp: { mode: 'add', items: ['repo'] } }
    const host = await harness({ workspaces: { project: { kit: 'tools' } } }, { composed: { ...composed, kits: { ...KITS, tools } } })
    mkdirSync(join(host.project, '.dsh'), { recursive: true })
    writeFileSync(join(host.project, '.dsh', 'mcp.json'), JSON.stringify({
      version: 1, servers: { repo: { transport: 'stdio', command: 'repo-mcp' }, other: { transport: 'stdio', command: 'other-mcp' } },
    }))
    const library = host.ctx.capabilityLibrary
    await library.setGlobalEnabled({ items: ['git', 'office'].map(name => ({ kind: 'skill' as const, name })), enabled: false })
    const preview = await host.ctx.sessionDefaults.preview({ workspaceId })
    expect(decisions(preview)).toEqual({
      git: [true, { by: 'kit', kit: 'tools' }], office: [false, { by: 'library' }],
      repo: [true, { by: 'kit', kit: 'tools' }], other: [true, { by: 'project-file' }],
    })
    expect(preview.kit).toMatchObject({ missing: [], disabled: [{ kind: 'skill', name: 'git' }], untrusted: ['repo'] })
    await library.setProjectOverride({ workspaceId, items: [{ kind: 'skill', name: 'office' }], value: 'on', layer: 'private' })
    expect(decisions(await host.ctx.sessionDefaults.preview({ workspaceId }))['office']).toEqual([true, { by: 'private' }])
    expect(decisions(await host.ctx.sessionDefaults.preview({}))).toEqual({ git: [false, { by: 'library' }], office: [false, { by: 'library' }] })
  })
})

describe('a preview of unsaved changes', () => {
  it('uses the drafts in place of what is stored, and writes nothing', async () => {
    const host = await harness({ user: { kit: 'writing' } }, { composed })
    const before = await host.ctx.sessionDefaults.read()
    const open = await host.create('open')
    await host.idle()
    const events = open.agent.session.snapshotEvents().length
    host.changed.mockClear()

    const draftKit = { id: 'fresh', document: { name: 'Fresh', extends: 'coding', promptTemplates: ['drafted'], permission: ASK } }
    const preview = await host.ctx.sessionDefaults.preview({
      workspaceId,
      settings: { ...before.settings, workspaces: { project: { kit: 'fresh' } } },
      draftKit,
      draftPromptPreset: { id: 'drafted', document: { name: 'Drafted', order: 0, rules: [] } },
    })
    expect(preview.session).toEqual({
      agentPreset: 'plan', permission: ASK, model: { ...large, reasoningEffort: 'high' }, startText: 'Fix ',
    })
    expect(preview.kit).toMatchObject({ id: 'fresh', scope: inProject, missing: [], expansion: { chain: ['fresh', 'coding'] } })
    expect(preview.promptPresets?.active.map(({ id }) => id)).toEqual(['drafted', 'style', 'fallback'])
    expect(preview.skipped).toEqual([])

    // 没有提示词预设的草稿时，套件引用的名称不存在，由下一层接手。
    const { settings } = before
    const missing = await host.ctx.sessionDefaults.preview({ workspaceId, draftKit, settings: { ...settings, workspaces: { project: { kit: 'fresh' } } } })
    expect(missing.kit?.id).toBe('writing')
    expect(missing.skipped).toMatchObject([
      { field: 'kit', value: 'fresh', reason: 'missing-referent', sources: [{ scope: inProject }], missing: [{ kind: 'prompt-template', name: 'drafted' }] },
    ])

    await host.idle()
    expect(await host.ctx.sessionDefaults.read()).toEqual(before)
    expect(open.agent.session.snapshotEvents()).toHaveLength(events)
    expect(Object.keys(host.ctx.scenarioKits.config.kits.get())).toEqual(Object.keys(KITS))
    expect(host.changed).not.toHaveBeenCalled()
    expect(host.warn).not.toHaveBeenCalled()
  })

  it('takes a draft that replaces a stored prompt preset or switches it off', async () => {
    const host = await harness({ user: { promptPresets: { mode: 'append', items: ['style'] } } }, { composed })
    const document = { name: 'Style', rules: [] }
    const off = await host.ctx.sessionDefaults.preview({ draftPromptPreset: { id: 'style', document: { ...document, enabled: false } } })
    expect(off.promptPresets).toEqual({ active: [{ id: 'matched', reasons: [{ kind: 'match' }] }], dropped: [] })
    expect(off.skipped).toMatchObject([{ field: 'promptPresets', value: 'style', reason: 'unavailable' }])
    const last = await host.ctx.sessionDefaults.preview({ draftPromptPreset: { id: 'style', document: { ...document, order: 9 } } })
    expect(last.promptPresets?.active.map(({ id }) => id)).toEqual(['matched', 'style'])
  })

  it('refuses a draft that could not be saved, and an unknown workspace', async () => {
    const { ctx } = await harness({}, { composed })
    const { settings } = await ctx.sessionDefaults.read()
    expect(await refusal(ctx.sessionDefaults.preview({ settings: { ...settings, order: ['user'] } }))).toMatchObject({ code: 'session-defaults/invalid' })
    expect(await refusal(ctx.sessionDefaults.preview({ draftKit: { id: 'loop', document: { name: 'Loop', extends: 'loop' } } })))
      .toMatchObject({ code: 'scenario-kit/invalid' })
    expect(await refusal(ctx.sessionDefaults.preview({ workspaceId: brandString<WorkspaceId>('gone') })))
      .toMatchObject({ code: 'session-defaults/unknown-workspace', details: { workspaceId: 'gone' } })
  })
})

describe('a preview without some of its sources', () => {
  it('keeps the model while the provider does not answer, and announces the answer', async () => {
    const host = await harness({ user: { model: large, reasoningEffort: 'high' } }, { catalogWaitMs: 5 })
    const gate = Promise.withResolvers<undefined>()
    host.catalog.gate = gate.promise
    host.ctx.emit('llm/models-updated', 'acme')
    await host.idle()
    const early = await host.ctx.sessionDefaults.preview({})
    expect(early.session.model).toEqual({ provider: 'acme', model: 'small' })
    expect(early.skipped).toMatchObject([{ field: 'model', value: 'acme/large', reason: 'unanswered' }])
    host.changed.mockClear()
    gate.resolve(undefined)
    await host.idle()
    expect(host.changed).toHaveBeenCalled()
    expect((await host.ctx.sessionDefaults.preview({})).session.model).toEqual({ ...large, reasoningEffort: 'high' })
  })

  it('leaves out kits, prompt presets, and capabilities that the deployment does not compose', async () => {
    const { ctx } = await harness({ user: { permission: FULL, promptPresets: { mode: 'append', items: ['style'] } } })
    const preview = await ctx.sessionDefaults.preview({ workspaceId, kit: 'coding' })
    expect(Object.keys(preview)).toEqual(['session', 'resolved', 'conflicts', 'skipped'])
    expect(preview.session).toEqual({ agentPreset: 'agent', permission: FULL, model: { provider: 'acme', model: 'small' }, startText: '' })
    expect(preview.skipped).toMatchObject([{ field: 'kit', value: 'coding', reason: 'not-stored', sources: [{ scope: { kind: 'session' } }] }])
  })

  it('announces that a stored prompt preset or the permission choices changed', async () => {
    const host = await harness({ user: { promptPresets: { mode: 'append', items: ['style'] } } }, { composed })
    host.changed.mockClear()
    await host.promptPresetStore?.replace({ presets: { ...PROMPTS, style: { name: 'Style', enabled: false, rules: [] } }, default: 'fallback' })
    await host.idle()
    expect(host.changed).toHaveBeenCalledTimes(1)
    expect((await host.ctx.sessionDefaults.preview({})).skipped).toMatchObject([{ value: 'style', reason: 'unavailable' }])
    host.ctx.emit('permission-presets/catalog-changed')
    await host.idle()
    expect(host.changed).toHaveBeenCalledTimes(2)
  })
})
