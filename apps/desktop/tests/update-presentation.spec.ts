import { expect, it } from 'vitest'
import {
  desktopUpdateErrorSummary, presentDesktopUpdates, type DesktopUpdateSource, type DesktopUpdateSources,
} from '../src/update-presentation.ts'
import { DEFAULT_DESKTOP_UPDATE_PREFERENCES } from '../src/update-settings.ts'
import { en, zh } from '../src/locale.ts'
import type { DesktopUpdateState, DshDesktopProductApi } from '../src/ipc.ts'
import type { DesktopUpdateBridge } from '@deepseek-ai/dsh-client-ui-settings-general/types'

const presentCore = (state: DesktopUpdateState) => presentDesktopUpdates({ core: { current: '0.1.5-rc.1', state } })

it('presents both kinds with their own versions and the settings of this distribution', () => {
  const activity = { agents: 2, held: 1, tasks: 0, terminals: false }
  const sources = {
    core: { current: '1.0.0', state: { phase: 'available', version: '1.1.0' } },
    runtime: { current: '1.0.3', state: { phase: 'ready', version: '1.0.4', message: 'private' } },
    preferences: DEFAULT_DESKTOP_UPDATE_PREFERENCES, activity,
  } satisfies DesktopUpdateSources
  expect(presentDesktopUpdates(sources)).toEqual({
    core: { current: '1.0.0', phase: 'available', version: '1.1.0' },
    runtime: { current: '1.0.3', phase: 'ready', version: '1.0.4' },
    preferences: DEFAULT_DESKTOP_UPDATE_PREFERENCES,
  })
})

it.each(['runtime', 'core'] as const)('presents the activity only while the %s update waits', (kind) => {
  const activity = { agents: 2, held: 1, tasks: 0, terminals: false }
  const idle = { current: '1.0.0', state: { phase: 'idle' } } satisfies DesktopUpdateSource
  const waiting = { current: '1.0.0', state: { phase: 'waiting', version: '1.0.1' } } satisfies DesktopUpdateSource
  const sources = { core: idle, runtime: idle, [kind]: waiting }
  expect(presentDesktopUpdates({ ...sources, activity }).activity).toEqual(activity)
  expect(presentDesktopUpdates(sources)).not.toHaveProperty('activity')
  expect(presentDesktopUpdates({ core: idle, runtime: idle, activity })).not.toHaveProperty('activity')
})

it('keeps the Electron preload assignable to the product consumer', () => {
  const assign = (bridge: DshDesktopProductApi['updates']): DesktopUpdateBridge => bridge
  expect(assign).toBeTypeOf('function')
})

it('records visible ordinary-update states without authorizing downloads or installation', async () => {
  const phases: DesktopUpdateState['phase'][] = ['idle', 'available', 'downloading', 'verifying', 'ready', 'waiting', 'installing', 'error']
  const states = phases.map(phase => presentCore({ phase, version: '0.1.5-rc.2', percent: 58.7 }))
  await expect(JSON.stringify(states, null, 2) + '\n').toMatchFileSnapshot('./expected/update-status-zh.json')
})

it('keeps raw diagnostics out of error tooltips in both locales', () => {
  for (const messages of [en, zh]) {
    for (const failedOperation of ['check', 'download', 'install'] as const) {
      const state: DesktopUpdateState = { phase: 'error', failedOperation,
        message: 'net::ERR_CONNECTION_CLOSED\nHeaders: private\n' + 'at internal/path\n'.repeat(1000) }
      const presentation = presentCore(state)
      expect(presentation.core.failure).toBe(`${failedOperation}-network`)
      expect(JSON.stringify(presentation)).not.toContain('Headers')
      expect(JSON.stringify(presentation)).not.toContain('internal/path')
    }
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'check', message: '404 NoSuchKey' }, messages))
      .toBe(messages.updateCheckFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'download' }, messages))
      .toBe(messages.updateDownloadFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', preparationFailure: 'stop-failed',
      message: 'translated or changed copy', technicalDetails: 'private diagnostic' }, messages)).toBe(messages.updateStopFailed)
    for (const [preparationFailure, expected] of [
      ['fullscreen-timeout', messages.updateFullscreenTimeout],
      ['tasks-unavailable', messages.updateTasksUnavailable],
    ] as const) {
      expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', preparationFailure,
        message: 'different locale' }, messages)).toBe(expected)
    }
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', message: messages.updateStopFailed }, messages))
      .toBe(messages.updateInstallFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', message: 'internal failure',
      technicalDetails: 'private diagnostic' }, messages)).toBe(messages.updateInstallFailed)
  }
})

it('offers actionable filesystem recovery without exposing paths in the indicator', () => {
  for (const messages of [en, zh]) {
    for (const [downloadFailure, expected] of [
      ['space', messages.updateDownloadSpaceFailed],
      ['permission', messages.updateDownloadPermissionFailed],
      ['busy', messages.updateDownloadBusyFailed],
    ] as const) {
      const state: DesktopUpdateState = { phase: 'error', failedOperation: 'download', downloadFailure,
        technicalDetails: '/private/cache/new.zip', message: 'write failed' }
      expect(desktopUpdateErrorSummary(state, messages)).toBe(expected)
      expect(presentCore(state)).toEqual({ core: { current: '0.1.5-rc.1', phase: 'error', failure: `download-${downloadFailure}` } })
    }
  }
})
