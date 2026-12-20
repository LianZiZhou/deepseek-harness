// @vitest-environment jsdom
/** The status section draws only on the enabled bundle's page and runs each folder action with confirmation. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, expect, it, vi } from 'vitest'
import { ContextModeStatus, type ContextModeStatusProps, type StatusView } from '../src/client/ContextModeStatus.tsx'
import { en } from '../src/client/locales.ts'
import type { ContextModeStatus as ContextModeStatusValue } from '@deepseek-ai/dsh-context-mode/types'

afterEach(cleanup)

const BUNDLE = '@deepseek-ai/dsh-context-mode-bundle'
const STATUS: ContextModeStatusValue = {
  version: '2.2.22',
  storageDir: '/data/context-mode',
  workspaces: [{ directory: '/work/app', replaced: 3, originalBytes: 10_240, pointerBytes: 240, updatedAt: 1 }],
}
const READY: StatusView = { phase: 'ready', status: STATUS }

function draw(view: StatusView, name = BUNDLE, enabled = true) {
  const state = createSnapshotStore(view)
  const refresh = vi.fn()
  const report = vi.fn(async (_directory: string, kind: string) => `report ${kind}`)
  const purge = vi.fn(async (_directory: string) => {})
  const props = {
    // The section reads only the subject's kind, package name, and enabled flag.
    subject: { kind: 'bundle', pkg: { name, enabled } } as never,
    bundle: BUNDLE, t: makeTranslate(en), refresh, report, purge, useContextModeStatus: bindSnapshotSelector(state),
  } as ContextModeStatusProps
  render(<ContextModeStatus {...props} />)
  return { refresh, report, purge }
}

it('renders nothing on another page or while the bundle is off', () => {
  const other = draw(READY, '@fixture/bundle')
  const off = draw(READY, BUNDLE, false)
  expect(screen.queryByRole('region')).toBeNull()
  expect(other.refresh).not.toHaveBeenCalled()
  expect(off.refresh).not.toHaveBeenCalled()
})

it('reads the status on mount and lists each folder with what it kept out', () => {
  const b = draw(READY)
  expect(b.refresh).toHaveBeenCalledOnce()
  expect(screen.getByText('context-mode 2.2.22, stored in /data/context-mode')).toBeTruthy()
  expect(screen.getByText('/work/app')).toBeTruthy()
  expect(screen.getByText('9.8 KB of 10.0 KB (98%)')).toBeTruthy()
})

it('opens a report and clears a folder only after the second confirmation', async () => {
  const b = draw(READY)
  fireEvent.click(screen.getByRole('button', { name: 'Diagnostics' }))
  await waitFor(() => { expect(screen.getByText('report doctor')).toBeTruthy() })
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(b.purge).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
  fireEvent.click(screen.getByRole('button', { name: 'Clear stored output' }))
  await waitFor(() => { expect(b.purge).toHaveBeenCalledExactlyOnceWith('/work/app') })
})

it('names the failed action in its row', async () => {
  const b = draw(READY)
  b.report.mockRejectedValueOnce(new Error('Worker gone'))
  fireEvent.click(screen.getByRole('button', { name: 'Statistics' }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('The report could not be produced.') })
})

it('says when nothing is stored and when the Host did not answer', () => {
  draw({ phase: 'ready', status: { ...STATUS, workspaces: [] } })
  expect(screen.getByText(en.empty)).toBeTruthy()
  cleanup()
  draw({ phase: 'failed' })
  expect(screen.getByRole('status').textContent).toBe(en.loadFailed)
})
