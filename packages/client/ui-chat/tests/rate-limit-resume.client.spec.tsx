// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RateLimitOffer, RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RateLimitResume } from '../src/client/chat/RateLimitResume.tsx'
import { en } from '../src/client/locale.ts'
import { saveRateLimitSettings } from '../src/client/rate-limit-write.ts'

afterEach(cleanup)

const provider = 'Example'
const model = 'team/Model:free'
const offer: RateLimitOffer = { id: 'fresh' as RateLimitOffer['id'], seq: 17, provider, model, enabled: false, resetAt: Date.UTC(2027, 3, 12, 1, 23, 45) }

const target = { provider, model }
const defaults: RateLimitSettings = { autoResumeEnabled: true, autoResume: [], rateLimitExceptions: [] }

async function click(element: HTMLElement) {
  await act(async () => { fireEvent.click(element) })
}

function fixture(preferences: Partial<RateLimitSettings> = {}) {
  const source = createSnapshotStore<RateLimitOffer | null>(offer)
  const settings = stubConfigForm<RateLimitSettings>()
  settings.publish({ status: 'ready', writable: true, revision: 1, value: { ...defaults, ...preferences } })
  const locale = createSnapshotStore<LocaleSnapshot>({ active: 'en', locales: [], revision: 0 })
  const setEnabled = vi.fn(async (_id: RateLimitOffer['id'], enabled: boolean) => {
    source.set({ ...offer, enabled })
    return true
  })
  const saveRules = vi.fn(async (previous: ConfigFormSnapshot<RateLimitSettings>, next: RateLimitSettings) => {
    const accepted = await saveRateLimitSettings(settings.scope, previous, next)
    if (accepted) settings.publish({ value: next, revision: previous.revision! + 1 })
    return accepted
  })
  const props = {
    ...allowAllAccess, sessionId: 'session' as SessionId, seq: offer.seq, t: makeTranslate(en),
    useOffer: bindSnapshotSelector(source), useResumeSettings: bindSnapshotSelector(settings.scope),
    useLocale: bindSnapshotSelector(locale), setEnabled, saveRules,
  }
  return { source, settings, props, setEnabled, saveRules }
}

