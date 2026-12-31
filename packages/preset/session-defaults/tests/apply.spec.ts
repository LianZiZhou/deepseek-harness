/** 服务把各层应用到空白会话，并在第一轮开始之前让会话继续跟随各层。 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionDefaultsSettings, StartText } from '@deepseek-ai/dsh-session-defaults'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { harness, pick, recordsOf, settled } from './harness.ts'

const text = (value: string, mode: StartText['mode'] = 'replace'): StartText => ({ mode, text: value })
const FULL = 'danger-full-access'
const ASK = 'workspace-write'

describe('a new session', () => {
  it('starts with the values of every layer that applies to it', async () => {
    const settings: Partial<SessionDefaultsSettings> = {
      user: { agentPreset: 'chat', model: { provider: 'acme', model: 'large' }, startText: text('Reply in English.') },
      groups: { team: { permission: FULL } },
      workspaces: { project: { startText: text('Run the tests.', 'append') }, home: { agentPreset: 'plan' } },
      providers: { acme: { defaults: { reasoningEffort: 'low' }, models: { large: { reasoningEffort: 'high' } } } },
    }
    const host = await harness(settings)
    host.groups.push({ id: 'team', workspaceIds: ['project'] })
    const session = await host.create('one', { cwd: `${host.project}/nested` })

    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: FULL, model: pick('large', 'high') })
    expect(recordsOf(session)).toEqual([{
      agentPreset: 'chat', permission: FULL, model: { provider: 'acme', model: 'large' },
      reasoningEffort: { provider: 'acme', model: 'large', effort: 'high' }, startText: 'Reply in English.\nRun the tests.',
    }])
    expect(host.ctx.sessionProjections.getProjections(session.agent.session, ['sessionDefaults'])?.values.sessionDefaults)
      .toEqual({ startText: 'Reply in English.\nRun the tests.' })

    const elsewhere = await host.create('two', { cwd: host.home })
    expect(host.stateOf(elsewhere)).toEqual({ mode: 'plan', permission: ASK, model: pick('large', 'high') })
    // 工作区登记过的会话按登记的工作区查找，与目录无关。
    host.owners.set('three', host.ctx.workspaceRegistry.list()[0]!)
    await host.create('three', { agentPreset: 'chat' })
    expect(recordsOf(await host.create('four', { cwd: '/' }))).toEqual([expect.objectContaining({ startText: 'Reply in English.' })])
  })

  it('records nothing while no layer is filled in', async () => {
    const host = await harness({ workspaces: { project: {} } })
    const session = await host.create('one')
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('small') })
    expect(recordsOf(session)).toEqual([])
    expect(session.agent.session.snapshotEvents().some(event => event.type === 'model/selection')).toBe(false)
  })

  it('keeps a mode and a model that the creator named, and applies the layers of that model', async () => {
    const host = await harness({
      user: { agentPreset: 'chat', model: { provider: 'acme', model: 'large' } },
      providers: { acme: { models: { plain: { permission: FULL } } } },
    })
    const session = await host.create('one', { agentPreset: 'plan', agentOptions: pick('plain') })
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('plain') })
    await host.save({ user: { agentPreset: 'agent' } })
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('plain') })
  })

  it('ignores a model recorded in a session that has no Agent', async () => {
    const host = await harness({ user: { permission: FULL } })
    const one = await host.create('one')
    const { agent } = one
    const event = agent.session.append('model/selection', pick('large'))
    await host.idle()
    await one.dispose()
    const { seq } = agent.session
    host.ctx.emit('session/event', agent.session, event)
    await host.idle()
    expect(agent.session.seq).toBe(seq)
  })

  it('leaves subagents alone', async () => {
    const host = await harness({ user: { permission: FULL } })
    const child = await host.create('child', { origin: 'subagent' })
    expect(recordsOf(child)).toEqual([])
  })

  it('is created even when the defaults cannot be worked out', async () => {
    const host = await harness({ user: { permission: FULL } })
    host.ctx.workspaceRegistry.resolveBySession = () => { throw new Error('registry closed') }
    const session = await host.create('one')
    expect(host.stateOf(session).permission).toBe(ASK)
    expect(host.warn).toHaveBeenCalledWith('session-defaults: could not apply the defaults to session one: registry closed')
  })

  it('follows the default model when only the effort is set', async () => {
    const host = await harness({ user: { reasoningEffort: 'high' } })
    const session = await host.create('one')
    expect(host.stateOf(session).model).toEqual(pick('small', 'high'))
    await host.defaultModel.update({ model: 'large' })
    host.ctx.emit('llm/models-updated', 'acme')
    await host.idle()
    expect(host.stateOf(session).model).toEqual(pick('large', 'high'))
  })
})

describe('a blank session', () => {
  it('keeps its mode, with a warning, when the new one cannot be composed', async () => {
    const host = await harness({ user: { agentPreset: 'chat' } })
    const session = await host.create('one')
    vi.spyOn(host.ctx.agentPresets, 'select').mockRejectedValueOnce(new Error('a plugin did not start'))
    await host.save({ user: { agentPreset: 'plan' } })
    expect(host.stateOf(session).mode).toBe('chat')
    expect(host.warn).toHaveBeenCalledWith('session-defaults: session mode "plan" is not available: a plugin did not start')
  })

  it('follows changed settings, and returns to the ordinary defaults once a value is removed', async () => {
    const host = await harness()
    const session = await host.create('one')
    await host.save({ user: { agentPreset: 'chat', permission: FULL, model: { provider: 'acme', model: 'large' }, startText: text('Hello') } })
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: FULL, model: pick('large') })
    expect(recordsOf(session)).toHaveLength(1)

    await host.save({ user: { model: { provider: 'acme', model: 'large' }, startText: text('') } })
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('large') })
    expect(recordsOf(session).at(-1)).toEqual({ agentPreset: 'agent', permission: ASK, model: { provider: 'acme', model: 'large' } })

    await host.save({ user: {} })
    expect(host.stateOf(session).model).toEqual(pick('small'))
  })

  it('writes nothing when the result stays the same', async () => {
    const host = await harness({ user: { permission: FULL } })
    const session = await host.create('one')
    const length = session.agent.session.seq
    await host.save({ workspaces: { project: { permission: FULL } } })
    host.ctx.emit('llm/adapters-updated')
    await host.idle()
    expect(session.agent.session.seq).toBe(length)
    expect(host.ctx.sessionProjections.getProjections(session.agent.session, ['sessionDefaults'])?.values.sessionDefaults).toEqual({})
  })

  it('keeps every value the user changed in it', async () => {
    const host = await harness({ user: { agentPreset: 'chat', permission: FULL, reasoningEffort: 'high' } })
    const { agent } = await host.create('one')
    agent.session.append('agent-preset/selected', { agentPreset: 'plan' })
    host.ctx.permissionPresets.set(agent.session, ASK)
    agent.model.select(pick('small', 'low'))
    await host.idle()
    await host.save({ user: { agentPreset: 'agent', permission: 'custom-later', reasoningEffort: 'high', startText: text('New') } })
    expect(host.stateOf({ agent } as never)).toEqual({ mode: 'plan', permission: ASK, model: pick('small', 'low') })
    expect(recordsOf({ agent } as never).at(-1)).toMatchObject({ agentPreset: 'chat', permission: FULL, startText: 'New' })
  })

  it('keeps values changed before any layer was filled in', async () => {
    const host = await harness()
    const { agent } = await host.create('one')
    agent.model.select(pick('plain'))
    host.ctx.permissionPresets.set(agent.session, FULL)
    await host.idle()
    await host.save({ user: { permission: 'read-only', model: { provider: 'acme', model: 'large' }, startText: text('Hi') } })
    expect(host.stateOf({ agent } as never)).toMatchObject({ permission: FULL, model: pick('plain') })
  })

  it('applies the layers of a model the user picks, unless the user also picks the effort', async () => {
    const host = await harness({
      user: { model: { provider: 'acme', model: 'small' } },
      providers: { acme: { models: { large: { reasoningEffort: 'high', permission: FULL, startText: text('Think first.') } } } },
    })
    const session = await host.create('one')
    // 模型菜单会连同模型的默认推理强度一起选中。
    session.agent.model.select(pick('large', 'low'))
    await host.idle()
    expect(host.stateOf(session)).toMatchObject({ permission: FULL, model: pick('large', 'high') })
    expect(recordsOf(session).at(-1)).toEqual({
      permission: FULL, model: { provider: 'acme', model: 'small' },
      reasoningEffort: { provider: 'acme', model: 'large', effort: 'high' }, startText: 'Think first.',
    })

    session.agent.model.select(pick('large', 'low'))
    await host.idle()
    expect(host.stateOf(session).model).toEqual(pick('large', 'low'))

    session.agent.model.select(pick('small', 'low'))
    await host.idle()
    expect(host.stateOf(session)).toMatchObject({ permission: ASK, model: pick('small', 'low') })
    expect(recordsOf(session).at(-1)).toEqual({ permission: ASK, model: { provider: 'acme', model: 'small' } })
  })

  it('follows its workspace into another group', async () => {
    const host = await harness({ groups: { team: { permission: FULL } } })
    const session = await host.create('one')
    host.changed.mockClear()
    host.groups.push({ id: 'team', workspaceIds: ['project'] })
    host.ctx.emit('settings/document-updated', 'ui-workspace-grouping' as never, 2)
    host.ctx.emit('settings/document-updated', 'ui-workspace-grouping' as never, 3)
    await host.idle()
    expect(host.stateOf(session).permission).toBe(FULL)
    expect(host.changed).toHaveBeenCalledOnce()
  })

  it('is left as it is while the service stops', async () => {
    const host = await harness({ groups: { team: { permission: FULL } } })
    const session = await host.create('one')
    host.groups.push({ id: 'team', workspaceIds: ['project'] })
    host.ctx.emit('llm/models-updated', 'acme')
    await host.live.entry.fiber!.dispose()
    await host.idle()
    expect(host.stateOf(session).permission).toBe(ASK)
  })

  it('stops following once its first turn starts', async () => {
    const host = await harness({ user: { permission: FULL, startText: text('Hello') } })
    const session = await host.create('one')
    session.agent.session.append('turn/start', { turn: 1 })
    await host.save({ user: { permission: ASK } })
    session.agent.model.select(pick('large'))
    await host.idle()
    expect(host.stateOf(session).permission).toBe(FULL)
    expect(recordsOf(session)).toHaveLength(1)
    expect(host.ctx.sessionProjections.getProjections(session.agent.session, ['sessionDefaults'])?.values.sessionDefaults).toBeNull()
  })

  it('drops a result that a turn or another model overtook', async () => {
    const host = await harness({}, { catalogWaitMs: 60_000 })
    const started = await host.create('started')
    const repicked = await host.create('repicked')
    // 登记到工作区之后不再解析目录，两个会话都会停在等待模型目录的地方。
    for (const id of ['started', 'repicked']) host.owners.set(id, host.ctx.workspaceRegistry.list()[1]!)
    const gate = Promise.withResolvers<undefined>()
    host.catalog.gate = gate.promise
    await host.live.replace({ user: { agentPreset: 'chat', permission: FULL, model: { provider: 'acme', model: 'large' } }, catalogWaitMs: 60_000 })
    await settled()
    started.agent.session.append('turn/start', { turn: 1 })
    repicked.agent.model.select(pick('plain'))
    gate.resolve(undefined)
    await host.idle()
    expect(host.stateOf(started)).toEqual({ mode: 'agent', permission: ASK, model: pick('small') })
    expect(host.stateOf(repicked)).toEqual({ mode: 'chat', permission: FULL, model: pick('plain') })
  })

  it('is brought up to date when it opens again after a restart, with the user\'s own changes intact', async () => {
    const first = await harness({ user: { permission: FULL, startText: text('Hello') } })
    const before = await first.create('one')
    before.agent.model.select(pick('plain'))
    await first.idle()
    await before.dispose()
    await first.ctx.fiber.dispose()

    const second = await harness({ user: { agentPreset: 'chat', permission: ASK, model: { provider: 'acme', model: 'large' }, startText: text('Bye') } }, { home: first.home })
    const after = await second.resume('one')
    expect(second.stateOf(after)).toEqual({ mode: 'chat', permission: ASK, model: pick('plain') })
    expect(recordsOf(after).at(-1)).toEqual({ agentPreset: 'chat', permission: ASK, startText: 'Bye' })
  })

  it('that was already open when the service started is included', async () => {
    const host = await harness({ user: { permission: FULL } }, {
      before: async (ctx) => { await ctx.agents.create({ sessionId: 'early' as SessionId, agentOptions: pick('small') }) },
    })
    expect(host.ctx.permissionPresets.current(host.ctx.sessions.get('early' as SessionId)!)).toBe(FULL)
  })
})

describe('values that are not available', () => {
  it('are skipped one by one and reported once', async () => {
    const host = await harness({ user: { agentPreset: 'faulty', permission: 'gone', model: { provider: 'acme', model: 'retired' }, reasoningEffort: 'extreme', startText: text('Hello') } })
    const session = await host.create('one', { agentPreset: 'agent' })
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('small') })
    expect(recordsOf(session)).toEqual([{ startText: 'Hello' }])
    host.ctx.emit('llm/models-updated', 'acme')
    await host.idle()
    expect(host.warn.mock.calls.map(([message]) => String(message))).toEqual([
      'session-defaults: model "retired" of provider "acme" is not available',
      'session-defaults: model "small" of provider "acme" does not offer reasoning effort "extreme"',
      'session-defaults: session mode "faulty" is not available: a plugin is missing',
      expect.stringContaining('session-defaults: permission "gone" is not available: '),
    ])
  })

  it('are applied as soon as they become available', async () => {
    const host = await harness({ user: { permission: 'auto', model: { provider: 'acme', model: 'next' } } })
    const session = await host.create('one')
    expect(host.stateOf(session)).toMatchObject({ permission: ASK, model: pick('small') })
    host.catalog.models.push('next')
    host.ctx.emit('llm/models-updated', 'acme')
    await host.idle()
    expect(host.stateOf(session).model).toEqual(pick('next'))
    await host.ctx.use(Object.assign((ctx: typeof host.ctx) => { ctx.permissionPresets.registerAuto(() => {}) }, { inject: ['permissionPresets'] }))
    await host.idle()
    expect(host.stateOf(session).permission).toBe('auto')
  })

  it('keep the value given before them', async () => {
    const host = await harness({ user: { agentPreset: 'chat', permission: FULL, model: { provider: 'acme', model: 'large' }, reasoningEffort: 'high' } })
    const session = await host.create('one')
    await host.save({ user: { agentPreset: 'gone', permission: 'gone', model: { provider: 'other', model: 'any' }, reasoningEffort: 'high' } })
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: FULL, model: pick('large', 'high') })
    expect(recordsOf(session)).toHaveLength(1)
  })

  it('includes models whose provider cannot list them', async () => {
    const host = await harness({ user: { model: { provider: 'acme', model: 'large' }, reasoningEffort: 'high' } })
    host.catalog.failure = new Error('offline')
    const session = await host.create('one')
    expect(host.stateOf(session).model).toEqual(pick('small'))
    expect(host.warn).toHaveBeenCalledWith('session-defaults: the models of provider "acme" could not be read: offline')
    expect(host.warn).toHaveBeenCalledWith('session-defaults: the reasoning efforts of model "small" could not be read: offline')
  })
})

describe('a model catalog that does not answer', () => {
  const layers = {
    user: { agentPreset: 'chat', permission: FULL, model: { provider: 'acme', model: 'large' }, startText: text('Hello') },
    providers: { acme: { models: { large: { reasoningEffort: 'high' } } } },
  }
  const rest = { agentPreset: 'chat', permission: FULL, startText: 'Hello' }
  const complete = {
    ...rest, model: { provider: 'acme', model: 'large' }, reasoningEffort: { provider: 'acme', model: 'large', effort: 'high' },
  }

  it('does not hold up a new session, whose model follows once the catalog answers', async () => {
    const host = await harness(layers, { catalogWaitMs: 5 })
    const gate = Promise.withResolvers<undefined>()
    host.catalog.gate = gate.promise
    const waiting = await host.create('waiting')
    const started = await host.create('started')
    const picked = await host.create('picked')
    const kept = await host.create('kept')
    expect(host.stateOf(waiting)).toEqual({ mode: 'chat', permission: FULL, model: pick('small') })
    expect(recordsOf(waiting)).toEqual([rest])
    expect(host.warn.mock.calls).toEqual([['session-defaults: the models of provider "acme" are still being read; sessions keep their model until they arrive']])

    started.agent.session.append('turn/start', { turn: 1 })
    picked.agent.model.select(pick('plain'))
    kept.agent.model.select(pick('small'))
    await host.idle()
    gate.resolve(undefined)
    await host.idle()
    expect(host.stateOf(waiting).model).toEqual(pick('large', 'high'))
    expect(recordsOf(waiting)).toEqual([rest, complete])
    expect(host.stateOf(started).model).toEqual(pick('small'))
    expect(host.stateOf(picked).model).toEqual(pick('plain'))
    expect(host.stateOf(kept).model).toEqual(pick('small'))
  })

  it('does not matter once it has answered before', async () => {
    const host = await harness(layers, { catalogWaitMs: 5 })
    await host.create('one')
    host.catalog.gate = new Promise(() => {})
    expect(host.stateOf(await host.create('two')).model).toEqual(pick('large', 'high'))
  })

  it('is asked again when the models change', async () => {
    const host = await harness(layers, { catalogWaitMs: 5 })
    host.catalog.gate = new Promise(() => {})
    const session = await host.create('one')
    host.catalog.gate = undefined
    host.ctx.emit('llm/models-updated', 'acme')
    await host.idle()
    expect(host.stateOf(session).model).toEqual(pick('large', 'high'))
  })

  it('leaves the model and effort of a session that opens again unchanged', async () => {
    const first = await harness(layers)
    await first.create('one')
    await first.ctx.fiber.dispose()
    const second = await harness(layers, { home: first.home, catalogWaitMs: 5 })
    second.catalog.gate = new Promise(() => {})
    const session = await second.resume('one')
    expect(second.stateOf(session).model).toEqual(pick('large', 'high'))
    expect(recordsOf(session)).toEqual([complete])
  })
})

describe('the mode of a session that is about to be created', () => {
  const ask = (host: Awaited<ReturnType<typeof harness>>, request: { cwd: string; sessionId?: SessionId }) =>
    host.ctx.waterfall('agent-preset/new-session', request, () => Promise.resolve('next'))

  it('is left to the next listener unless a layer sets it', async () => {
    const host = await harness()
    await expect(ask(host, { cwd: host.project })).resolves.toBe('next')
    await host.save({ user: { permission: FULL } })
    await expect(ask(host, { cwd: host.project })).resolves.toBe('next')
    await host.save({ workspaces: { project: { agentPreset: 'plan' } } })
    await expect(ask(host, { cwd: host.project })).resolves.toBe('plan')
    await expect(ask(host, { cwd: `${host.home}/absent` })).resolves.toBe('next')
  })

  it('uses the model the user picked in the blank session that is reused', async () => {
    const host = await harness({ user: { agentPreset: 'chat' }, providers: { acme: { models: { large: { agentPreset: 'plan' } } } } })
    const { agent } = await host.create('one')
    await expect(ask(host, { cwd: host.project, sessionId: agent.id })).resolves.toBe('chat')
    agent.model.select(pick('large'))
    await expect(ask(host, { cwd: host.project, sessionId: agent.id })).resolves.toBe('plan')
    await expect(ask(host, { cwd: host.project, sessionId: 'stored' as SessionId })).resolves.toBe('chat')
    await host.save({ user: {} })
    const { agent: untouched } = await host.create('two')
    await expect(ask(host, { cwd: host.project, sessionId: untouched.id })).resolves.toBe('next')
  })
})
