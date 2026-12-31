import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DownloadedUpdateHelper } from 'electron-updater/out/DownloadedUpdateHelper.js'
import { NsisUpdater } from 'electron-updater/out/NsisUpdater.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdater } from 'electron-updater'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { parseDesktopRelease } from '../src/release.ts'
import type { DesktopUpdateKind, DesktopUpdatePolicy, DesktopUpdateState } from '../src/ipc.ts'
import type { DesktopRestartRequest, DesktopRuntimeUpdatePath, DesktopUpdateAutomation } from '../src/update-coordinator.ts'
import type { DesktopIdleReadiness } from '../src/update-idle.ts'
import { DesktopUpdatePreparationError } from '../src/update-error.ts'
import { zh } from '../src/locale.ts'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
vi.mock('electron-updater', () => ({
  default: { autoUpdater: { autoDownload: true, autoInstallOnAppQuit: true } },
}))

const { DesktopUpdateCoordinator } = await import('../src/update-coordinator.ts')

describe('desktop release metadata', () => {
  it('accepts one exact release identity for Electron and dsh', () => {
    expect(parseDesktopRelease({
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    })).toEqual({
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    })
  })

  it('rejects invalid versions and unsupported host protocols', () => {
    const base = {
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.17.0',
      pnpmVersion: '11.7.0',
    }
    expect(() => parseDesktopRelease({ ...base, version: 'stable' })).toThrow(/invalid desktop release metadata/u)
    expect(() => parseDesktopRelease({ ...base, hostProtocolVersion: 999 })).toThrow(/invalid desktop release metadata/u)
  })
})

const coordinators: InstanceType<typeof DesktopUpdateCoordinator>[] = []
const cacheRoots: string[] = []
afterEach(async () => {
  for (const item of coordinators.splice(0)) item.dispose()
  vi.restoreAllMocks()
  for (const root of cacheRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

function fixture(
  channel: 'nightly' | 'stable' | 'develop' = 'nightly', version = '1.1.0-alpha.1',
  discard?: (updater: AppUpdater) => Promise<void>, events: EventEmitter = new EventEmitter(),
) {
  const checkForUpdates = vi.fn(async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: '1.1.0-rc.2' },
  }))
  const downloadUpdate = vi.fn(async () => {
    events.emit('download-progress', { percent: 58 })
    events.emit('download-progress', { percent: 100 })
    events.emit('update-downloaded', { version: '1.1.0-rc.2' })
    return ['verified-package']
  })
  const quitAndInstall = events instanceof NsisUpdater ? vi.spyOn(events, 'quitAndInstall') : vi.fn()
  const beforeRestart = vi.fn<(request: DesktopRestartRequest) => Promise<boolean>>(async () => true)
  const downloadResult = vi.fn()
  const states: DesktopUpdateState[] = []
  const updater = Object.assign(events, { checkForUpdates, downloadUpdate, quitAndInstall }) as unknown as AppUpdater
  const coordinator = new DesktopUpdateCoordinator(
    (state) => { states.push(state) },
    beforeRestart, updater, () => true, () => version, downloadResult, channel, discard,
  )
  coordinators.push(coordinator)
  return { coordinator, updater, events, states, checkForUpdates, downloadUpdate, quitAndInstall, beforeRestart, downloadResult }
}

async function cachedInstaller(platform: 'win32' | 'linux' | 'darwin', nsis?: NsisUpdater) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-installer-'))
  cacheRoots.push(root)
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  const name = { win32: 'setup.exe', linux: 'dsh.AppImage', darwin: 'signed.zip' }[platform]
  const version = '1.1.0-rc.2'
  const content = 'expected installer'
  const sha512 = createHash('sha512').update(content).digest('base64')
  const file = { url: name, sha512 }
  const info = { version, path: name, sha512, releaseDate: '2026-01-01', files: [file], desktopHandoff: 1,
    desktopHandoffFormats: { protocol: 1, keptWork: 1, parkedSessions: 1, sessionFormat: 4 } }
  const resolved = { url: new URL(name, 'https://updates.example.com/'), info: file }
  const f = fixture(undefined, undefined, undefined, nsis)
  const path = join(root, 'pending', name)
  await mkdir(join(root, 'pending'))
  const cache: { installerPath?: string; downloadedUpdateHelper: DownloadedUpdateHelper | null } = Object.assign(f.events, {
    ...platform === 'darwin' || nsis !== undefined ? {} : { installerPath: path },
    downloadedUpdateHelper: new DownloadedUpdateHelper(root),
  })
  f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: info })
  const transfer = vi.fn(async () => writeFile(path, content))
  f.downloadUpdate.mockImplementation(async () => {
    const helper = cache.downloadedUpdateHelper ??= new DownloadedUpdateHelper(root)
    const cached = await helper.validateDownloadedPath(path, info, resolved, { info: vi.fn(), warn: vi.fn(), error: vi.fn() })
    if (cached === null) await transfer()
    await helper.setDownloadedFile(path, null, info, resolved, name, true)
    f.events.emit('update-downloaded', { ...info, downloadedFile: path })
    return [path]
  })
  const stopHost = vi.fn()
  f.beforeRestart.mockImplementation(async () => {
    await f.coordinator.verifyInstaller()
    stopHost()
    return true
  })
  await f.coordinator.check()
  await expect(f.coordinator.download('core', version)).resolves.toMatchObject({ phase: 'ready' })
  return { ...f, cache, path, stopHost, transfer, version }
}

