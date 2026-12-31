/** 单个会话跟随规则中，服务的测试难以构造的情况。 */
import { describe, expect, it } from 'vitest'
import { followChoice, followModel, ownRoute, type ModelState, type ModelTarget } from '../src/settle.ts'
import { pick } from './harness.ts'

const small = { provider: 'acme', model: 'small' }
const state = (patch: Partial<ModelState>): ModelState => ({ current: pick('small'), recorded: false, applied: {}, baseline: { model: small }, ...patch })
const target = (patch: Partial<ModelTarget>): ModelTarget => ({ route: small, routeGiven: false, effort: undefined, effortGiven: false, defaultEffort: 'low', ...patch })

describe('the mode of a blank session', () => {
  it('stays as it was given once neither the layers nor the deployment name one', () => {
    expect(followChoice({ target: undefined, given: false, current: 'chat', previous: 'chat', initial: undefined })).toEqual({ applied: 'chat' })
  })
})

describe('the model of a blank session', () => {
  it('is chosen by the layers when the session has none', () => {
    const empty = state({ current: undefined })
    expect(ownRoute(empty)).toBeUndefined()
    expect(followModel(empty, target({ routeGiven: true }))).toEqual({ applied: { model: small }, write: pick('small') })
  })

  it('keeps the default effort of the default model when a layer pins that model', () => {
    const followed = followModel(
      state({ current: pick('small', 'high'), baseline: { model: small, reasoningEffort: 'high' } }),
      target({ routeGiven: true, effort: 'high' }),
    )
    expect(followed).toEqual({ applied: { model: small, reasoningEffort: { ...small, effort: 'high' } }, write: pick('small', 'high') })
  })

  it('returns to the ordinary effort once no layer sets it', () => {
    const applied = { model: small, reasoningEffort: { ...small, effort: 'high' } }
    expect(followModel(state({ current: pick('small', 'high'), recorded: true, applied }), target({}))).toEqual({ applied: { model: small }, write: pick('small') })
  })

  it('takes the effort of a layer while the model stays the choice of the user', () => {
    const chosen = state({ current: pick('large'), recorded: true })
    const large = { provider: 'acme', model: 'large' }
    expect(followModel(chosen, target({ route: large, effort: 'high', effortGiven: true })))
      .toEqual({ applied: { reasoningEffort: { ...large, effort: 'high' } }, write: pick('large', 'high') })
  })

  it('keeps an effort the user chose, whatever the layers say', () => {
    const applied = { model: small }
    expect(followModel(state({ current: pick('small', 'max'), recorded: true, applied }), target({ effort: 'high', effortGiven: true }))).toEqual({ applied: { model: small } })
  })
})
