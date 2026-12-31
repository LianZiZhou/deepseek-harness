// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { allowAllAccess, bindSnapshotSelector, makeTranslate, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { RateLimitOffer, RateLimitRule } from '@deepseek-ai/dsh-command-continue/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RateLimitResume } from '../src/client/chat/RateLimitResume.tsx'
import { en } from '../src/client/locale.ts'

afterEach(cleanup)

const provider = 'Example'
const model = 'team/Model:free'
const offer: RateLimitOffer = { id: 'fresh' as RateLimitOffer['id'], seq: 17, provider, model, enabled: false, resetAt: Date.UTC(2027, 3, 12, 1, 23, 45) }

function fixture(rules: RateLimitRule[] = []) {
  const source = createSnapshotStore<RateLimitOffer | null>(offer)
  const settings = stubConfigForm<{ autoResume: RateLimitRule[] }>()
  settings.publish({ status: 'ready', writable: true, value: { autoResume: rules } })
  const locale = createSnapshotStore<LocaleSnapshot>({ active: 'en', locales: [], revision: 0 })
  const setEnabled = vi.fn(async (_id: RateLimitOffer['id'], enabled: boolean) => {
    source.set({ ...offer, enabled })
    return true
  })
  const saveRules = vi.fn(async (_previous: RateLimitRule[], next: RateLimitRule[]) => {
    settings.publish({ value: { autoResume: next } })
    return true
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
    expect(view.getByText(`Provider: ${provider} · Model: ${model}`)).toBeDefined()
    const time = view.container.querySelector('time')!
    expect(time.dateTime).toBe('2027-04-12T01:23:45.000Z')
    expect(time.textContent).toBe(new Date(offer.resetAt).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'long' }))
    act(() => { source.set(null) })
    expect(view.container.childElementCount).toBe(0)
  })

  it('keeps future scope independent of this attempt and preserves unrelated exact rules', async () => {
    const unrelated = [{ provider, model: 'team/Model' }, { provider, model: 'team/model:free' }, { provider: 'example' }]
    const { props, saveRules, setEnabled } = fixture(unrelated)
    const view = render(<RateLimitResume {...props} />)
    const checkbox = view.getByRole('checkbox', { name: 'Resume automatically when the rate limit resets' })
    expect(view.queryByRole('radiogroup')).toBeNull()
    const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element) }) }
    await click(checkbox)
    expect(setEnabled).toHaveBeenCalledWith(offer.id, true)
    expect(saveRules).not.toHaveBeenCalled()
    expect(view.getByRole('radio', { name: 'Just this time', checked: true })).toBeDefined()
    await click(view.getByRole('radio', { name: 'This model' }))
    expect(saveRules.mock.lastCall?.[1]).toEqual([...unrelated, { provider, model }])
    await click(view.getByRole('radio', { name: 'This provider' }))
    expect(saveRules.mock.lastCall?.[1]).toEqual([...unrelated, { provider }])
    await click(view.getByRole('radio', { name: 'This model' }))
    expect(saveRules.mock.lastCall?.[1]).toEqual([...unrelated, { provider, model }])
    await click(view.getByRole('radio', { name: 'Just this time' }))
    expect(saveRules.mock.lastCall?.[1]).toEqual(unrelated)
    expect(setEnabled).toHaveBeenCalledOnce()
    expect(view.getByRole('checkbox', { checked: true })).toBe(checkbox)
  })

  it('cancels this attempt without changing preferences and can forget overlapping grants without re-enabling', async () => {
    const { props, source, saveRules, setEnabled } = fixture([{ provider, model }, { provider }])
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} />)
    expect(view.getByRole('radio', { name: 'This provider', checked: true })).toBeDefined()
    await act(async () => { fireEvent.click(view.getByRole('checkbox')) })
    expect(setEnabled).toHaveBeenCalledWith(offer.id, false)
    expect(saveRules).not.toHaveBeenCalled()
    expect(view.queryByRole('radiogroup')).toBeNull()
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Forget this provider' })) })
    expect(saveRules.mock.lastCall?.[1]).toEqual([])
    expect(setEnabled).toHaveBeenCalledOnce()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('keeps the live checkbox when preference writes are unavailable', () => {
    const { props, source, settings } = fixture()
    source.set({ ...offer, enabled: true })
    const view = render(<RateLimitResume {...props} useRemoteAccess={() => false} />)
    expect(view.queryByRole('radiogroup')).toBeNull()
    act(() => { settings.publish({ writable: false }) })
    view.rerender(<RateLimitResume {...props} />)
    expect(view.queryByRole('radiogroup')).toBeNull()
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
    await act(async () => { fireEvent.click(view.getByRole('radio', { name: 'This provider' })) })
    expect(view.getByRole('alert').textContent).toMatch(/saved preference/)
    expect(view.getByRole('radio', { name: 'Just this time', checked: true })).toBeDefined()
  })
})