describe('desktop update coordinator', () => {
  it.each([
    ['darwin', 'signed.zip', true], ['darwin', 'signed.dmg', false], ['darwin', 'setup.exe', false],
    ['win32', 'https://updates.example.com/setup.exe', true], ['win32', 'signed.zip', false],
    ['linux', 'dsh.AppImage', true], ['linux', 'dsh.deb', false], ['linux', 'setup.exe', false], ['freebsd', 'dsh.AppImage', false],
  ] as const)('accepts only the installer that %s runs: %s', async (platform, url, accepted) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    const f = fixture()
    const formats = { protocol: 1, keptWork: 1, parkedSessions: 1, sessionFormat: 4 }
    const file = { url, sha512: 'A'.repeat(86) + '==' }
    const info = { version: '1.1.0-rc.2', desktopHandoff: 1, desktopHandoffFormats: formats, files: [file] }
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: info })
    f.downloadUpdate.mockImplementation(async () => { f.events.emit('update-downloaded', info); return ['verified-package'] })
    await f.coordinator.check()
    await expect(f.coordinator.download('core', info.version)).resolves.toMatchObject({ phase: 'ready' })
    expect(f.coordinator.installerHandoff).toEqual(accepted ? formats : undefined)
  })

  it.each(['same', 'legacy', 'other-zip', 'two-files', 'changed-formats', 'unknown-field', 'uncertified'])('checks both ZIP declarations before retaining work: %s', async (kind) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    const f = fixture()
    const version = '1.1.0-rc.2'
    const formats = { protocol: 1, keptWork: 1, parkedSessions: 1, sessionFormat: 4 }
    const archive = (name: string) => ({ url: 'signed.zip', sha512: name.repeat(86) + '==' })
    const info = { version, desktopHandoff: 1, desktopHandoffFormats: formats, files: [archive('A')] }
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: kind === 'uncertified' ? { version } : info })
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', { ...info, ...kind === 'legacy' ? { desktopHandoff: undefined } : {},
        ...kind === 'other-zip' ? { files: [archive('B')] } : {},
        ...kind === 'two-files' ? { files: [archive('A'), archive('B')] } : {},
        ...kind === 'changed-formats' ? { desktopHandoffFormats: { ...formats, sessionFormat: 5 } } : {},
        ...kind === 'unknown-field' ? { desktopHandoffFormats: { ...formats, other: 1 } } : {},
      })
      return ['verified-package']
    })
    await f.coordinator.check()
    expect(f.coordinator.installerHandoff).toBeUndefined()
    await f.coordinator.download('core', version)
    expect(f.coordinator.installerHandoff).toEqual(kind === 'same' ? formats : undefined)
  })

  it.each(['stop-failed', 'fullscreen-timeout'] as const)('keeps safe %s diagnostics separate and clears them on an explicit retry', async (kind) => {
    const f = fixture()
    await f.coordinator.check()
    await f.coordinator.download('core', '1.1.0-rc.2')
    f.beforeRestart.mockRejectedValueOnce(new DesktopUpdatePreparationError(kind, zh.updateStopFailed, 'exit 0; shutdown acknowledged false'))
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toEqual({ phase: 'error', version: '1.1.0-rc.2',
      failedOperation: 'install', preparationFailure: kind, message: zh.updateStopFailed,
      technicalDetails: 'exit 0; shutdown acknowledged false' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    f.beforeRestart.mockResolvedValueOnce(false)
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux', 'darwin'] as const)('rejects changed %s bytes before stopping the Host and downloads again', async (platform) => {
    const f = await cachedInstaller(platform)
    await writeFile(f.path, 'replaced installer')
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({
      phase: 'error', failedOperation: 'download', version: f.version,
    })
    expect(f.stopHost).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    expect(f.coordinator.installerHandoff).toBeUndefined()
    await expect(f.coordinator.install('core', f.version)).rejects.toThrow('not ready')
    await expect(f.coordinator.download('core', f.version)).resolves.toMatchObject({ phase: 'ready' })
    expect(f.transfer).toHaveBeenCalledTimes(2)
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'installing' })
    expect(f.stopHost).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledOnce()
  })

  it.each(['missing', 'redirected', 'no-helper'] as const)('blocks a %s installation target despite matching events', async (issue) => {
    const f = await cachedInstaller('win32')
    if (issue === 'missing') await rm(f.path)
    if (issue === 'redirected') {
      f.cache.installerPath = f.path + '.exe'
      await writeFile(f.cache.installerPath, 'expected installer')
    }
    if (issue === 'no-helper') f.cache.downloadedUpdateHelper = null
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.stopHost).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('keeps the verified installer retryable when Host preparation fails', async () => {
    const f = await cachedInstaller('win32')
    f.beforeRestart.mockImplementationOnce(async () => {
      await f.coordinator.verifyInstaller()
      throw new DesktopUpdatePreparationError('stop-failed', zh.updateStopFailed)
    })
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'error', failedOperation: 'install' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'installing' })
    expect(f.transfer).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('does not reuse verification from a cancelled installation', async () => {
    const f = await cachedInstaller('linux')
    f.beforeRestart.mockImplementationOnce(async () => { await f.coordinator.verifyInstaller(); return false })
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'ready' })
    f.beforeRestart.mockResolvedValueOnce(true)
    await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'error', failedOperation: 'install' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('launches NSIS on the first explicit retry after an asynchronous EPERM', async () => {
    const updater = new NsisUpdater(undefined, {
      version: '1.0.0', name: 'test', isPackaged: true, appUpdateConfigPath: '', userDataPath: '', baseCachePath: '',
      whenReady: async () => {}, relaunch: vi.fn(), quit: vi.fn(), onQuit: vi.fn(),
    })
    updater.logger = null
    const denied = Object.assign(new Error('denied'), { code: 'EPERM' })
    const firstLaunch = Promise.withResolvers<boolean>()
    const spawnLog = vi.fn(async () => true).mockReturnValueOnce(firstLaunch.promise)
    Object.assign(updater, { spawnLog })
    const f = await cachedInstaller('win32', updater)
    vi.useFakeTimers({ toFake: ['setImmediate'] })
    try {
      await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'installing' })
      const failed = new Promise<void>(resolve => updater.once('error', () => { resolve() }))
      firstLaunch.reject(denied)
      await failed
      expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'install' })
      expect(spawnLog).toHaveBeenCalledOnce()
      await expect(f.coordinator.install('core', f.version)).resolves.toMatchObject({ phase: 'installing' })
      expect(spawnLog).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('retains an asynchronous installer failure after quitAndInstall returns', async () => {
    const f = fixture()
    await f.coordinator.check()
    await f.coordinator.download('core', '1.1.0-rc.2')
    await f.coordinator.install('core', '1.1.0-rc.2')
    f.events.emit('error', new Error('installer could not start'))
    expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'install', message: 'installer could not start' })
  })

  it('waits for platform preparation after its downloaded event and rejects stale download approval', async () => {
    const f = fixture()
    const prepared = Promise.withResolvers<string[]>()
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('update-downloaded', { version: '1.1.0-rc.2' })
      return prepared.promise
    })
    await f.coordinator.check()
    await expect(f.coordinator.download('core', '1.1.0-rc.1')).rejects.toThrow(/stale/u)
    const downloading = f.coordinator.download('core', '1.1.0-rc.2')
    await Promise.resolve()
    await Promise.resolve()
    try {
      expect(f.coordinator.state('core').phase).not.toBe('ready')
      await expect(f.coordinator.install('core', '1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    } finally { prepared.resolve(['verified']); await downloading }
    expect(f.coordinator.state('core').phase).toBe('ready')
  })

  it('consumes late updater errors until an in-flight check settles after disposal', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const pending = f.coordinator.check()
    await Promise.resolve()
    f.coordinator.dispose()
    expect(() => f.events.emit('error', new Error('late network failure'))).not.toThrow()
    checked.reject(new Error('offline'))
    await pending
    await Promise.resolve()
    expect(f.events.listenerCount('error')).toBe(0)
  })

  it('checks, downloads on demand, then requires separate installation approval', async () => {
    const f = fixture()
    await f.coordinator.check()
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    await expect(f.coordinator.install('core', '1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    await f.coordinator.download('core', '1.1.0-rc.2')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    expect(f.beforeRestart).not.toHaveBeenCalled()
    expect(f.coordinator.state('core')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    await f.coordinator.install('core', '1.1.0-rc.2')
    expect(f.beforeRestart).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect(f.states.map(state => state.phase)).toEqual([
      'available', 'downloading', 'downloading', 'verifying', 'ready', 'installing',
    ])
    expect(f.updater).toMatchObject({
      autoDownload: false, autoInstallOnAppQuit: false, channel: 'nightly',
      allowPrerelease: true, allowDowngrade: false,
    })
  })

  it('joins checks and downloads without retargeting a prepared release', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const checking = f.coordinator.check()
    const manual = f.coordinator.check(true)
    const firstDownload = f.coordinator.download('core', '1.1.0-rc.2')
    const secondDownload = f.coordinator.download('core', '1.1.0-rc.2')
    checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.2' } })
    await Promise.all([checking, manual, firstDownload, secondDownload])
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    await f.coordinator.check(true)
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    await expect(f.coordinator.install('core', '1.2.0')).rejects.toThrow(/not ready/u)
  })

  it('keeps automatic failures silent and exposes a manual caller joining the same check', async () => {
    const f = fixture()
    f.checkForUpdates.mockRejectedValue(new Error('offline'))
    expect((await f.coordinator.check()).failure).toMatchObject({ phase: 'error', failedOperation: 'check' })
    expect(f.states).toEqual([])
    await Promise.all([f.coordinator.check(), f.coordinator.check(true)])
    expect(f.states).toEqual([{ phase: 'checking' }, expect.objectContaining({ phase: 'error', failedOperation: 'check' })])
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it.each(['1.0.0', '1.1.0-alpha.1', 'invalid'])('does not download or install inapplicable version %s', async (version) => {
    const f = fixture()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true, updateInfo: { version } })
    await f.coordinator.check()
    await expect(f.coordinator.download('core', '1.1.0-rc.2')).rejects.toThrow(/no checked update/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it('retains retry state after download failure and never equates 100 percent with readiness', async () => {
    const f = fixture()
    f.downloadUpdate.mockImplementationOnce(async () => {
      f.events.emit('download-progress', { percent: 100 })
      throw new Error('signature rejected')
    })
    await f.coordinator.check()
    expect(await f.coordinator.download('core', '1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'download' })
    await expect(f.coordinator.install('core', '1.1.0-rc.2')).rejects.toThrow(/not ready/u)
    await f.coordinator.download('core', '1.1.0-rc.2')
    expect(f.coordinator.state('core').phase).toBe('ready')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('refuses handoff after failed task preparation while retaining the prepared package', async () => {
    const f = fixture()
    f.beforeRestart.mockRejectedValueOnce(new Error('tasks could not stop'))
    await f.coordinator.check()
    await f.coordinator.download('core', '1.1.0-rc.2')
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'install' })
    expect(f.quitAndInstall).not.toHaveBeenCalled()
    await f.coordinator.install('core', '1.1.0-rc.2')
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('does not publish late check completion after disposal', async () => {
    const f = fixture()
    const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>()
    f.checkForUpdates.mockImplementation(() => checked.promise)
    const pending = f.coordinator.check()
    f.coordinator.dispose()
    checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.2' } })
    await pending
    expect(f.states).toEqual([])
    expect(f.events.listenerCount('download-progress')).toBe(0)
  })
})


it('reports one download result when callers share an operation and none for cached readiness', async () => {
  const f = fixture()
  await f.coordinator.check()
  await Promise.all([f.coordinator.download('core', '1.1.0-rc.2'), f.coordinator.download('core', '1.1.0-rc.2')])
  await f.coordinator.download('core', '1.1.0-rc.2')
  expect(f.downloadResult).toHaveBeenCalledExactlyOnceWith(true)
})


it.each([new DesktopUpdatePreparationError('stop-failed', 'private diagnostic'), new Error('private URL')])('reports safe download failure classification: %s', async (error) => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(error)
  await f.coordinator.download('core', '1.1.0-rc.2')
  expect(f.downloadResult).toHaveBeenCalledExactlyOnceWith(false, error instanceof DesktopUpdatePreparationError ? 'stop-failed' : 'download_failed')
  expect(JSON.stringify(f.downloadResult.mock.calls)).not.toContain('private')
})


it.each(['nightly', 'stable', 'develop'] as const)('accepts newer prereleases on the selected %s channel', async (channel) => {
  const f = fixture(channel, '1.0.0')
  expect(f.updater.channel).toBe(channel)
  expect(f.updater.allowPrerelease).toBe(true)
  expect(f.updater.allowDowngrade).toBe(false)
  for (const version of ['1.1.0-alpha.1', '1.1.0-rc.2', '1.1.0']) {
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version } })
    expect(await f.coordinator.check()).toEqual({})
    expect(f.coordinator.state('core')).toMatchObject({ phase: 'available', version })
    expect(f.updater.channel).toBe(channel)
  }
})

it.each(['nightly', 'stable', 'develop'] as const)('rejects older, equal and malformed versions on %s', async (channel) => {
  for (const version of ['0.9.0', '1.0.0-rc.1', '1.0.0', 'invalid']) {
    const f = fixture(channel, '1.0.0')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version } })
    expect((await f.coordinator.check()).failure?.phase).toBe(version === 'invalid' ? 'error' : undefined)
    expect(f.coordinator.state('core').phase).toBe('idle')
    await expect(f.coordinator.download('core', version)).rejects.toThrow(/no checked update/u)
    await expect(f.coordinator.install('core', version)).rejects.toThrow(/confirmed target is not ready/u)
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  }
})


