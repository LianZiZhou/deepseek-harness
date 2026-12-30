import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readDesktopSettings } from '../src/settings.ts'
import { DEFAULT_DESKTOP_UPDATE_PREFERENCES, DesktopUpdateSettings } from '../src/update-settings.ts'
import { DesktopSettingsFile, DesktopSettingsFileError } from '../src/settings-file.ts'

async function fixture(defaultChannel?: 'stable' | 'develop' | 'nightly', availableChannels?: readonly ('stable' | 'develop' | 'nightly')[]) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-channel-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'desktop'))
  return new DesktopUpdateSettings(root, defaultChannel, availableChannels)
}

it('forces stable with config version 0 for missing settings without recreating the document', async () => {
  const settings = await fixture()
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '0' })
  await expect(readFile(settings.path)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('defaults to automatic runtime updates only for absent preferences without creating a file', async () => {
  const settings = await fixture()
  const defaults = { preferences: {
    runtimePolicy: 'automatic', corePolicy: 'manual', idle: 'safe-point', awayMinutes: 10, nightStartHour: 2, nightEndHour: 6, composerHint: true,
  }, problems: [] }
  expect(await settings.loadPreferences()).toEqual(defaults)
  await expect(readFile(settings.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await settings.save('stable', false)
  expect(await settings.loadPreferences()).toEqual(defaults)
})

it('pauses only the kind whose policy is corrupt until an explicit save repairs it independently of the channel', async () => {
  const settings = await fixture()
  await writeFile(settings.path, '{"version":"1","updates":{"runtimePolicy":null,"corePolicy":"download","channel":"develop"}}')
  expect(await settings.load()).toMatchObject({ kind: 'ready', channel: 'develop' })
  await settings.save('nightly', true)
  expect(await settings.loadPreferences()).toMatchObject({
    preferences: { runtimePolicy: 'manual', corePolicy: 'download' },
    problems: [{ problem: { kind: 'invalid', reason: 'field', field: 'runtimePolicy' } }],
  })
  expect((await settings.savePreferences({ runtimePolicy: 'automatic' })).problems).toEqual([])
  expect((await settings.loadPreferences()).preferences).toMatchObject({ runtimePolicy: 'automatic', corePolicy: 'download' })
  expect(await settings.load()).toMatchObject({ kind: 'ready', channel: 'nightly', unlocked: true })
})

it.each(['idle', 'awayMinutes', 'nightStartHour', 'nightEndHour'] as const)('pauses both kinds while %s is corrupt and restores their policies after its repair', async (field) => {
  const settings = await fixture()
  await writeFile(settings.path, JSON.stringify({ version: '1', updates: { corePolicy: 'automatic', [field]: 'later' } }))
  expect(await settings.loadPreferences()).toMatchObject({
    preferences: { ...DEFAULT_DESKTOP_UPDATE_PREFERENCES, runtimePolicy: 'manual', corePolicy: 'manual' },
    problems: [{ problem: { field } }],
  })
  expect(await settings.savePreferences({ [field]: DEFAULT_DESKTOP_UPDATE_PREFERENCES[field] })).toEqual({
    preferences: { ...DEFAULT_DESKTOP_UPDATE_PREFERENCES, corePolicy: 'automatic' }, problems: [],
  })
})

it('reports a corrupt composer hint without pausing updates', async () => {
  const settings = await fixture()
  await writeFile(settings.path, '{"version":"1","updates":{"composerHint":"yes"}}')
  expect(await settings.loadPreferences()).toMatchObject({
    preferences: DEFAULT_DESKTOP_UPDATE_PREFERENCES, problems: [{ problem: { field: 'composerHint' } }],
  })
})

it('uses the develop package default only while no channel is selected', async () => {
  const settings = await fixture('develop')
  expect(await settings.load()).toMatchObject({ channel: 'develop', unlocked: false, configVersion: '0' })
  await writeFile(settings.path, JSON.stringify({ version: '1', updates: { allowTestAuthPopupWindow: true } }))
  expect(await settings.load()).toMatchObject({ channel: 'develop', unlocked: false, configVersion: '1' })
  await settings.save('stable', false)
  expect(await settings.load()).toMatchObject({ channel: 'stable', unlocked: false })
  await writeFile(settings.path, JSON.stringify({ version: '1', updates: { channel: 'nightly' } }))
  expect(await settings.load()).toMatchObject({ channel: 'stable', unlocked: false })
  await settings.save('nightly', true)
  expect(await settings.load()).toMatchObject({ channel: 'nightly', unlocked: true })
})

it('locks effective channel to stable until unlocked and keeps unlocked true when switching back to stable', async () => {
  const settings = await fixture()
  await writeFile(settings.path, JSON.stringify({
    updates: { allowTestAuthPopupWindow: true, channel: 'nightly', channelUnlocked: true },
    other: 4,
  }))
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '0' })
  await writeFile(settings.path, JSON.stringify({
    version: '1',
    updates: { allowTestAuthPopupWindow: true, channel: 'nightly' },
    other: 4,
  }))
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '1' })
  await writeFile(settings.path, JSON.stringify({
    version: '1',
    updates: { allowTestAuthPopupWindow: true, channel: 'nightly', channelUnlocked: false },
    other: 4,
  }))
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '1' })

  await settings.save('nightly', true)
  expect(JSON.parse(await readFile(settings.path, 'utf8'))).toEqual({
    version: '1',
    updates: { allowTestAuthPopupWindow: true, channel: 'nightly', channelUnlocked: true },
    other: 4,
  })
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '1' })

  await settings.save('stable', true)
  expect(JSON.parse(await readFile(settings.path, 'utf8'))).toEqual({
    version: '1',
    updates: { allowTestAuthPopupWindow: true, channel: 'stable', channelUnlocked: true },
    other: 4,
  })
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: true, configVersion: '1' })
})

