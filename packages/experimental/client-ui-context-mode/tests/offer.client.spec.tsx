// @vitest-environment jsdom
/** The first-open offer above the composer: which directory it asks about, when it shows, and how it is answered. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SyncOffer } from '@deepseek-ai/dsh-context-mode/types'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { SyncOfferNotice, type SyncOfferNoticeProps } from '../src/client/SyncOfferNotice.tsx'

afterEach(cleanup)

const APP = '/work/app'

/** A Session's directory: where it was created, where it moved to, and the execution host it selected. */
interface Place {
  readonly cwd?: string
  readonly projected?: string
  readonly host?: { readonly id: string; readonly cwd: string }
}

function draw(place: Place = { cwd: APP }) {
  const offers = createSnapshotStore<Readonly<Record<string, SyncOffer>>>({})
  const navigation = createSnapshotStore(true)
  const checkOffer = vi.fn((_directory: string) => {})
  const openSyncSettings = vi.fn((_directory: string) => {})
  const dismissOffer = vi.fn((_directory: string) => {})
  const props = {
    t: makeTranslate(en), checkOffer, openSyncSettings, dismissOffer,
    useSession: (select: (session: { cwd: string | undefined }) => unknown) => select({ cwd: place.cwd }),
    useProjection: (key: string) => key === 'workingDirectoryHost' ? place.host : key === 'workingDirectory' ? place.projected : undefined,
    useContextModeOffers: bindSnapshotSelector(offers),
    useContextModeNavigation: bindSnapshotSelector(navigation),
  } as SyncOfferNoticeProps
  render(<SyncOfferNotice {...props} />)
  return { offers, navigation, checkOffer, openSyncSettings, dismissOffer }
}

const link = () => screen.queryByRole('button', { name: en.offerLink })

it('asks about the local directory and shows the offer only when the Host wants it and the plugin page can open', () => {
  const b = draw()
  expect(b.checkOffer).toHaveBeenCalledExactlyOnceWith(APP)
  expect(link()).toBeNull()
  act(() => { b.offers.set({ [APP]: { show: true, hasRecords: false } }) })
  expect(screen.getByRole('status').textContent).toContain(en.offerFound)
  expect(link()).not.toBeNull()
  act(() => { b.offers.set({ [APP]: { show: true, hasRecords: true } }) })
  expect(screen.getByRole('status').textContent).toContain(en.offerRecords)
  // Without the Plugins page the link has nowhere to go.
  act(() => { b.navigation.set(false) })
  expect(screen.queryByRole('status')).toBeNull()
  act(() => { b.navigation.set(true) })
  expect(link()).not.toBeNull()
  // Another directory's offer is not this Session's.
  act(() => { b.offers.set({ '/work/site': { show: true, hasRecords: true }, [APP]: { show: false, hasRecords: true } }) })
  expect(screen.queryByRole('status')).toBeNull()
  expect(b.checkOffer).toHaveBeenCalledOnce()
})

it('follows the directory the Session moved to and stays silent without a local directory', () => {
  const moved = draw({ cwd: APP, projected: '/work/moved' })
  expect(moved.checkOffer).toHaveBeenCalledExactlyOnceWith('/work/moved')
  act(() => { moved.offers.set({ [APP]: { show: true, hasRecords: true } }) })
  expect(link()).toBeNull()
  cleanup()
  // The shared directory syncs with directories of this machine only.
  const remote = draw({ cwd: APP, host: { id: 'build', cwd: '/remote/app' } })
  act(() => { remote.offers.set({ [APP]: { show: true, hasRecords: true }, '/remote/app': { show: true, hasRecords: true } }) })
  expect(remote.checkOffer).not.toHaveBeenCalled()
  expect(link()).toBeNull()
  cleanup()
  const nowhere = draw({})
  expect(nowhere.checkOffer).not.toHaveBeenCalled()
  expect(link()).toBeNull()
})

it('answers for its directory through the link or the dismiss control', () => {
  const b = draw()
  act(() => { b.offers.set({ [APP]: { show: true, hasRecords: true } }) })
  fireEvent.click(screen.getByRole('button', { name: en.offerLink }))
  expect(b.openSyncSettings).toHaveBeenCalledExactlyOnceWith(APP)
  expect(b.dismissOffer).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en.offerDismiss }))
  expect(b.dismissOffer).toHaveBeenCalledExactlyOnceWith(APP)
  expect(b.openSyncSettings).toHaveBeenCalledOnce()
})