describe('Rate limit resume', () => {
  it('subscribes only with both permissions and displays only the exact live offer', () => {
    const { source, props } = fixture()
    const subscribe = vi.spyOn(source, 'subscribe')
    const view = render(<RateLimitResume {...props} useAccess={action => action !== 'rateLimitResume/follow'} />)
    view.rerender(<RateLimitResume {...props} useAccess={action => action !== 'rateLimitResume/setEnabled'} />)
    expect(subscribe).not.toHaveBeenCalled()
    expect(view.container.childElementCount).toBe(0)
    view.rerender(<RateLimitResume {...props} seq={offer.seq + 1} />)
    expect(view.container.childElementCount).toBe(0)
    view.rerender(<RateLimitResume {...props} />)
    expect(view.getByRole('group', { name: `Provider: ${provider} · Model: ${model}` })).toBeDefined()
    expect(view.getByText(model)).toBeDefined()
    expect(view.getByText(provider)).toBeDefined()
    const time = view.container.querySelector('time')!
    expect(time.dateTime).toBe('2027-04-12T01:23:45.000Z')
    expect(time.textContent).toBe(new Date(offer.resetAt).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'long' }))
    act(() => { source.set(null) })
    expect(view.container.childElementCount).toBe(0)
  })

  it('keeps future scope independent of this attempt and preserves unrelated exact rules', async () => {
    const unrelated = [{ provider, model: 'team/Model' }, { provider, model: 'team/model:free' }, { provider: 'example' }]
    const exceptions = [{ provider, model: 'other', mode: 'off' as const }]
    const { props, saveRules, setEnabled, settings } = fixture({ autoResume: unrelated, rateLimitExceptions: exceptions })
    const view = render(<RateLimitResume {...props} />)
    const checkbox = view.getByRole('checkbox', { name: 'Resume automatically when the rate limit resets' })
    expect(view.queryByRole('radiogroup')).toBeNull()
    await click(checkbox)
    expect(setEnabled).toHaveBeenCalledWith(offer.id, true)
    expect(saveRules).not.toHaveBeenCalled()
    expect(view.getByRole('radio', { name: 'Just this time', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'This model' }))
    expect(settings.scope.getSnapshot().value?.autoResume).toEqual([...unrelated, target])
    await click(view.getByRole('radio', { name: 'This provider' }))
    const providerRules = [...unrelated, { provider }]
    expect(settings.scope.getSnapshot().value?.autoResume).toEqual(providerRules)
    await click(view.getByRole('radio', { name: 'This model' }))
    expect(settings.scope.getSnapshot().value?.autoResume).toEqual([...providerRules, target])
    expect(view.getByRole('radio', { name: 'This model', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'Just this time' }))
    expect(settings.scope.getSnapshot().value).toEqual({
      ...defaults, autoResume: providerRules, rateLimitExceptions: [...exceptions, { ...target, mode: 'ask' }],
    })
    expect(view.getByRole('radio', { name: 'Just this time', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'This provider' }))
    expect(settings.scope.getSnapshot().value).toEqual({ ...defaults, autoResume: providerRules, rateLimitExceptions: exceptions })
    expect(setEnabled).toHaveBeenCalledOnce()
    expect(view.getByRole('checkbox', { checked: true })).toBe(checkbox)
  })

  it('forgets the exact model without reverting to automatic provider authorization', async () => {
    const { props, source, saveRules, setEnabled, settings } = fixture({ autoResume: [target, { provider }] })
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} />)
    expect(view.getByRole('radio', { name: 'This model', checked: true })).toBeDefined()
    await click(view.getByRole('checkbox'))
    expect(setEnabled).toHaveBeenCalledWith(offer.id, false)
    expect(saveRules).not.toHaveBeenCalled()
    expect(view.queryByRole('radiogroup')).toBeNull()
    expect(view.getByText(/Your saved preference still applies/)).toBeDefined()
    await click(view.getByRole('button', { name: 'Forget this model' }))
    expect(view.queryByText(/Your saved preference still applies/)).toBeNull()
    expect(settings.scope.getSnapshot().value).toEqual({
      ...defaults, autoResume: [{ provider }], rateLimitExceptions: [{ ...target, mode: 'ask' }],
    })
    expect(setEnabled).toHaveBeenCalledOnce()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('forgets only the provider when this model inherited its grant', async () => {
    const other = [{ provider, model: 'other' }, { provider: 'another' }]
    const exceptions = [{ provider, model: 'excluded', mode: 'off' as const }]
    const { props, settings, setEnabled } = fixture({ autoResume: [{ provider }, ...other], rateLimitExceptions: exceptions })
    const view = render(<RateLimitResume {...props} />)
    await click(view.getByRole('button', { name: 'Forget this provider' }))
    expect(settings.scope.getSnapshot().value).toEqual({ ...defaults, autoResume: other, rateLimitExceptions: exceptions })
    expect(view.queryByRole('button')).toBeNull()
    expect(setEnabled).not.toHaveBeenCalled()
  })

  it.each([
    { scope: 'global switch', value: { ...defaults, autoResume: [target], autoResumeEnabled: false } },
    { scope: 'provider', value: { ...defaults, rateLimitExceptions: [{ provider, mode: 'off' as const }] } },
    { scope: 'exact model', value: { ...defaults, autoResume: [{ provider }], rateLimitExceptions: [{ ...target, mode: 'off' as const }] } },
  ])('hides a live offer when the $scope is turned off, even on a read-only client', ({ value }) => {
    const { props, settings, source } = fixture()
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} useRemoteAccess={() => false} />)
    expect(view.getByRole('checkbox', { checked: true })).toBeDefined()
    act(() => { settings.publish({ value }) })
    expect(view.queryByRole('group')).toBeNull()
  })

  it('keeps this attempt when selecting just once under an off provider, but inherits off after forgetting', async () => {
    const off = { provider, mode: 'off' as const }
    const { props, source, settings } = fixture({ autoResume: [target], rateLimitExceptions: [off] })
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} />)
    expect(view.getByRole('radio', { name: 'This model', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'Just this time' }))
    expect(settings.scope.getSnapshot().value).toEqual({ ...defaults, rateLimitExceptions: [off, { ...target, mode: 'ask' }] })
    expect(view.getByRole('radio', { name: 'Just this time', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'This model' }))
    await click(view.getByRole('checkbox'))
    await click(view.getByRole('button', { name: 'Forget this model' }))
    expect(settings.scope.getSnapshot().value).toEqual({ ...defaults, rateLimitExceptions: [off] })
    expect(view.queryByRole('checkbox')).toBeNull()
  })

  it('shows the latest preference when another editor wins the revision race', async () => {
    const { props, source, settings } = fixture()
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} />)
    const latest = { ...defaults, autoResume: [{ provider }] }
    settings.mutate.mockImplementationOnce(async () => {
      settings.publish({ revision: 2, value: latest })
      return false
    })
    await click(view.getByRole('radio', { name: 'This model' }))
    expect(settings.mutate.mock.lastCall?.[1]).toBe(1)
    expect(settings.scope.getSnapshot().value).toBe(latest)
    expect(view.getByRole('alert').textContent).toMatch(/saved preference/)
    expect(view.getByRole('radio', { name: 'This provider', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'Just this time' }))
    expect(settings.mutate.mock.lastCall?.[1]).toBe(2)
    expect(settings.scope.getSnapshot().value).toEqual({ ...latest, rateLimitExceptions: [{ ...target, mode: 'ask' }] })
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('keeps keyboard navigation on the accepted scope while saving and ignores duplicate changes', async () => {
    const { props, source, saveRules, settings } = fixture()
    source.set({ ...offer, enabled: true })
    const pending = Promise.withResolvers<boolean>()
    settings.mutate.mockReturnValueOnce(pending.promise)
    const view = render(<RateLimitResume {...props} />)
    const once = view.getByRole('radio', { name: 'Just this time' })
    once.focus()
    fireEvent.keyDown(once, { key: 'ArrowRight' })
    fireEvent.keyDown(once, { key: 'End' })
    expect(saveRules).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(once)
    await act(async () => {
      pending.resolve(true)
      await pending.promise
    })
    expect(document.activeElement).toBe(view.getByRole('radio', { name: 'This model', checked: true }))
  })

  it('keeps the live checkbox when preference writes are unavailable', () => {
    const { props, source, settings } = fixture()
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} useRemoteAccess={() => false} />)
    expect(view.queryByRole('radiogroup')).toBeNull()
    act(() => { settings.publish({ writable: false }) })
    view.rerender(<RateLimitResume {...props} />)
    expect(view.queryByRole('radiogroup')).toBeNull()
    act(() => { settings.publish({ status: 'unavailable', value: undefined }) })
    expect(view.getByRole('checkbox', { checked: true })).toBeDefined()
  })

  it('shows refused and uncertain writes without marking unconfirmed changes as accepted', async () => {
    const { props, saveRules, setEnabled } = fixture()
    setEnabled.mockResolvedValueOnce(false)
    saveRules.mockRejectedValueOnce(new Error('offline'))
    const view = render(<RateLimitResume {...props} />)
    await act(async () => { fireEvent.click(view.getByRole('checkbox')) })
    expect(view.getByRole('alert').textContent).toMatch(/automatic resume/)
    expect(view.getByRole('checkbox', { checked: false })).toBeDefined()
    await act(async () => { fireEvent.click(view.getByRole('checkbox')) })
    expect(view.queryByRole('alert')).toBeNull()
    const modelChoice = view.getByRole('radio', { name: 'This model' })
    modelChoice.focus()
    await act(async () => { fireEvent.click(modelChoice) })
    expect(view.getByRole('alert').textContent).toMatch(/saved preference/)
    expect(document.activeElement).toBe(view.getByRole('radio', { name: 'Just this time', checked: true }))
  })
})