it.each([
  '{', 'null', '{"updates":[]}', '{"version":"2"}',
  '{"updates":{"channel":"alpha"}}', '{"updates":{"channel":null}}',
  '{"version":"1","updates":{"channelUnlocked":"yes"}}', '{"version":"1","updates":{"channelUnlocked":null}}',
])('suspends updates for invalid channel or unlock settings: %s', async (raw) => {
  const settings = await fixture()
  await writeFile(settings.path, raw)
  expect(await settings.load()).toMatchObject({ kind: 'error', error: { problem: { kind: 'invalid' }, path: settings.path } })
  expect(await readFile(settings.path, 'utf8')).toBe(raw)
})

it('refuses to replace malformed user JSON during a UI save', async () => {
  const settings = await fixture()
  await writeFile(settings.path, '{')
  await expect(settings.save('nightly', true)).rejects.toBeInstanceOf(DesktopSettingsFileError)
  expect(await settings.loadPreferences()).toMatchObject({
    preferences: { runtimePolicy: 'manual', corePolicy: 'manual' }, problems: [{ problem: { kind: 'invalid', reason: 'json' } }],
  })
  await expect(settings.savePreferences({ runtimePolicy: 'manual' })).rejects.toBeInstanceOf(DesktopSettingsFileError)
  expect(await readFile(settings.path, 'utf8')).toBe('{')
})

it('reports unreadable configuration instead of silently choosing a default', async () => {
  const settings = await fixture()
  await mkdir(settings.path)
  expect(await settings.load()).toMatchObject({ kind: 'error', error: { problem: { kind: 'read' } } })
})

it('updates the document initialized by shell settings without losing the popup preference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-shared-settings-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  expect((await readDesktopSettings(root)).updates.allowTestAuthPopupWindow).toBe(false)
  const settings = new DesktopUpdateSettings(root)
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: false, configVersion: '1' })
  await settings.save('nightly', true)
  expect(JSON.parse(await readFile(settings.path, 'utf8'))).toEqual({
    version: '1',
    updates: { allowTestAuthPopupWindow: false, channel: 'nightly', channelUnlocked: true },
  })
  expect((await readDesktopSettings(root)).updates.allowTestAuthPopupWindow).toBe(false)
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '1' })
})

// Storage has already classified the write; the channel consumer must not retry it.
it.each(['written', 'unknown', 'unchanged'] as const)('handles the %s write outcome without retrying', async (effect) => {
  const settings = await fixture()
  const failure = new DesktopSettingsFileError({ kind: 'write', operation: 'save', effect }, settings.path,
    { cause: new Error('injected storage failure') })
  const save = vi.spyOn(DesktopSettingsFile.prototype, 'saveUpdates').mockRejectedValueOnce(failure)
  const read = vi.spyOn(DesktopSettingsFile.prototype, 'read')
  try {
    if (effect === 'written') await expect(settings.save('nightly', true)).resolves.toBeUndefined()
    else await expect(settings.save('nightly', true)).rejects.toBe(failure)
    expect(save).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(`${settings.path}.save.jsonl`, 'utf8'))).toMatchObject({ effect })
  } finally { save.mockRestore(); read.mockRestore() }
})


it.each([false, true])('keeps develop selected without changing effective unlock eligibility: %s', async (unlocked) => {
  const settings = await fixture()
  await settings.save('develop', unlocked)
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'develop', unlocked, configVersion: '1' })
  await settings.save('stable', unlocked)
  expect(await settings.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked, configVersion: '1' })
})

it('does not promote legacy unlock eligibility while saving a public channel', async () => {
  const settings = await fixture()
  await writeFile(settings.path, JSON.stringify({ updates: {
    channel: 'nightly', channelUnlocked: true, allowTestAuthPopupWindow: 'invalid',
  } }))
  expect(await settings.load()).toMatchObject({ channel: 'stable', unlocked: false, configVersion: '0' })
  await settings.save('develop', false)
  expect(await settings.load()).toMatchObject({ channel: 'develop', unlocked: false, configVersion: '1' })
  expect(JSON.parse(await readFile(settings.path, 'utf8'))).toMatchObject({ updates: { allowTestAuthPopupWindow: 'invalid' } })
})

it('maps unsupported develop selections and exposes nightly without unlock on fork builds', async () => {
  const stableFork = await fixture('stable', ['stable', 'nightly'])
  expect(await stableFork.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: true, configVersion: '0' })
  await writeFile(stableFork.path, JSON.stringify({ version: '1', updates: { channel: 'develop', channelUnlocked: false } }))
  expect(await stableFork.load()).toEqual({ kind: 'ready', channel: 'stable', unlocked: true, configVersion: '1' })
  await writeFile(stableFork.path, JSON.stringify({ version: '1', updates: { channel: 'nightly', channelUnlocked: false } }))
  expect(await stableFork.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '1' })

  const nightlyFork = await fixture('nightly', ['stable', 'nightly'])
  expect(await nightlyFork.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '0' })
  await writeFile(nightlyFork.path, JSON.stringify({ version: '1', updates: { channel: 'develop', channelUnlocked: false } }))
  expect(await nightlyFork.load()).toEqual({ kind: 'ready', channel: 'nightly', unlocked: true, configVersion: '1' })
})
