/** 会话跟随默认套件和提示词预设，经过真实的场景套件、提示词预设和能力库。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it, vi } from 'vitest'
import type { PromptPreset } from '@deepseek-ai/dsh-prompt-presets'
import type { ScenarioKit } from '@deepseek-ai/dsh-scenario-kits'
import type { SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { harness, pick, recordsOf } from './harness.ts'

const FULL = 'danger-full-access'
const ASK = 'workspace-write'
const large = { provider: 'acme', model: 'large' }
const plain = { provider: 'acme', model: 'plain' }

const PROMPTS: Record<string, PromptPreset> = {
  matched: { name: 'Matched', order: 3, rules: [], match: [{ model: 'small' }] },
  style: { name: 'Style', order: 1, rules: [] },
  notes: { name: 'Notes', order: 2, rules: [] },
  fallback: { name: 'Fallback', order: 4, rules: [] },
  parked: { name: 'Parked', enabled: false, rules: [] },
}

const KITS: Record<string, ScenarioKit> = {
  coding: {
    name: 'Coding', agentPreset: 'plan', permission: FULL, model: large, reasoningEffort: 'high',
    promptTemplates: ['style'], startText: { mode: 'append', text: 'Fix ' }, skills: { mode: 'only', items: ['git'] },
  },
  writing: { name: 'Writing', agentPreset: 'chat', promptTemplates: ['notes'] },
  broken: { name: 'Broken', agentPreset: 'gone', permission: FULL },
}

const composed = { kits: KITS, promptPresets: PROMPTS }
const kitted = (settings: Partial<SessionDefaultsSettings> = {}) => harness(settings, { composed })

describe('a new session', () => {
  it('gets the kit of its highest layer, below the own values of that layer', async () => {
    const host = await kitted({
      user: { kit: 'writing', permission: ASK, startText: { mode: 'append', text: 'Hello' } },
      workspaces: { project: { kit: 'coding', reasoningEffort: 'low', promptPresets: { mode: 'append', items: ['notes'] } } },
    })
    const session = await host.create('one')
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('large', 'low') })
    expect(recordsOf(session).at(-1)?.startText).toBe('Hello\nFix ')
    expect(host.kitsOf(session)).toEqual(['default:coding'])
    expect(host.promptPresetsOf(session)).toEqual(['style', 'notes'])
    const set = await host.ctx.capabilityLibrary.effective(session.agent.session)
    expect([set.enabled({ kind: 'skill', name: 'git' }), set.enabled({ kind: 'skill', name: 'office' })]).toEqual([true, false])
    // 套件的模式在创建会话之前就已经选好，之后不再更换。
    expect(session.agent.session.snapshotEvents().some(event => event.type === 'agent-preset/selected')).toBe(false)
  })

  it('settles on one kit when the kit of the workspace picks a model whose layer picks another kit', async () => {
    const host = await kitted({
      workspaces: { project: { kit: 'coding' } },
      providers: { acme: { models: { large: { kit: 'writing' } } } },
    })
    const session = await host.create('one')
    expect(host.kitsOf(session)).toEqual(['default:writing'])
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: ASK, model: pick('large') })
    expect(host.promptPresetsOf(session)).toEqual(['notes'])
  })

  it('leaves subagents without a default kit', async () => {
    const host = await kitted({ user: { kit: 'coding' } })
    const child = await host.create('child', { origin: 'subagent' })
    expect(host.kitsOf(child)).toEqual([])
    expect(host.promptPresetsOf(child)).toEqual(['matched'])
  })

  it('takes no permission from the project file, and keeps the one of the kit it hides', async () => {
    const host = await kitted()
    host.shareKit('coding')
    const shared = await host.create('shared')
    expect(host.stateOf(shared)).toEqual({ mode: 'plan', permission: ASK, model: pick('large', 'high') })
    expect(host.kitsOf(shared)).toEqual(['default:coding'])
    expect((await host.ctx.scenarioKits.sessionState(shared.agent)).expansion?.permission).toBeUndefined()

    host.shareKit('writing')
    await host.save({ user: { kit: 'coding' } })
    const hidden = await host.create('hidden')
    expect(host.kitsOf(hidden)).toEqual(['default:writing'])
    expect(host.stateOf(hidden)).toEqual({ mode: 'chat', permission: FULL, model: pick('small') })
  })

  it('skips a kit it cannot use, with one warning, and takes it once it can', async () => {
    const host = await kitted({
      user: { kit: 'writing' }, workspaces: { project: { kit: 'broken' } }, providers: { acme: { defaults: { kit: 'removed' } } },
    })
    const session = await host.create('one')
    await host.create('two')
    expect(host.kitsOf(session)).toEqual(['default:writing'])
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: ASK, model: pick('small') })
    expect(host.warn.mock.calls.map(([message]) => String(message))).toEqual([
      'session-defaults: scenario kit "broken" of the workspace layer cannot be used; the next layer applies: this deployment does not supply agent-preset "gone"',
      'session-defaults: scenario kit "removed" of the provider layer is not stored; the next layer applies',
    ])
    host.modes.known.push('gone')
    host.ctx.emit('scenario-kit/changed')
    await host.idle()
    expect(host.kitsOf(session)).toEqual(['default:writing', 'default:broken'])
    expect(host.stateOf(session)).toEqual({ mode: 'gone', permission: FULL, model: pick('small') })
  })

  it('skips prompt presets it cannot use, with one warning each', async () => {
    const host = await harness({ user: { kit: 'lazy', promptPresets: { mode: 'append', items: ['removed', 'style'] } } }, {
      composed: { ...composed, kits: { lazy: { name: 'Lazy', promptTemplates: ['parked'] } } },
    })
    const session = await host.create('one')
    expect(host.promptPresetsOf(session)).toEqual(['style', 'matched'])
    expect(host.warn.mock.calls.map(([message]) => String(message))).toEqual([
      'session-defaults: prompt preset "parked" of scenario kit "lazy" is switched off',
      'session-defaults: prompt preset "removed" of the user layer is not stored',
    ])
  })

  it('takes the next layer when a kit cannot be checked, and says why', async () => {
    const host = await harness({ user: { kit: 'plain' }, workspaces: { project: { kit: 'coding' } } }, {
      composed: { ...composed, kits: { ...KITS, plain: { name: 'Plain', promptTemplates: ['notes'] } } },
    })
    host.ctx.agentPresets.list = () => Promise.reject(new Error('presets closed'))
    const session = await host.create('one')
    expect(host.kitsOf(session)).toEqual(['default:plain'])
    expect(host.warn).toHaveBeenCalledWith(
      'session-defaults: scenario kit "coding" of the workspace layer cannot be used; the next layer applies: presets closed')
    expect((await host.ctx.sessionDefaults.preview({ workspaceId: brandString<WorkspaceId>('project') })).skipped)
      .toMatchObject([{ field: 'kit', value: 'coding', reason: 'unavailable', missing: [] }])
  })
})

describe('a blank session', () => {
  it('follows a changed default kit, and drops the values of the previous one', async () => {
    const host = await kitted({ user: { kit: 'coding' } })
    const session = await host.create('one')
    await host.save({ user: { kit: 'writing' } })
    expect(host.kitsOf(session)).toEqual(['default:coding', 'default:writing'])
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: ASK, model: pick('small') })
    expect(host.promptPresetsOf(session)).toEqual(['notes', 'matched'])
    await host.save({ user: { kit: '' } })
    expect(host.kitsOf(session).at(-1)).toBe('default:')
    expect(host.promptPresetsOf(session)).toEqual(['matched'])
  })

  it('ranks a kit the user picks above every layer, and returns to the layers without a kit once it is cleared', async () => {
    const host = await kitted({ workspaces: { project: { kit: 'writing', permission: FULL, model: large } } })
    const session = await host.create('one')
    expect(await host.pickKit(session, 'coding')).toMatchObject({ agentPreset: 'applied', permission: 'unchanged', reasoningEffort: 'applied' })
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('large', 'high') })
    expect(host.promptPresetsOf(session)).toEqual(['style'])
    await host.save({ workspaces: { project: { kit: 'writing', permission: ASK, model: plain } } })
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('large', 'high') })

    await host.pickKit(session, null)
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('plain') })
    expect(host.promptPresetsOf(session)).toEqual([])
    expect(host.kitsOf(session)).toEqual(['default:writing', 'user:coding', 'user:'])
    await host.save({ workspaces: { project: { permission: FULL } } })
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: FULL, model: pick('small') })
  })

  it('keeps what the user changes after picking a kit', async () => {
    const host = await kitted({ user: { permission: FULL } })
    const session = await host.create('one')
    await host.pickKit(session, 'coding')
    host.ctx.permissionPresets.set(session.agent.session, ASK)
    session.agent.model.select(pick('plain'))
    await host.pickKit(session, null)
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('plain') })
  })

  it('keeps the kit it has when a picked one is refused', async () => {
    const host = await kitted({ user: { kit: 'writing' } })
    const session = await host.create('one')
    await expect(host.pickKit(session, 'broken')).rejects.toThrow('which this deployment does not supply')
    await host.idle()
    expect(host.kitsOf(session)).toEqual(['default:writing'])
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: ASK, model: pick('small') })
  })
})

describe('a started session', () => {
  const layered = {
    user: { kit: 'writing' },
    providers: { acme: { models: {
      large: { promptPresets: { mode: 'replace', items: ['style'] } },
      plain: { kit: 'coding', promptPresets: { mode: 'append', items: ['fallback'] } },
    } } },
  } satisfies Partial<SessionDefaultsSettings>

  it('keeps its kit and values, while its prompt presets follow the model and the settings', async () => {
    const host = await kitted(layered)
    const session = await host.create('one')
    expect(host.promptPresetsOf(session)).toEqual(['notes', 'matched'])
    session.agent.session.append('turn/start', { turn: 1 })
    session.agent.model.select(pick('large'))
    await host.idle()
    // 模型层的替换高于用户层的套件。
    expect(host.promptPresetsOf(session)).toEqual(['style'])
    session.agent.model.select(pick('plain'))
    await host.idle()
    expect(host.promptPresetsOf(session)).toEqual(['notes', 'fallback'])
    expect(host.kitsOf(session)).toEqual(['default:writing'])
    expect(host.stateOf(session)).toEqual({ mode: 'chat', permission: ASK, model: pick('plain') })

    await host.save({ user: { permission: FULL }, providers: {} })
    expect(host.promptPresetsOf(session)).toEqual(['notes'])
    expect(host.stateOf(session).permission).toBe(ASK)
    await host.pickKit(session, 'coding')
    expect(host.promptPresetsOf(session)).toEqual(['style'])
    expect(host.stateOf(session)).toMatchObject({ permission: ASK, model: pick('plain') })
  })

  it('that opens again keeps its prompt presets until its model or a layer changes', async () => {
    const first = await kitted(layered)
    const session = await first.create('one')
    session.agent.session.append('turn/start', { turn: 1 })
    session.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await session.dispose()

    const second = await harness({ user: { kit: 'coding', permission: FULL, promptPresets: { mode: 'append', items: ['fallback'] } } }, { home: first.home, composed })
    const resumed = await second.resume('one')
    await second.idle()
    expect(second.promptPresetsOf(resumed)).toEqual(['notes', 'matched'])
    expect(second.stateOf(resumed)).toEqual({ mode: 'chat', permission: ASK, model: pick('small') })
    resumed.agent.model.select(pick('large'))
    await second.idle()
    expect(second.promptPresetsOf(resumed)).toEqual(['notes', 'fallback'])
    await second.save({ user: {} })
    expect(second.promptPresetsOf(resumed)).toEqual(['notes'])
    expect(second.kitsOf(resumed)).toEqual(['default:writing'])
  })
})

describe('the hand-over with scenario-kits', () => {
  it('uses the private default kit that scenario-kits stores, and returns the choice when the service stops', async () => {
    const host = await harness({ user: { kit: 'coding' } }, { composed: { ...composed, projectDefaults: { project: 'writing' } } })
    const layered = await host.create('one')
    expect(host.kitsOf(layered)).toEqual(['default:writing'])
    expect((await host.ctx.sessionDefaults.read()).settings.workspaces).toEqual({ project: { kit: 'writing' } })
    await host.live.entry.update({ disabled: true })
    const alone = await host.create('two')
    await vi.waitFor(() => {
      expect(host.kitsOf(alone)).toEqual(['default:writing'])
      expect(host.promptPresetsOf(alone)).toEqual(['notes', 'matched'])
    })
  })

  it('works without kits and prompt presets, and takes them over when they are composed later', async () => {
    const host = await harness({ user: { kit: 'coding', promptPresets: { mode: 'append', items: ['notes'] } } })
    const session = await host.create('one')
    expect(host.stateOf(session)).toEqual({ mode: 'agent', permission: ASK, model: pick('small') })
    expect((await host.ctx.sessionDefaults.read()).kits).toEqual({})
    await host.compose(composed)
    expect(host.stateOf(session)).toEqual({ mode: 'plan', permission: FULL, model: pick('large', 'high') })
    expect(host.kitsOf(session)).toEqual(['default:coding'])
    expect(host.promptPresetsOf(session)).toEqual(['style', 'notes'])
  })
})
