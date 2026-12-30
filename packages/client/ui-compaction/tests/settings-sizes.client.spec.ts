/** Reading, labeling, resolving, and storing compact-at sizes. */

import { describe, expect, it } from 'vitest'
import {
  effectiveSize, isBlank, isLargeWindow, offeredSizes, ownSizes, presetOf, sameSize, sizeAt, sizeLabel, sizeWrite, stageSizes, tokenLabel,
  withSizeEdit, type ProviderSizes,
} from '../src/client/settings/sizes.ts'
import { LARGE, MEDIUM, MINI, SMALL, TINY, UNKNOWN } from './settings-harness.client.ts'

describe('size labels', () => {
  it('shortens token counts without rounding up to 1000K', () => {
    expect([512, 1_000, 272_000, 999_499, 999_500, 1_050_000].map(tokenLabel)).toEqual(['512', '1K', '272K', '999K', '1M', '1.05M'])
  })

  it('spells a stored size and leaves other text as it is', () => {
    expect(['272k', '272000', ' 80 % ', 'soon', ''].map(sizeLabel)).toEqual(['272K', '272K', '80%', 'soon', ''])
  })

  it('recognizes an offered choice in another spelling', () => {
    expect(['272k', '272000', '0.272m', '80%', '80.0 %'].map(presetOf)).toEqual(['272k', '272k', '272k', '80%', '80%'])
    expect(['256000', '0.4m', '800k'].map(presetOf)).toEqual(['256k', '400k', '800k'])
    expect(['', '9k', '300k', '55%', 'soon'].map(presetOf)).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('compares sizes by what they mean, and tells a share from a token count', () => {
    expect([['400k', '400000'], ['80%', '80.0 %'], ['400k', '256k'], ['80%', '80k'], ['', ''], ['soon', 'soon']].map(([a, b]) => sameSize(a!, b!)))
      .toEqual([true, true, false, false, false, false])
  })

  it('offers the long-context sizes from a 1M window on, and always the size in use', () => {
    expect(offeredSizes(false, undefined)).toEqual(['128k', '200k', '272k'])
    expect(offeredSizes(true, undefined)).toEqual(['128k', '200k', '256k', '272k', '400k', '800k'])
    expect(offeredSizes(false, '400k')).toEqual(['128k', '200k', '272k', '400k'])
    expect(isLargeWindow(LARGE)).toBe(true)
    expect([{ ...LARGE, contextWindow: 999_999 }, MINI, UNKNOWN, undefined].some(isLargeWindow)).toBe(false)
  })

  it('treats absent and blank values as no choice', () => {
    expect([undefined, '', '  ', '1m'].map(isBlank)).toEqual([true, true, true, false])
  })
})

describe('effectiveSize', () => {
  it('takes the model, then the provider, then the global size, then the shipped policy', () => {
    const choices = { model: '100k', provider: '200k', global: '50%' }
    expect(effectiveSize(MINI, choices)).toEqual({ kind: 'at', tokens: 100_000, level: 'model' })
    expect(effectiveSize(MINI, { ...choices, model: '' })).toEqual({ kind: 'at', tokens: 200_000, level: 'provider' })
    expect(effectiveSize(MINI, { global: '50%' })).toEqual({ kind: 'at', tokens: 200_000, level: 'global' })
    expect(effectiveSize(MINI, {})).toEqual({ kind: 'at', tokens: 256_000, level: 'default' })
  })

  it('skips a size it cannot read', () => {
    expect(effectiveSize(LARGE, { model: 'soon', provider: '272k' })).toEqual({ kind: 'at', tokens: 272_000, level: 'provider' })
  })

  it('lowers a size the model cannot hold and says what was chosen', () => {
    expect(effectiveSize(MINI, { model: '390k' })).toEqual({ kind: 'at', tokens: 361_770, level: 'model', loweredFrom: 390_000 })
    expect(effectiveSize(MINI, { global: '95%' })).toEqual({ kind: 'at', tokens: 361_770, level: 'global', loweredFrom: 380_000 })
  })

  it('raises a percentage below the smallest size, as the Host does', () => {
    expect(effectiveSize(MEDIUM, { global: '5%' })).toEqual({ kind: 'at', tokens: 10_000, level: 'global' })
  })

  it('says when a model does not compact by size', () => {
    expect(effectiveSize(SMALL, {})).toEqual({ kind: 'never' })
    expect(effectiveSize(SMALL, { provider: '30k' })).toEqual({ kind: 'at', tokens: 9_654, level: 'provider', loweredFrom: 30_000 })
    expect(effectiveSize(TINY, { provider: '40k' })).toEqual({ kind: 'never' })
    expect(effectiveSize(UNKNOWN, { model: '40k' })).toEqual({ kind: 'unknown' })
  })
})

describe('stored sizes', () => {
  const providers = { openai: { compactAt: '200k', models: { 'gpt/5.6:beta': '80%', blank: '' } }, blank: { compactAt: '' } }

  it('reads own members only', () => {
    expect(sizeAt(providers, 'openai')).toBe('200k')
    expect(sizeAt(providers, 'openai', 'gpt/5.6:beta')).toBe('80%')
    expect(sizeAt(providers, 'openai', 'constructor')).toBe('')
    expect(sizeAt(providers, 'constructor')).toBe('')
    expect(sizeAt({ openai: {} }, 'openai', 'x')).toBe('')
  })

  it('lists a provider before its models and leaves blank sizes out', () => {
    expect(ownSizes(providers)).toEqual([
      { provider: 'openai', value: '200k' }, { provider: 'openai', model: 'gpt/5.6:beta', value: '80%' },
    ])
  })

})

describe('unsaved size changes', () => {
  it('keeps one change for each size, in the order they were first made', () => {
    const stored = { openai: { compactAt: '1m', models: { a: '1m' } } }
    let edits = withSizeEdit([], stored, { provider: 'openai', value: '2m' })
    edits = withSizeEdit(edits, stored, { provider: 'openai', model: 'a', value: '' })
    edits = withSizeEdit(edits, stored, { provider: 'openai', value: '3m' })
    expect(edits).toEqual([{ provider: 'openai', value: '3m' }, { provider: 'openai', model: 'a', value: '' }])
    expect(withSizeEdit(edits, stored, { provider: 'openai', value: '1m' })).toEqual([{ provider: 'openai', model: 'a', value: '' }])
  })

  it('lays each change over what the one before it leaves', () => {
    const stored: ProviderSizes = { a: { compactAt: '1m' }, b: { models: { x: '1m', constructor: '2m' } } }
    const staged = stageSizes(stored, {}, [
      { provider: 'a', value: '' }, { provider: 'b', model: 'x', value: '3m' }, { provider: 'constructor', model: 'y', value: '4m' },
      { provider: 'b', model: 'constructor', value: '' }, { provider: 'b', model: 'x', value: '' },
    ])
    expect(staged.providers).toEqual({ constructor: { models: { y: '4m' } } })
    expect(staged.members.flatMap(member => member.ops)).toEqual([
      { op: 'unset', path: ['providers', 'a'] }, { op: 'set', path: ['providers', 'b', 'models', 'x'], value: '3m' },
      { op: 'set', path: ['providers', 'constructor', 'models', 'y'], value: '4m' },
      { op: 'unset', path: ['providers', 'b', 'models', 'constructor'] }, { op: 'unset', path: ['providers', 'b'] },
    ])
    expect(stored).toEqual({ a: { compactAt: '1m' }, b: { models: { x: '1m', constructor: '2m' } } })
  })

  it('leaves no sizes after the last one is cleared, and names the size of every change', () => {
    expect(stageSizes({ a: { compactAt: '1m' } }, {}, [{ provider: 'a', value: '' }])).toEqual({
      providers: {}, members: [{ path: ['providers', 'a', 'compactAt'], ops: [{ op: 'unset', path: ['providers'] }] }],
    })
    expect(stageSizes({}, {}, [{ provider: 'a', value: '' }])).toEqual({ providers: {}, members: [{ path: ['providers', 'a', 'compactAt'], ops: [] }] })
  })

  it('counts a cleared deployment size as filled, so a later removal does not bring it back', () => {
    const stored = { a: { compactAt: '1m' }, b: { compactAt: '2m' } }
    const { members } = stageSizes(stored, { providers: { a: { compactAt: '1m' } } }, [{ provider: 'a', value: '' }, { provider: 'b', value: '' }])
    expect(members.flatMap(member => member.ops)).toEqual([
      { op: 'set', path: ['providers', 'a', 'compactAt'], value: '' }, { op: 'unset', path: ['providers', 'b'] },
    ])
  })
})

describe('sizeWrite', () => {
  it('writes the one path of the size, with the model id as one element', () => {
    expect(sizeWrite({ providers: {} }, {}, 'openai', undefined, '272k')).toEqual([{ op: 'set', path: ['providers', 'openai', 'compactAt'], value: '272k' }])
    expect(sizeWrite({ providers: {} }, {}, 'openai', 'gpt/5.6:beta', '80%'))
      .toEqual([{ op: 'set', path: ['providers', 'openai', 'models', 'gpt/5.6:beta'], value: '80%' }])
  })

  it('writes nothing for the stored size', () => {
    expect(sizeWrite({ providers: { openai: { compactAt: '1m' } } }, {}, 'openai', undefined, '1m')).toEqual([])
    expect(sizeWrite({ providers: {} }, {}, 'openai', 'a', '')).toEqual([])
  })

  it('removes the outermost object that the cleared size filled alone', () => {
    const clear = (providers: ProviderSizes, model?: string) => sizeWrite({ providers }, {}, 'openai', model, '')
    expect(clear({ openai: { models: { a: '1m' } } }, 'a')).toEqual([{ op: 'unset', path: ['providers'] }])
    expect(clear({ openai: { models: { a: '1m' } }, other: { compactAt: '1m' } }, 'a')).toEqual([{ op: 'unset', path: ['providers', 'openai'] }])
    expect(clear({ openai: { compactAt: '1m', models: { a: '1m' } } }, 'a')).toEqual([{ op: 'unset', path: ['providers', 'openai', 'models'] }])
    expect(clear({ openai: { models: { a: '1m', b: '1m' } } }, 'a')).toEqual([{ op: 'unset', path: ['providers', 'openai', 'models', 'a'] }])
    expect(clear({ openai: { compactAt: '1m', models: { a: '1m' } } })).toEqual([{ op: 'unset', path: ['providers', 'openai', 'compactAt'] }])
  })

  it('stores no choice over a size the deployment sets', () => {
    const providers = { openai: { compactAt: '1m' } }
    expect(sizeWrite({ providers }, { providers }, 'openai', undefined, '')).toEqual([{ op: 'set', path: ['providers', 'openai', 'compactAt'], value: '' }])
  })
})