it('retires a downloaded target and rejects its old confirmation after switching', async () => {
  const f = fixture()
  await f.coordinator.check()
  const revision = f.coordinator.revision
  await f.coordinator.download('core', '1.1.0-rc.2')
  const save = vi.fn(async () => {})
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  await f.coordinator.switchChannel('stable', save)
  expect(save).toHaveBeenCalledOnce()
  expect(f.coordinator.selectedChannel).toBe('stable')
  expect(f.updater.allowDowngrade).toBe(false)
  expect(f.coordinator.state('core')).toMatchObject({ phase: 'available', version: '1.2.0' })
  await f.coordinator.install('core', '1.1.0-rc.2', revision)
  expect(f.quitAndInstall).not.toHaveBeenCalled()
})

it('leaves the current target intact if saving the choice fails', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('core', '1.1.0-rc.2')
  await expect(f.coordinator.switchChannel('stable', () => Promise.reject(new Error('read only')))).rejects.toThrow('read only')
  expect(f.coordinator.selectedChannel).toBe('nightly')
  expect(f.coordinator.state('core').phase).toBe('ready')
  await f.coordinator.install('core', '1.1.0-rc.2')
  expect(f.quitAndInstall).toHaveBeenCalledOnce()
})

it('discards a check result that belongs to the previous channel', async () => {
  const f = fixture()
  const started = Promise.withResolvers<undefined>()
  const checked = Promise.withResolvers<{ isUpdateAvailable: boolean; updateInfo: { version: string } }>()
  f.checkForUpdates.mockImplementationOnce(() => { started.resolve(undefined); return checked.promise })
  const checking = f.coordinator.check()
  await started.promise
  const saved = Promise.withResolvers<undefined>()
  const switching = f.coordinator.switchChannel('stable', async () => { saved.resolve(undefined) })
  await saved.promise
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '9.0.0-alpha.1' } })
  await Promise.all([checking, switching])
  expect(f.states.some(state => state.version === '9.0.0-alpha.1')).toBe(false)
  expect(f.coordinator.state('core')).toMatchObject({ phase: 'available', version: '1.2.0' })
})

it.each(['available', 'failure'])('keeps a configuration error when a pending check settles with %s', async (result) => {
  const f = fixture()
  const started = Promise.withResolvers<undefined>()
  const checked = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>()
  f.checkForUpdates.mockImplementationOnce(() => { started.resolve(undefined); return checked.promise })
  const checking = f.coordinator.check(true)
  await started.promise
  f.coordinator.suspendConfiguration('settings save outcome is unknown')
  if (result === 'available') checked.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  else checked.reject(new Error('feed unavailable'))
  expect(await checking).toEqual({})
  expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
})

