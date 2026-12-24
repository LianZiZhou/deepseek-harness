// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatElapsed } from '../src/client/Elapsed.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import type { RunningItem } from '../src/client/running-items.ts'
import { RunningNavCount, RunningNavIcon, type RunningNavCountProps } from '../src/client/RunningNav.tsx'
import { RunningPage, type RunningPageProps } from '../src/client/RunningPage.tsx'
import { sid } from './fixtures.client.ts'

const t = makeTranslate(en)
const NOW = Date.parse('2026-12-24T00:00:00Z')
const AGENT: RunningItem = { kind: 'agent', id: 'main', sessionId: sid('main'), name: 'Fix the build', facts: ['app'], waiting: true }
const COMMAND: RunningItem = {
  kind: 'command', id: 'j1', sessionId: sid('main'), name: 'Watch tests', owner: 'Fix the build', facts: ['vitest'], since: NOW - 65_000, foreground: true,
}

beforeEach(() => { vi.useFakeTimers({ now: NOW }) })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function page(initial: readonly RunningItem[], stop: (item: RunningItem) => Promise<boolean> = async () => true) {
  const items = createSnapshotStore(initial)
  const open = vi.fn()
  const stopped = vi.fn(stop)
  const props = { useItems: bindSnapshotSelector(items), open, stop: stopped, t }
  render(<RunningPage {...props as typeof props & RunningPageProps} />)
  return { items, open, stop: stopped }
}

describe('RunningPage', () => {
  it('groups the items by kind, opens a pressed row, and leaves out empty groups', () => {
    const { items, open } = page([AGENT, COMMAND])
    expect(screen.getAllByRole('list').map(list => list.getAttribute('aria-label'))).toEqual(['Agents', 'Commands'])
    expect(within(screen.getByRole('list', { name: 'Agents' })).getByText('Needs you')).toBeTruthy()
    const command = within(screen.getByRole('list', { name: 'Commands' }))
    expect(command.getByText('Foreground')).toBeTruthy()
    expect(command.getByText('1m 5s')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(command.getByText('1m 7s')).toBeTruthy()
    fireEvent.click(command.getByRole('button', { name: 'Watch tests' }))
    expect(open).toHaveBeenCalledWith(COMMAND)
    act(() => { items.set([]) })
    expect(screen.getByText('Nothing is running')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('shows a command no Session owns without actions, and marks an Agent terminal', () => {
    page([
      { kind: 'command', id: 'j2', name: 'shared', facts: [] },
      { kind: 'terminal', id: 't1', sessionId: sid('main'), name: 'server', facts: ['/work'], byAgent: true },
    ])
    const commands = within(screen.getByRole('list', { name: 'Commands' }))
    expect(commands.getByText('No session')).toBeTruthy()
    expect(commands.queryByRole('button')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Terminals' })).getByText('Agent')).toBeTruthy()
  })

  it('stops on the second press and shows stopping until the item ends or ten seconds pass', async () => {
    const { stop } = page([AGENT])
    fireEvent.click(screen.getByRole('button', { name: 'Stop Fix the build' }))
    expect(stop).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Click again to stop' })) })
    expect(stop).toHaveBeenCalledWith(AGENT)
    expect(screen.getByRole('status').textContent).toBe('Stopping')
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(screen.getByRole('button', { name: 'Stop Fix the build' })).toBeTruthy()
  })

  it('disarms when the pointer leaves, focus leaves, or time passes', () => {
    page([AGENT])
    const armed = () => screen.queryByRole('button', { name: 'Click again to stop' })
    const button = () => screen.getByRole('button', { name: /Stop|stop/u })
    fireEvent.click(button())
    fireEvent.pointerLeave(button())
    expect(armed()).toBeNull()
    fireEvent.click(button())
    fireEvent.blur(button())
    expect(armed()).toBeNull()
    fireEvent.click(button())
    expect(armed()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(armed()).toBeNull()
  })

  it('reports a refused or failed stop, and the Host\'s own stopping state', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { items, stop } = page([AGENT], async () => false)
    const pressTwice = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop Fix the build' }))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Click again to stop' })) })
    }
    await pressTwice()
    expect(screen.getByRole('button', { name: 'Could not stop' })).toBeTruthy()
    fireEvent.pointerLeave(screen.getByRole('button', { name: 'Could not stop' }))
    expect(screen.getByRole('button', { name: 'Could not stop' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(4_000) })
    stop.mockRejectedValueOnce(new Error('offline'))
    await pressTwice()
    expect(screen.getByRole('button', { name: 'Could not stop' })).toBeTruthy()
    expect(report).toHaveBeenCalledOnce()
    act(() => { items.set([{ ...COMMAND, stopping: true }]) })
    expect(screen.getByRole('status').textContent).toBe('Stopping')
  })
})

describe('the sidebar entry', () => {
  it('counts the items, at most 99 spelled out, and nothing at zero', () => {
    const items = createSnapshotStore<readonly RunningItem[]>([])
    const props = { useItems: bindSnapshotSelector(items), wide: false, active: false, t }
    const view = render(<RunningNavCount {...props as typeof props & RunningNavCountProps} />)
    expect(view.container.textContent).toBe('')
    act(() => { items.set([AGENT, COMMAND]) })
    expect(view.container.textContent).toBe('22 running')
    expect(view.container.querySelector('[data-wide]')).toBeNull()
    act(() => { items.set(Array.from({ length: 120 }, () => AGENT)) })
    view.rerender(<RunningNavCount {...{ ...props, wide: true } as typeof props & RunningNavCountProps} />)
    expect(view.container.querySelector('[data-wide] [aria-hidden="true"]')?.textContent).toBe('99+')
  })

  it('draws a decorative glyph at the requested size', () => {
    const view = render(<RunningNavIcon {...{ size: 18, active: false } as Parameters<typeof RunningNavIcon>[0]} />)
    expect(view.container.querySelector('svg')?.getAttribute('height')).toBe('18')
  })
})

it('formats durations in at most two units', () => {
  expect([-5, 59_000, 61_000, 3_720_000, 90_000_000].map(ms => formatElapsed(ms, t))).toEqual(['0s', '59s', '1m 1s', '1h 2m', '1d 1h'])
})

it('has every key in every language', () => {
  for (const dictionary of [en, ja, es, fr, de, ru, pt]) expect(Object.keys(dictionary)).toEqual(Object.keys(zh))
})
