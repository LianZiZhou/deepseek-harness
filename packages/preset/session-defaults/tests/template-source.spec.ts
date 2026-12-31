/** 会话的提示词预设何时有答案，以及何时通知 prompt-presets 重新解析。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { KitLink } from '../src/kit-link.ts'
import { DEFAULT_ORDER } from '../src/resolve.ts'
import { TemplateSource } from '../src/template-source.ts'
import type { SessionPlace } from '../src/template-source.ts'

const small = { provider: 'acme', model: 'small' }
const large = { provider: 'acme', model: 'large' }
const style = { mode: 'append', templates: ['style'] } as const
const expansion = { chain: ['coding'], promptTemplates: ['style'] }

/** 一个会话和它的提示词预设来源；`refreshed` 记录通知的次数。 */
function setup(options: { started?: boolean; current?: typeof small; chosen?: boolean } = {}) {
  const session = {} as Session
  const agent = { session, model: { current: () => options.current ?? small } } as Agent
  let refreshed = 0
  const source = new TemplateSource(
    () => options.chosen === undefined ? { kit: null, expansion: null, chosen: false } : { kit: 'coding', expansion, chosen: options.chosen },
    () => options.started !== true,
    () => {
      refreshed += 1
      return Promise.resolve()
    },
  )
  const place: SessionPlace = {
    unusableKits: [],
    situation: {
      place: {},
      data: {
        settings: { order: DEFAULT_ORDER, user: { promptPresets: { mode: 'append', items: ['notes'] } }, groups: {}, workspaces: {}, providers: {} },
        baseline: { permission: 'ask', model: small }, kits: {}, sharedKits: {},
      },
    },
  }
  return { session, agent, source, place, refreshes: () => refreshed }
}

describe('the prompt presets of a session', () => {
  it('are not known until the session is placed for the model it has', async () => {
    const { session, agent, source, place, refreshes } = setup()
    expect(source.read(session, small)).toBe('pending')
    // 解析期间用户换了模型：这个答案已经过时，等下一次解析。
    await source.place(agent, { ...place, blank: { route: large, templates: style } })
    expect([source.read(session, small), refreshes()]).toEqual(['pending', 0])
    await source.place(agent, { ...place, blank: { route: small, templates: style } })
    expect([source.read(session, small), refreshes()]).toEqual([style, 1])
    expect(source.read(session, large)).toBe('pending')
    await source.giveUp(session)
    expect(refreshes()).toBe(2)
    await source.giveUp(session)
    expect([source.read(session, small), refreshes()]).toEqual([style, 2])
  })

  it('come from no layer when the defaults cannot be worked out', async () => {
    const { session, source, refreshes } = setup()
    await source.giveUp(session)
    expect([source.read(session, small), refreshes()]).toEqual([undefined, 0])
  })

  it('follow the layers of a new model once the session has started', async () => {
    const { session, agent, source, place } = setup({ started: true })
    await source.place(agent, place)
    expect(source.read(session, large)).toEqual({ mode: 'append', templates: ['notes'] })
  })

  it('rank a kit that no layer selects above every layer, once the session has started', async () => {
    for (const chosen of [true, false]) {
      const { session, agent, source, place } = setup({ started: true, chosen })
      await source.place(agent, place)
      expect(source.read(session, undefined)).toEqual({ mode: 'append', templates: ['notes', 'style'] })
    }
  })
})

describe('without scenario kits', () => {
  it('no kit is stored, recorded, or refused', async () => {
    const kits = new KitLink(() => {})
    expect([kits.expansions(), kits.capabilityLayer(expansion), await kits.problemOf(expansion, undefined)]).toEqual([{}, {}, undefined])
    expect(await kits.inspect(expansion, undefined)).toEqual({ expansion, missing: [] })
  })
})