it('does not check or install while startup channel configuration is invalid', async () => {
  const f = fixture()
  f.coordinator.suspendConfiguration('/settings.json')
  expect(f.coordinator.configurationFailure).toBe('startup')
  await f.coordinator.check(true)
  await f.coordinator.download('core', '1.1.0-rc.2')
  expect(f.checkForUpdates).not.toHaveBeenCalled()
  expect(f.downloadUpdate).not.toHaveBeenCalled()
  expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
  await f.coordinator.switchChannel('nightly', async () => {})
  expect(f.coordinator.state('core').phase).toBe('available')
  expect(f.coordinator.configurationFailure).toBeUndefined()
})


it('waits for a cancelled download before checking the new channel and ignores late progress', async () => {
  const f = fixture()
  const entered = Promise.withResolvers<undefined>()
  const finished = Promise.withResolvers<string[]>()
  f.downloadUpdate.mockImplementationOnce(async () => { entered.resolve(undefined); return finished.promise })
  await f.coordinator.check()
  const downloading = f.coordinator.download('core', '1.1.0-rc.2')
  await entered.promise
  const persisted = Promise.withResolvers<undefined>()
  const switching = f.coordinator.switchChannel('stable', async () => { persisted.resolve(undefined) })
  await persisted.promise
  await Promise.resolve()
  const count = f.states.length
  f.events.emit('download-progress', { percent: 99 })
  f.events.emit('update-downloaded', { version: '1.1.0-rc.2' })
  expect(f.states).toHaveLength(count)
  expect(f.checkForUpdates).toHaveBeenCalledTimes(1)
  f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.2.0' } })
  finished.resolve([])
  await Promise.all([downloading, switching])
  expect(f.coordinator.state('core')).toEqual({ phase: 'available', version: '1.2.0' })
  expect(f.downloadResult).not.toHaveBeenCalled()
  expect(f.updater.allowDowngrade).toBe(false)
})

it('rejects a channel switch during installation preparation without persisting it', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('core', '1.1.0-rc.2')
  const preparation = Promise.withResolvers<boolean>()
  f.beforeRestart.mockReturnValueOnce(preparation.promise)
  const installing = f.coordinator.install('core', '1.1.0-rc.2')
  const save = vi.fn(async () => {})
  await expect(f.coordinator.switchChannel('stable', save)).rejects.toThrow('installation is in progress')
  expect(save).not.toHaveBeenCalled()
  preparation.resolve(false)
  await installing
  expect(f.coordinator.state('core').phase).toBe('ready')
})


it('does not accept a channel switch after installer handoff even if a later error is reported', async () => {
  const f = fixture()
  await f.coordinator.check()
  await f.coordinator.download('core', '1.1.0-rc.2')
  await f.coordinator.install('core', '1.1.0-rc.2')
  f.events.emit('error', new Error('native updater failed after handoff'))
  expect(f.coordinator.state('core').phase).toBe('error')
  const save = vi.fn(async () => {})
  await expect(f.coordinator.switchChannel('stable', save)).rejects.toThrow('installation is in progress')
  expect(save).not.toHaveBeenCalled()
})

it('suspends updates if retiring a downloaded target fails and recovers on a later switch', async () => {
  const discard = vi.fn().mockRejectedValueOnce(new Error('native target busy')).mockResolvedValueOnce(undefined)
  const f = fixture('nightly', '1.1.0-alpha.1', discard)
  await f.coordinator.check()
  await f.coordinator.download('core', '1.1.0-rc.2')
  await expect(f.coordinator.switchChannel('stable', async () => {})).rejects.toThrow('native target busy')
  expect(f.coordinator.configurationFailure).toBe('cleanup')
  expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'configuration' })
  const checks = f.checkForUpdates.mock.calls.length
  await f.coordinator.check(true)
  await expect(f.coordinator.install('core', '1.1.0-rc.2')).rejects.toThrow('channel selection is not ready')
  expect(f.checkForUpdates).toHaveBeenCalledTimes(checks)
  expect(f.quitAndInstall).not.toHaveBeenCalled()
  await f.coordinator.switchChannel('stable', async () => {})
  expect(f.coordinator.configurationFailure).toBeUndefined()
})


it.each(['idle', 'downloading', 'ready'] as const)('preserves %s when the current channel is selected again', async (phase) => {
  const f = fixture()
  const save = vi.fn(async () => {})
  const pending = Promise.withResolvers<string[]>()
  const started = Promise.withResolvers<undefined>()
  let downloading: Promise<DesktopUpdateState> | undefined
  if (phase !== 'idle') {
    await f.coordinator.check()
    if (phase === 'downloading') f.downloadUpdate.mockImplementationOnce(() => { started.resolve(undefined); return pending.promise })
    downloading = f.coordinator.download('core', '1.1.0-rc.2')
    if (phase === 'ready') await downloading
    else await started.promise
  }
  const before = f.coordinator.state('core')
  const revision = f.coordinator.revision
  const checks = f.checkForUpdates.mock.calls.length
  try {
    expect(await f.coordinator.switchChannel('nightly', save)).toBe('unchanged')
    expect(save).not.toHaveBeenCalled()
    expect(f.coordinator.state('core')).toBe(before)
    expect(f.coordinator.revision).toBe(revision)
    expect(f.checkForUpdates).toHaveBeenCalledTimes(checks)
  } finally {
    pending.resolve(['verified-package'])
    await downloading
  }
})

it.each([
  ['ENOSPC', 'space'], ['EACCES', 'permission'], ['EPERM', 'permission'], ['EROFS', 'permission'], ['EBUSY', 'busy'],
] as const)('reports the current %s download failure without attributing it to cleanup', async (code, kind) => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(Object.assign(new Error('write failed'), {
    code, path: '/cache/new.zip', dest: '/cache/pending/new.zip',
  }))
  const state = await f.coordinator.download('core', '1.1.0-rc.2')
  expect(state).toMatchObject({ phase: 'error', failedOperation: 'download', downloadFailure: kind,
    technicalDetails: `${code}\nwrite failed\n/cache/new.zip\n/cache/pending/new.zip` })
  await expect(f.coordinator.install('core', '1.1.0-rc.2')).rejects.toThrow('not ready')
  expect((await f.coordinator.download('core', '1.1.0-rc.2')).phase).toBe('ready')
  expect(f.coordinator.state('core').downloadFailure).toBeUndefined()
})

it('does not diagnose a filesystem cause from error wording alone', async () => {
  const f = fixture()
  await f.coordinator.check()
  f.downloadUpdate.mockRejectedValueOnce(new Error('ENOSPC or EACCES in a remote response'))
  expect((await f.coordinator.download('core', '1.1.0-rc.2')).downloadFailure).toBeUndefined()
})

const RUNTIME_OFFER = { url: 'https://updates.example.com/index.json', bytes: 1, sha512: 'x' }

function runtimePath(prepare: () => Promise<void>, version: string, delivers = true) {
  return {
    offer: vi.fn<DesktopRuntimeUpdatePath['offer']>(() => ({ version, index: RUNTIME_OFFER })),
    delivers: vi.fn(() => delivers),
    prepare: vi.fn(async (_offer: unknown, onProgress: (percent: number) => void) => { onProgress(40); await prepare() }),
    apply: vi.fn(async () => {}),
  }
}

