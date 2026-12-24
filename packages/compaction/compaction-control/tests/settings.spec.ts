/** What stored settings mean, and which values a write refuses. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { DEFAULT_COMPACTION_GUIDANCE } from '@deepseek-ai/dsh-compaction'
import { ENTRY, harness } from './harness.ts'

describe('the summary preference', () => {
  it('makes no choice until the user makes one', async () => {
    const { control } = await harness()
    expect(control.summary()).toEqual({ fallback: true })
  })

  it('names the chosen model, its effort, and the user\'s guidance', async () => {
    const { ctx, control } = await harness()
    await ctx.settings.update(ENTRY, {
      summaryProvider: 'openrouter', summaryModel: 'vendor/model:free', summaryEffort: 'low', summaryFallback: false,
      prompt: '  Keep file paths.\n',
    })
    expect(control.summary()).toEqual({
      route: { provider: 'openrouter', model: 'vendor/model:free', reasoningEffort: 'low' },
      fallback: false,
      guidance: 'Keep file paths.',
    })
  })

  it.each([
    ['blank text', ' \n'],
    ['the shipped guidance', `${DEFAULT_COMPACTION_GUIDANCE}\n`],
  ])('keeps the shipped prompt for %s', async (_name, prompt) => {
    const { control } = await harness({ prompt, summaryProvider: 'a', summaryModel: 'b' })
    expect(control.summary()).toEqual({ route: { provider: 'a', model: 'b' }, fallback: true })
  })
})

describe('the balance', () => {
  it('starts at the shipped choices and follows every edit', async () => {
    const { ctx, control } = await harness()
    expect(control.balance()).toEqual({ keepRecent: 'standard', keepUserMessages: 'standard', background: true, trimToolResults: true })
    const choices = { keepRecent: 'none', keepUserMessages: 'more', background: false, trimToolResults: false }
    await ctx.settings.update(ENTRY, choices)
    expect(control.balance()).toEqual(choices)
  })

  it.each([{ keepRecent: 'more' }, { keepUserMessages: 'none' }])('refuses %j, an amount that this part does not offer', async (edit) => {
    const { ctx, control } = await harness()
    await expect(ctx.settings.update(ENTRY, edit)).rejects.toThrow()
    expect(control.balance()).toMatchObject({ keepRecent: 'standard', keepUserMessages: 'standard' })
  })
})

describe('the compact-at size', () => {
  it('prefers the model over its provider and the provider over the global size', async () => {
    const { control } = await harness({
      compactAt: '80%',
      providers: { openai: { compactAt: '272k', models: { 'gpt-x': '200000', 'gpt-y': '' } }, google: { models: { gemini: '50%' } } },
    })
    const at = (provider: string, model: string) => control.compactAt({ provider, model })
    expect(at('openai', 'gpt-x')).toEqual({ kind: 'tokens', tokens: 200_000 })
    expect(at('openai', 'gpt-y')).toEqual({ kind: 'tokens', tokens: 272_000 })
    expect(at('openai', 'other')).toEqual({ kind: 'tokens', tokens: 272_000 })
    expect(at('google', 'gemini')).toEqual({ kind: 'percent', percent: 50 })
    expect(at('google', 'other')).toEqual({ kind: 'percent', percent: 80 })
    expect(at('unlisted', 'other')).toEqual({ kind: 'percent', percent: 80 })
  })

  it('makes no choice without a matching entry', async () => {
    const { control } = await harness({ providers: { openai: { compactAt: '' } } })
    expect(control.compactAt({ provider: 'openai', model: 'x' })).toBeUndefined()
    // Ids that name inherited members of a plain object are ordinary ids.
    expect(control.compactAt({ provider: 'constructor', model: 'toString' })).toBeUndefined()
  })

  it('keeps ids with separators whole through path edits', async () => {
    const { ctx, control, stored } = await harness()
    const provider = 'my.gateway:8080/v1'
    const model = 'vendor/model.v1:free'
    await ctx.settings.mutate(ENTRY, [
      { op: 'set', path: ['providers', provider, 'compactAt'], value: '100k' },
      { op: 'set', path: ['providers', provider, 'models', model], value: '60%' },
      { op: 'set', path: ['providers', provider, 'models', '1'], value: '20k' },
    ])
    expect(control.compactAt({ provider, model })).toEqual({ kind: 'percent', percent: 60 })
    expect(control.compactAt({ provider, model: '1' })).toEqual({ kind: 'tokens', tokens: 20_000 })
    expect(control.compactAt({ provider, model: 'vendor/model' })).toEqual({ kind: 'tokens', tokens: 100_000 })
    expect(stored()).toContain(model)

    await ctx.settings.mutate(ENTRY, [{ op: 'unset', path: ['providers', provider, 'models', model] }])
    expect(control.compactAt({ provider, model })).toEqual({ kind: 'tokens', tokens: 100_000 })
    await ctx.settings.mutate(ENTRY, [{ op: 'unset', path: ['providers', provider] }])
    expect(control.compactAt({ provider, model })).toBeUndefined()
  })
})

describe('values the service cannot apply', () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ['a global size without a unit it knows', { compactAt: '272x' }, 'compactAt is "272x", which is not a compact-at size.'],
    ['a size below the smallest', { compactAt: '9k' }, 'compactAt is "9k"'],
    ['a provider size', { providers: { 'a.b': { compactAt: '120%' } } }, 'providers["a.b"].compactAt is "120%"'],
    ['a model size', { providers: { a: { models: { 'm/1': 'soon' } } } }, 'providers["a"].models["m/1"] is "soon"'],
    ['a provider without a model', { summaryProvider: 'openai' }, 'summaryProvider is set but summaryModel is empty.'],
    ['a model without a provider', { summaryModel: 'gpt-x' }, 'summaryModel is set but summaryProvider is empty.'],
    ['a prompt over the limit', { prompt: 'x'.repeat(11) }, 'prompt has 11 characters; the limit is 10.'],
    ['a display it does not know', { display: 'fireworks' }, 'fireworks'],
  ]

  it.each(cases)('refuses to store %s', async (_name, patch, message) => {
    const { ctx, control, stored } = await harness({ maxPromptLength: 10, compactAt: '50%' })
    const before = stored()
    await expect(ctx.settings.update(ENTRY, patch)).rejects.toThrow(message)
    expect(stored()).toBe(before)
    expect(control.summary()).toEqual({ fallback: true })
    expect(control.compactAt({ provider: 'a', model: 'm/1' })).toEqual({ kind: 'percent', percent: 50 })
  })

  it.each(cases)('does not start from a file with %s, and says why', async (_name, patch, message) => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    onTestFinished(() => { written.mockRestore() })
    const { active, ctx } = await harness({ maxPromptLength: 10, ...patch })
    expect(active()).toBe(false)
    // Compaction backends read the service as optional, so they then use their own configuration.
    expect(ctx.get('compactionControl')).toBeUndefined()
    expect(written.mock.calls.join('\n')).toContain(message)
  })

  it('leaves the configuration of other plugins to them', async () => {
    const { ctx } = await harness()
    await ctx.plugin({ name: 'other', apply(_ctx: Context, _config: { compactAt: string }) {} }, { compactAt: 'never' }).await()
    expect(ctx.settings.describe().map(form => [form.ns, form.autoGenerate])).toEqual([[ENTRY, false]])
  })
})