describe('runtime delivery without automatic updates', () => {
  function runtimeFixture(prepare: () => Promise<void>, version = '1.1.0-rc.2') {
    const f = fixture()
    const runtime = runtimePath(prepare, version)
    const coordinator = new DesktopUpdateCoordinator(
      (state) => { f.states.push(state) },
      f.beforeRestart, f.updater, () => true, () => '1.1.0-alpha.1', f.downloadResult, 'nightly', undefined, undefined, runtime,
    )
    coordinators.push(coordinator)
    return { ...f, coordinator, runtime }
  }

  it('applies a staged runtime after confirmation without handing off to the installer', async () => {
    const f = runtimeFixture(async () => {})
    await f.coordinator.check()
    expect(f.coordinator.separate).toBe(false)
    expect(await f.coordinator.download('core', '1.1.0-rc.2')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    expect(f.states).toContainEqual({ phase: 'downloading', version: '1.1.0-rc.2', percent: 40 })
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toEqual({ phase: 'idle' })
    expect(f.beforeRestart).toHaveBeenCalledWith({ mode: 'runtime', kind: 'core', version: '1.1.0-rc.2', authorization: 'confirm' })
    expect(f.runtime.apply).toHaveBeenCalledWith('1.1.0-rc.2')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('downloads the installer when the runtime update fails', async () => {
    const f = runtimeFixture(async () => { throw new Error('pack range request returned HTTP 403') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await f.coordinator.check()
    expect(await f.coordinator.download('core', '1.1.0-rc.2')).toEqual({ phase: 'ready', version: '1.1.0-rc.2' })
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    await f.coordinator.install('core', '1.1.0-rc.2')
    expect(f.beforeRestart).toHaveBeenCalledWith(expect.objectContaining({ mode: 'installer' }))
    expect(f.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect(f.runtime.apply).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('reports failed resume without offering to reinstall an already committed patch', async () => {
    const version = '1.1.0-rc.2'
    const f = fixture()
    const runtime = runtimePath(async () => {}, version)
    let current = '1.1.0-alpha.1'
    const coordinator = new DesktopUpdateCoordinator(
      () => {}, f.beforeRestart, f.updater, () => true, () => current, f.downloadResult, 'nightly', undefined, undefined, runtime,
    )
    coordinators.push(coordinator)
    runtime.apply.mockImplementationOnce(async () => { current = version; throw new Error('resume timed out') })
    await coordinator.check()
    await coordinator.download('core', version)
    expect(await coordinator.install('core', version)).toMatchObject({ phase: 'error', failedOperation: 'install' })
    await expect(coordinator.install('core', version)).rejects.toThrow('not ready')
    expect(runtime.apply).toHaveBeenCalledOnce()
  })

  it('reports a failed runtime activation as a retryable installation failure', async () => {
    const f = runtimeFixture(async () => {})
    f.runtime.apply.mockRejectedValueOnce(new Error('desktop runtime update: the updated Host did not start'))
    await f.coordinator.check()
    await f.coordinator.download('core', '1.1.0-rc.2')
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toMatchObject({ phase: 'error', failedOperation: 'install', version: '1.1.0-rc.2' })
    expect(await f.coordinator.install('core', '1.1.0-rc.2')).toEqual({ phase: 'idle' })
    expect(f.runtime.apply).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed newer patch retryable by the next check and never waits for idle', async () => {
    const f = runtimeFixture(async () => { throw new Error('offline') }, '1.1.0-rc.3')
    await f.coordinator.check()
    expect(await f.coordinator.download('core', '1.1.0-rc.3')).toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    f.coordinator.arm('core')
    await f.coordinator.check()
    expect(f.coordinator.state('core')).toEqual({ phase: 'available', version: '1.1.0-rc.3' })
    f.runtime.prepare.mockResolvedValueOnce(undefined)
    await f.coordinator.download('core', '1.1.0-rc.3')
    await f.coordinator.resume()
    expect(f.coordinator.state('core').phase).toBe('ready')
    expect(f.beforeRestart).not.toHaveBeenCalled()
  })
})

describe('separate runtime and core updates', () => {
  const CORE = '1.1.0-rc.2'
  const RUNTIME = '1.1.0-rc.3'
  interface SeparateOptions {
    readonly policies?: Partial<Record<DesktopUpdateKind, DesktopUpdatePolicy>>
    readonly automation?: Partial<DesktopUpdateAutomation>
    readonly prepare?: () => Promise<void>
    readonly runtimeVersion?: string
    readonly delivers?: boolean
    readonly running?: string
  }
  /** The installed application is 1.1.0-alpha.1; the feed offers installer rc.2 and, by default, runtime patch rc.3. */
  function separateFixture(options: SeparateOptions = {}) {
    const f = fixture()
    const policies: Record<DesktopUpdateKind, DesktopUpdatePolicy> = { runtime: 'manual', core: 'manual', ...options.policies }
    const runtime = runtimePath(options.prepare ?? (async () => {}), options.runtimeVersion ?? RUNTIME, options.delivers ?? false)
    const automation = {
      policy: vi.fn((kind: DesktopUpdateKind) => policies[kind]),
      inspect: vi.fn<(kind: DesktopUpdateKind) => Promise<DesktopIdleReadiness>>(async () => 'ready'),
      hold: vi.fn<(kind: DesktopUpdateKind, signal: AbortSignal) => Promise<boolean>>(async () => true),
      ...options.automation,
    }
    const published: string[] = []
    const coordinator = new DesktopUpdateCoordinator(
      (state, kind) => { published.push(`${kind}:${state.phase}`) },
      f.beforeRestart, f.updater, () => true,
      kind => kind === 'core' ? '1.1.0-alpha.1' : options.running ?? '1.1.0-alpha.1',
      f.downloadResult, 'nightly', undefined, undefined, runtime, automation,
    )
    coordinators.push(coordinator)
    const phases = () => ({ runtime: coordinator.state('runtime').phase, core: coordinator.state('core').phase })
    return { ...f, coordinator, runtime, automation, policies, published, phases }
  }
  function patchOnly(f: ReturnType<typeof separateFixture>): void {
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: '1.1.0-alpha.1' } })
  }

  it('offers both kinds from one feed check and downloads each only on its own request', async () => {
    const f = separateFixture()
    await f.coordinator.check()
    expect(f.checkForUpdates).toHaveBeenCalledOnce()
    expect(f.coordinator.state('runtime')).toEqual({ phase: 'available', version: RUNTIME })
    expect(f.coordinator.state('core')).toEqual({ phase: 'available', version: CORE })
    await f.coordinator.download('core', CORE)
    expect(f.phases()).toEqual({ runtime: 'available', core: 'ready' })
    expect(f.runtime.prepare).not.toHaveBeenCalled()
    await f.coordinator.download('runtime', RUNTIME)
    expect(f.phases()).toEqual({ runtime: 'ready', core: 'ready' })
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    await f.coordinator.install('runtime', RUNTIME)
    expect(f.beforeRestart).toHaveBeenCalledExactlyOnceWith({ mode: 'runtime', kind: 'runtime', version: RUNTIME, authorization: 'confirm' })
    expect(f.phases()).toEqual({ runtime: 'idle', core: 'ready' })
    await f.coordinator.install('core', CORE)
    expect(f.beforeRestart).toHaveBeenLastCalledWith({ mode: 'installer', kind: 'core', version: CORE, authorization: 'confirm' })
    expect(f.quitAndInstall).toHaveBeenCalledExactlyOnceWith(true, true)
  })

  it('delivers a release that supports the installed application only as a runtime update', async () => {
    const f = separateFixture({ runtimeVersion: CORE, delivers: true })
    await f.coordinator.check()
    expect(f.coordinator.state('runtime')).toEqual({ phase: 'available', version: CORE })
    expect(f.coordinator.state('core')).toEqual({ phase: 'idle' })
    await expect(f.coordinator.download('core', CORE)).rejects.toThrow(/no checked update/u)
  })

  it('compares each kind with its own version and never offers a core update that downgrades the runtime', async () => {
    const f = separateFixture({ running: CORE, runtimeVersion: CORE })
    await f.coordinator.check()
    // The same dsh version in a newer application is a core update only.
    expect(f.phases()).toEqual({ runtime: 'idle', core: 'available' })
    const ahead = separateFixture({ running: RUNTIME, runtimeVersion: RUNTIME })
    await ahead.coordinator.check()
    expect(ahead.phases()).toEqual({ runtime: 'idle', core: 'idle' })
  })

  it('keeps a failed runtime download away from the core update and from the installer', async () => {
    const f = separateFixture({ prepare: async () => { throw new Error('offline') }, runtimeVersion: CORE })
    await f.coordinator.check()
    const [runtime] = await Promise.all([f.coordinator.download('runtime', CORE), f.coordinator.download('core', CORE)])
    expect(runtime).toMatchObject({ phase: 'error', failedOperation: 'download', version: CORE })
    expect(f.downloadUpdate).toHaveBeenCalledOnce()
    expect(f.phases()).toEqual({ runtime: 'error', core: 'ready' })
    f.runtime.prepare.mockResolvedValueOnce(undefined)
    expect((await f.coordinator.download('runtime', CORE)).phase).toBe('ready')
  })

  it('still offers the core update when the runtime entry of the feed is unusable', async () => {
    const f = separateFixture()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    f.runtime.offer.mockImplementation(() => { throw new Error('invalid runtime offer in the update feed') })
    await f.coordinator.check()
    expect(f.phases()).toEqual({ runtime: 'idle', core: 'available' })
    expect(warn).toHaveBeenCalledWith('desktop update: ignoring an unusable runtime offer', expect.any(Error))
    warn.mockRestore()
  })

  it('reports the failed check of a newly selected channel on both kinds', async () => {
    const f = separateFixture()
    await f.coordinator.check()
    f.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    await expect(f.coordinator.switchChannel('stable', async () => {})).resolves.toBe('applied')
    expect(f.phases()).toEqual({ runtime: 'error', core: 'error' })
    expect(f.coordinator.state('core')).toMatchObject({ failedOperation: 'check', message: 'offline' })
  })

  it('keeps waiting when the running work cannot be inspected', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>().mockResolvedValue('ready')
        .mockRejectedValueOnce(new Error('Host is unavailable'))
      const f = separateFixture({ policies: { runtime: 'automatic' }, automation: { inspect } })
      patchOnly(f)
      await f.coordinator.check()
      expect(f.phases().runtime).toBe('waiting')
      expect(f.beforeRestart).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(f.runtime.apply).toHaveBeenCalledOnce()
    } finally { warn.mockRestore(); vi.useRealTimers() }
  })

  it('continues a runtime update while the installer is still downloading', async () => {
    const f = separateFixture()
    const packaged = Promise.withResolvers<string[]>()
    f.downloadUpdate.mockImplementationOnce(() => packaged.promise)
    await f.coordinator.check()
    const core = f.coordinator.download('core', CORE)
    await f.coordinator.download('runtime', RUNTIME)
    expect(await f.coordinator.install('runtime', RUNTIME)).toEqual({ phase: 'idle' })
    f.events.emit('download-progress', { percent: 12 })
    expect(f.coordinator.state('core')).toEqual({ phase: 'downloading', version: CORE, percent: 12 })
    f.events.emit('update-downloaded', { version: CORE })
    packaged.resolve(['verified-package'])
    expect(await core).toEqual({ phase: 'ready', version: CORE })
  })

  it('leaves a downloaded or failed core update unchanged while a later check refreshes the runtime', async () => {
    const f = separateFixture()
    f.downloadUpdate.mockRejectedValueOnce(new Error('signature rejected'))
    f.runtime.offer.mockReturnValueOnce(undefined)
    await f.coordinator.check()
    await f.coordinator.download('core', CORE)
    await f.coordinator.check()
    expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'download', version: CORE })
    expect(f.coordinator.state('runtime').phase).toBe('available')
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.9' } })
    f.runtime.offer.mockReturnValueOnce(undefined)
    await f.coordinator.check()
    // The updater now targets the newer installer, so the failed older download cannot be retried.
    expect(f.coordinator.state('core')).toEqual({ phase: 'available', version: '1.1.0-rc.9' })
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: CORE } })
    await f.coordinator.check()
    await f.coordinator.download('core', CORE)
    f.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: true, updateInfo: { version: '1.1.0-rc.9' } })
    await f.coordinator.check(true)
    expect(f.coordinator.state('core')).toEqual({ phase: 'ready', version: CORE })
  })

  it('shows a requested check and its failure on both kinds without touching a prepared update', async () => {
    const f = separateFixture()
    await f.coordinator.check()
    await f.coordinator.download('runtime', RUNTIME)
    f.published.length = 0
    f.checkForUpdates.mockRejectedValue(new Error('offline'))
    expect((await f.coordinator.check(true)).failure).toMatchObject({ failedOperation: 'check' })
    expect(f.published).toEqual(['core:checking', 'core:error'])
    expect(f.coordinator.state('runtime').phase).toBe('ready')
  })

  it.each([
    ['manual', 'manual', { runtime: 'available', core: 'available' }, []],
    ['download', 'manual', { runtime: 'ready', core: 'available' }, []],
    ['manual', 'download', { runtime: 'available', core: 'ready' }, []],
    ['automatic', 'manual', { runtime: 'idle', core: 'available' }, ['runtime']],
    ['automatic', 'download', { runtime: 'idle', core: 'ready' }, ['runtime']],
  ] as const)('applies policies per kind: runtime %s, core %s', async (runtime, core, phases, applied) => {
    const f = separateFixture({ policies: { runtime, core } })
    await f.coordinator.check()
    expect(f.phases()).toEqual(phases)
    expect(f.beforeRestart.mock.calls.map(([request]) => request.mode === 'host' ? 'host' : request.kind)).toEqual(applied)
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('applies only the core update when both kinds are prepared and automatic', async () => {
    vi.useFakeTimers()
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>(async () => 'busy')
      const f = separateFixture({ policies: { runtime: 'automatic', core: 'automatic' }, automation: { inspect } })
      await f.coordinator.check()
      expect(f.phases()).toEqual({ runtime: 'waiting', core: 'waiting' })
      expect(f.coordinator.restartTarget).toEqual({ kind: 'core', version: CORE, prepared: true })
      inspect.mockResolvedValue('ready')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.beforeRestart).toHaveBeenCalledExactlyOnceWith({ mode: 'installer', kind: 'core', version: CORE, authorization: 'automatic' })
      expect(f.quitAndInstall).toHaveBeenCalledOnce()
      expect(f.runtime.apply).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(f.beforeRestart).toHaveBeenCalledOnce()
      f.events.emit('error', new Error('installer could not start'))
      expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'install' })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.runtime.apply).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('stages a newer patch on an unchanged installer and waits for idle before applying it once', async () => {
    vi.useFakeTimers()
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>().mockResolvedValueOnce('busy').mockResolvedValue('ready')
      const f = separateFixture({ policies: { runtime: 'automatic' }, automation: { inspect } })
      patchOnly(f)
      await Promise.all([f.coordinator.check(), f.coordinator.check()])
      expect(f.coordinator.state('runtime')).toEqual({ phase: 'waiting', version: RUNTIME })
      expect(f.runtime.prepare).toHaveBeenCalledOnce()
      expect(f.beforeRestart).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(f.beforeRestart).toHaveBeenCalledExactlyOnceWith({ mode: 'runtime', kind: 'runtime', version: RUNTIME, authorization: 'automatic' })
      expect(f.runtime.apply).toHaveBeenCalledOnce()
      expect(f.downloadUpdate).not.toHaveBeenCalled()
      expect(f.quitAndInstall).not.toHaveBeenCalled()
      expect(f.phases()).toEqual({ runtime: 'idle', core: 'idle' })
    } finally { vi.useRealTimers() }
  })

  it('stays manual until download is enabled, then leaves activation to an explicit confirmation', async () => {
    const f = separateFixture()
    patchOnly(f)
    await f.coordinator.check()
    expect(f.coordinator.state('runtime').phase).toBe('available')
    expect(f.runtime.prepare).not.toHaveBeenCalled()
    f.policies.runtime = 'download'
    await f.coordinator.resume()
    expect(f.coordinator.state('runtime').phase).toBe('ready')
    expect(f.beforeRestart).not.toHaveBeenCalled()
    f.beforeRestart.mockResolvedValueOnce(false)
    expect((await f.coordinator.install('runtime', RUNTIME)).phase).toBe('ready')
    expect(f.runtime.apply).not.toHaveBeenCalled()
    await f.coordinator.install('runtime', RUNTIME)
    expect(f.runtime.apply).toHaveBeenCalledOnce()
  })

  it.each(['manual', 'withdrawn'] as const)('rechecks automatic download authorization when a pending check selects %s', async (choice) => {
    const f = separateFixture()
    await f.coordinator.check()
    const requested = Promise.withResolvers<undefined>()
    const next = Promise.withResolvers<Awaited<ReturnType<typeof f.checkForUpdates>>>()
    f.checkForUpdates.mockImplementationOnce(() => { requested.resolve(undefined); return next.promise })
    const checking = f.coordinator.check()
    await requested.promise
    f.policies.runtime = 'download'
    const saving = f.coordinator.resume()
    if (choice === 'manual') f.policies.runtime = 'manual'
    else f.runtime.offer.mockReturnValueOnce(undefined)
    next.resolve({ isUpdateAvailable: true, updateInfo: { version: CORE } })
    await Promise.all([saving, checking])
    expect(f.runtime.prepare).not.toHaveBeenCalled()
    expect(f.downloadUpdate).not.toHaveBeenCalled()
  })

  it('does not download a platform installer after an automatic patch failure', async () => {
    const f = separateFixture({ policies: { runtime: 'automatic' }, prepare: async () => { throw new Error('offline') } })
    await f.coordinator.check()
    expect(f.coordinator.state('runtime')).toMatchObject({ phase: 'error', failedOperation: 'download', backgroundFailure: true })
    expect(f.downloadUpdate).not.toHaveBeenCalled()
    expect(f.beforeRestart).not.toHaveBeenCalled()
    f.runtime.prepare.mockResolvedValueOnce(undefined)
    await f.coordinator.check()
    expect(f.coordinator.state('runtime')).toEqual({ phase: 'idle' })
    expect(f.runtime.apply).toHaveBeenCalledOnce()
  })

  it('retries a failed automatic installer download at the next check but keeps a manual one', async () => {
    const f = separateFixture({ policies: { core: 'download' } })
    f.runtime.offer.mockReturnValue(undefined)
    f.downloadUpdate.mockRejectedValueOnce(new Error('offline'))
    await f.coordinator.check()
    expect(f.coordinator.state('core')).toMatchObject({ phase: 'error', failedOperation: 'download', backgroundFailure: true })
    await f.coordinator.check()
    expect(f.coordinator.state('core').phase).toBe('ready')
    expect(f.quitAndInstall).not.toHaveBeenCalled()
  })

  it('retains a staged patch when work starts at the lock, and a click requires confirmation', async () => {
    const f = separateFixture({ policies: { runtime: 'automatic' } })
    f.beforeRestart.mockResolvedValueOnce(false)
    await f.coordinator.check()
    expect(f.coordinator.state('runtime').phase).toBe('waiting')
    expect(f.runtime.apply).not.toHaveBeenCalled()
    await f.coordinator.install('runtime', RUNTIME)
    expect(f.beforeRestart).toHaveBeenLastCalledWith(expect.objectContaining({ authorization: 'confirm' }))
    expect(f.runtime.apply).toHaveBeenCalledOnce()
  })

  it('rechecks the policy after staging and ignores an old idle evaluation after a channel change', async () => {
    const gate = Promise.withResolvers<DesktopIdleReadiness>()
    const f = separateFixture({
      policies: { runtime: 'automatic' }, automation: { inspect: () => gate.promise }, prepare: async () => { f.policies.runtime = 'download' },
    })
    await f.coordinator.check()
    expect(f.coordinator.state('runtime').phase).toBe('ready')
    f.policies.runtime = 'automatic'
    const pending = f.coordinator.resume()
    f.checkForUpdates.mockResolvedValue({ isUpdateAvailable: false, updateInfo: { version: CORE } })
    f.runtime.offer.mockReturnValue(undefined)
    const switching = f.coordinator.switchChannel('stable', async () => {})
    gate.resolve('ready')
    await Promise.all([pending, switching])
    expect(f.runtime.apply).not.toHaveBeenCalled()
    expect(f.phases()).toEqual({ runtime: 'idle', core: 'idle' })
  })

  it('returns a waiting update to ready when its policy no longer applies it', async () => {
    const f = separateFixture({ policies: { runtime: 'automatic' }, automation: { inspect: async () => 'busy' } })
    await f.coordinator.check()
    expect(f.coordinator.state('runtime').phase).toBe('waiting')
    f.policies.runtime = 'download'
    await f.coordinator.resume()
    expect(f.coordinator.state('runtime').phase).toBe('ready')
  })

  it('applies an armed update once whatever its policy is', async () => {
    vi.useFakeTimers()
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>(async () => 'busy')
      const f = separateFixture({ automation: { inspect } })
      await f.coordinator.check()
      await f.coordinator.download('runtime', RUNTIME)
      f.beforeRestart.mockImplementationOnce(async () => { f.coordinator.arm('runtime'); return false })
      expect((await f.coordinator.install('runtime', RUNTIME, undefined, 'requested')).phase).toBe('waiting')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(inspect).toHaveBeenCalledOnce()
      expect(f.runtime.apply).not.toHaveBeenCalled()
      inspect.mockResolvedValue('ready')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.beforeRestart).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'runtime', authorization: 'automatic' }))
      expect(f.runtime.apply).toHaveBeenCalledOnce()
      f.runtime.offer.mockReturnValue({ version: '1.1.0-rc.4', index: RUNTIME_OFFER })
      await f.coordinator.check()
      await f.coordinator.download('runtime', '1.1.0-rc.4')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(f.coordinator.state('runtime').phase).toBe('ready')
      expect(f.runtime.apply).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it.each(['cancel', 'failure'] as const)('disarms after an explicit %s', async (outcome) => {
    const f = separateFixture({ automation: { inspect: async () => 'busy' } })
    await f.coordinator.check()
    await f.coordinator.download('core', CORE)
    f.beforeRestart.mockImplementationOnce(async () => { f.coordinator.arm('core'); return false })
    expect((await f.coordinator.install('core', CORE)).phase).toBe('waiting')
    if (outcome === 'cancel') f.beforeRestart.mockResolvedValueOnce(false)
    else f.beforeRestart.mockRejectedValueOnce(new Error('tasks could not stop'))
    expect((await f.coordinator.install('core', CORE)).phase).toBe(outcome === 'cancel' ? 'ready' : 'error')
    expect(f.coordinator.appliesWhenIdle('core')).toBe(false)
  })

  it('waits visibly while agents are held and applies once they are', async () => {
    const held = Promise.withResolvers<boolean>()
    const f = separateFixture({
      policies: { runtime: 'automatic' },
      automation: { inspect: vi.fn(async () => 'holdable' as const), hold: vi.fn(() => held.promise) },
    })
    const checking = f.coordinator.check()
    await vi.waitFor(() => { expect(f.coordinator.state('runtime').phase).toBe('waiting') })
    expect(f.beforeRestart).not.toHaveBeenCalled()
    expect(f.automation.inspect).toHaveBeenCalledWith('runtime')
    expect(f.automation.hold).toHaveBeenCalledWith('runtime', expect.any(AbortSignal))
    held.resolve(true)
    await checking
    expect(f.runtime.apply).toHaveBeenCalledOnce()
  })

  it('abandons a hold before an explicit restart asks for confirmation', async () => {
    const order: string[] = []
    const f = separateFixture({
      policies: { runtime: 'automatic' },
      automation: {
        inspect: async () => 'holdable',
        hold: (_kind, signal) => new Promise((resolve) => {
          signal.addEventListener('abort', () => { order.push('released'); resolve(false) }, { once: true })
        }),
      },
    })
    void f.coordinator.check()
    await vi.waitFor(() => { expect(f.coordinator.state('runtime').phase).toBe('waiting') })
    f.beforeRestart.mockImplementationOnce(async () => { order.push('confirm'); return false })
    await f.coordinator.install('runtime', RUNTIME, undefined, 'requested')
    expect(order).toEqual(['released', 'confirm'])
    expect(f.coordinator.state('runtime').phase).toBe('waiting')
  })

  it('selects the restart target in the documented order', async () => {
    const f = separateFixture()
    expect(f.coordinator.restartTarget).toBeUndefined()
    await f.coordinator.check()
    expect(f.coordinator.restartTarget).toEqual({ kind: 'runtime', version: RUNTIME, prepared: false })
    f.runtime.offer.mockReturnValueOnce(undefined)
    await f.coordinator.check()
    expect(f.coordinator.restartTarget).toEqual({ kind: 'core', version: CORE, prepared: false })
    await f.coordinator.check()
    await f.coordinator.download('runtime', RUNTIME)
    expect(f.coordinator.restartTarget).toEqual({ kind: 'runtime', version: RUNTIME, prepared: true })
    await f.coordinator.download('core', CORE)
    expect(f.coordinator.restartTarget).toEqual({ kind: 'core', version: CORE, prepared: true })
    f.coordinator.suspendConfiguration('/settings.json')
    expect(f.coordinator.restartTarget).toBeUndefined()
    expect(f.phases()).toEqual({ runtime: 'error', core: 'error' })
  })

  it('uses the core update for a mandatory update and the runtime update only without one', async () => {
    const f = separateFixture()
    expect(f.coordinator.mandatoryKind).toBe('core')
    await f.coordinator.check()
    expect(f.coordinator.mandatoryKind).toBe('core')
    patchOnly(f)
    await f.coordinator.check()
    expect(f.coordinator.mandatoryKind).toBe('runtime')
  })

  it('runs one restart at a time, including a Host restart without an update', async () => {
    const f = separateFixture()
    await f.coordinator.check()
    await f.coordinator.download('runtime', RUNTIME)
    const preparation = Promise.withResolvers<boolean>()
    f.beforeRestart.mockReturnValueOnce(preparation.promise)
    const start = vi.fn(async () => {})
    const restarting = f.coordinator.restartHost(start)
    expect(f.coordinator.restarting).toBe(true)
    expect(await f.coordinator.restartHost(start)).toBe(false)
    expect(await f.coordinator.install('runtime', RUNTIME)).toEqual({ phase: 'ready', version: RUNTIME })
    await expect(f.coordinator.switchChannel('stable', async () => {})).rejects.toThrow('installation is in progress')
    preparation.resolve(true)
    expect(await restarting).toBe(true)
    expect(f.beforeRestart).toHaveBeenCalledExactlyOnceWith({ mode: 'host', authorization: 'requested' })
    expect(start).toHaveBeenCalledOnce()
    expect(f.coordinator.restarting).toBe(false)
    f.beforeRestart.mockResolvedValueOnce(false)
    expect(await f.coordinator.restartHost(start)).toBe(false)
    expect(start).toHaveBeenCalledOnce()
  })

  it('keeps waiting for idle after a Host restart failed', async () => {
    vi.useFakeTimers()
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>(async () => 'busy')
      const f = separateFixture({ policies: { runtime: 'automatic' }, automation: { inspect } })
      await f.coordinator.check()
      f.beforeRestart.mockRejectedValueOnce(new Error('Host is unavailable'))
      await expect(f.coordinator.restartHost(async () => {})).rejects.toThrow('Host is unavailable')
      inspect.mockResolvedValue('ready')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.runtime.apply).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('stops both downloads and the idle wait on disposal without publishing afterwards', async () => {
    vi.useFakeTimers()
    try {
      const inspect = vi.fn<() => Promise<DesktopIdleReadiness>>(async () => 'busy')
      const f = separateFixture({ policies: { runtime: 'automatic' }, automation: { inspect } })
      const cancel = vi.fn()
      const packaged = Promise.withResolvers<string[]>()
      f.checkForUpdates.mockResolvedValue(
        { isUpdateAvailable: true, updateInfo: { version: CORE }, cancellationToken: { cancel } } as never)
      f.downloadUpdate.mockImplementationOnce(() => packaged.promise)
      await f.coordinator.check()
      const core = f.coordinator.download('core', CORE)
      await vi.waitFor(() => { expect(f.downloadUpdate).toHaveBeenCalledOnce() })
      f.coordinator.dispose()
      const count = f.published.length
      expect(cancel).toHaveBeenCalledOnce()
      packaged.reject(new Error('cancelled'))
      await core
      await vi.advanceTimersByTimeAsync(60_000)
      expect(f.published).toHaveLength(count)
      expect(inspect).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
      expect(f.events.listenerCount('error')).toBe(1)
    } finally { vi.useRealTimers() }
  })
})
