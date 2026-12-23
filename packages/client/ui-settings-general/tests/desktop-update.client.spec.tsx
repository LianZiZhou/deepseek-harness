// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopUpdateIndicator, isInstalling, selectDesktopUpdate } from '../src/client/DesktopUpdateIndicator.tsx'
import type { DesktopUpdateBridge, DesktopUpdateItem, DesktopUpdatePreferences, DesktopUpdatePresentation } from '../src/types.ts'
import { DesktopUpdateSource } from '../src/client/desktop-update-source.ts'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const PREFERENCES: DesktopUpdatePreferences = {
  runtimePolicy: 'manual', corePolicy: 'manual', idle: 'quiet', awayMinutes: 10, nightStartHour: 2, nightEndHour: 6, composerHint: true,
}
const IDLE: DesktopUpdateItem = { current: '1.0.0', phase: 'idle' }
const idle: DesktopUpdatePresentation = { runtime: IDLE, core: IDLE, preferences: PREFERENCES }

function item(phase: DesktopUpdateItem['phase'], extra: Partial<DesktopUpdateItem> = {}): DesktopUpdateItem {
  return { current: '1.0.0', phase, version: '1.0.1', ...extra }
}

const available: DesktopUpdatePresentation = { ...idle, core: item('available') }

function fixture() {
  let listener: ((state: DesktopUpdatePresentation) => void) | undefined
  const status = Promise.withResolvers<DesktopUpdatePresentation>()
  const unsubscribe = vi.fn()
  const open = vi.fn<DesktopUpdateBridge['open']>(async () => {})
  const check = vi.fn<DesktopUpdateBridge['check']>(async () => {})
  const restart = vi.fn<DesktopUpdateBridge['restart']>(async () => {})
  const setPreferences = vi.fn<DesktopUpdateBridge['setPreferences']>(async () => {})
  const subscribed = vi.fn((next: (state: DesktopUpdatePresentation) => void) => { listener = next; return unsubscribe })
  const source = new DesktopUpdateSource({ status: () => status.promise, open, check, restart, setPreferences, subscribe: subscribed })
  const subscribe = (notify: () => void) => source.store.subscribe(notify)
  const snapshot = () => source.store.getSnapshot()
  function Indicator({ wide = true, hidden = false, dictionary = zh }: {
    wide?: boolean
    hidden?: boolean
    dictionary?: typeof zh | typeof en
  }) {
    const state = useSyncExternalStore(subscribe, snapshot)
    return <DesktopUpdateIndicator wide={wide} hidden={hidden} t={makeTranslate(dictionary)} view={state}
      onOpen={(kind) => { source.open(kind) }} />
  }
  const view = render(<Indicator />)
  const unmount = view.unmount
  view.unmount = () => { source.dispose(); unmount() }
  return { open, check, restart, setPreferences, subscribed, status, unsubscribe, view, Indicator, source, snapshot,
    emit: async (state: DesktopUpdatePresentation) => { await act(async () => { listener?.(state) }) } }
}

async function tooltip(): Promise<string | null> {
  fireEvent.focus(screen.getByRole('button'))
  return (await screen.findByRole('tooltip')).textContent
}

it('renders nothing outside the Desktop carrier', () => {
  const source = new DesktopUpdateSource(undefined)
  const view = render(<DesktopUpdateIndicator wide hidden={false} t={makeTranslate(zh)}
    view={source.store.getSnapshot()} onOpen={() => {}} />)
  source.open('core')
  source.check()
  source.restart()
  source.setPreferences({ composerHint: false })
  source.dispose()
  expect(source.store.getSnapshot()).toEqual({ failed: false })
  expect(view.container.innerHTML).toBe('')
})

describe('sidebar update selection', () => {
  const policies = (runtimePolicy: DesktopUpdatePreferences['runtimePolicy'], corePolicy = runtimePolicy) =>
    ({ ...PREFERENCES, runtimePolicy, corePolicy })

  it.each<[string, Partial<DesktopUpdatePresentation>, 'runtime' | 'core' | undefined]>([
    ['nothing while both are current', {}, undefined],
    ['the installing update before a ready one', { runtime: item('installing'), core: item('ready') }, 'runtime'],
    ['the core before the runtime when both are ready', { runtime: item('ready'), core: item('waiting') }, 'core'],
    ['a ready runtime before a core download', { runtime: item('ready'), core: item('downloading') }, 'runtime'],
    ['a visible core download before an available runtime', { runtime: item('available'), core: item('verifying') }, 'core'],
    ['the runtime before the core when both are available', { runtime: item('available'), core: item('available') }, 'runtime'],
    ['an available core before a runtime failure', { runtime: item('error'), core: item('available') }, 'core'],
    ['a failure before a check', { runtime: item('checking'), core: item('error') }, 'core'],
    ['a check when nothing else is happening', { core: item('checking') }, 'core'],
    ['a manual download', { runtime: item('downloading'), preferences: policies('manual') }, 'runtime'],
    ['nothing during background downloads', {
      runtime: item('downloading'), core: item('verifying'), preferences: policies('automatic', 'download'),
    }, undefined],
    ['an available core behind a background runtime download', {
      runtime: item('downloading'), core: item('available'), preferences: policies('download', 'manual'),
    }, 'core'],
  ])('shows %s', (_, over, expected) => {
    expect(selectDesktopUpdate({ ...idle, ...over })?.kind).toBe(expected)
  })

  it('shows core downloads when the distribution offers neither hot updates nor preferences', () => {
    expect(selectDesktopUpdate({ core: item('downloading') })).toEqual({ kind: 'core', item: item('downloading') })
  })

  it('reports an installation of either update', () => {
    expect(isInstalling(undefined)).toBe(false)
    expect(isInstalling(idle)).toBe(false)
    expect(isInstalling({ core: IDLE })).toBe(false)
    expect(isInstalling({ ...idle, runtime: item('installing') })).toBe(true)
    expect(isInstalling({ core: item('installing') })).toBe(true)
  })
})

it('keeps the newest event, hides for connection priority, and invokes only the shell action', async () => {
  const f = fixture()
  try {
    await f.emit(available)
    await act(async () => { f.status.resolve(idle) })
    fireEvent.click(screen.getByRole('button', { name: '新版本' }))
    await act(async () => {})
    expect(f.open).toHaveBeenLastCalledWith('core')
    f.view.rerender(<f.Indicator hidden />)
    expect(screen.queryByRole('button')).toBeNull()
    await f.emit({ ...idle, core: item('downloading', { percent: 58 }) })
    f.view.rerender(<f.Indicator />)
    expect(screen.getByRole('button', { name: '58%' }).getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: '58%' }))
    await act(async () => {})
    expect(f.open).toHaveBeenCalledTimes(2)
    await f.emit({ ...idle, core: item('error', { failure: 'download' }) })
    expect(screen.getByRole('button', { name: '重试更新' })).toBeTruthy()
    expect(await tooltip()).toBe('核心更新：1.0.1\n下载更新失败，请重试。')
    f.view.rerender(<f.Indicator wide={false} />)
    expect(screen.queryByRole('button')).toBeNull()
  } finally { f.view.unmount(); f.status.resolve(available) }
  expect(f.subscribed).toHaveBeenCalledOnce()
  expect(f.unsubscribe).toHaveBeenCalledOnce()
})

it('keeps bridge failures actionable and ignores status completion after unmount', async () => {
  const f = fixture()
  await act(async () => { f.status.reject(new Error('IPC unavailable')) })
  f.open.mockRejectedValueOnce(new Error('IPC unavailable'))
  fireEvent.click(screen.getByRole('button', { name: '重试更新' }))
  expect(f.open).toHaveBeenLastCalledWith('core')
  await act(async () => {})
  expect(f.snapshot()).toEqual({ failed: true, failedAction: 'core' })
  f.view.unmount()
  const late = fixture()
  late.view.unmount()
  await act(async () => { late.status.resolve(available) })
  expect(late.unsubscribe).toHaveBeenCalledOnce()
  const rejected = fixture()
  rejected.view.unmount()
  await act(async () => { rejected.status.reject(new Error('IPC unavailable')) })
  expect(rejected.snapshot()).toEqual({ failed: false })
})

it('accepts initial status, coalesces actions, and ignores late events and action rejection after disposal', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<undefined>()
  try {
    await act(async () => { f.status.resolve(available) })
    expect(screen.getByRole('button', { name: '新版本' })).toBeTruthy()
    for (const phase of ['checking', 'verifying', 'installing'] as const) {
      await f.emit({ ...idle, core: item(phase) })
      fireEvent.click(screen.getByRole('button'))
      f.source.open('core')
    }
    expect(f.open).not.toHaveBeenCalled()
    // 一类更新安装时会替换 Host，另一类更新和重启都不能同时开始。
    f.source.open('runtime')
    f.source.restart()
    expect(f.open).not.toHaveBeenCalled()
    expect(f.restart).not.toHaveBeenCalled()
    await f.emit({ ...available, runtime: item('installing') })
    f.source.open('core')
    expect(f.open).not.toHaveBeenCalled()
    await f.emit(available)
    f.open.mockImplementationOnce(() => pending.promise)
    act(() => { f.source.open('core'); f.source.open('core'); f.source.open('runtime'); f.source.restart() })
    expect(f.open).toHaveBeenCalledOnce()
    expect(f.restart).not.toHaveBeenCalled()
    const state = f.snapshot()
    f.view.unmount()
    f.source.open('core')
    await f.emit({ ...idle, core: item('error', { failure: 'install' }) })
    await act(async () => { pending.reject(new Error('late IPC failure')) })
    expect(f.snapshot()).toBe(state)
  } finally { pending.resolve(undefined); f.status.resolve(available) }
})

it('keeps an event newer than the initial status and an initial-status failure', async () => {
  const f = fixture()
  try {
    await f.emit(available)
    await act(async () => { f.status.reject(new Error('stale initial request')) })
    expect(f.snapshot().failed).toBe(false)
  } finally { f.view.unmount(); f.status.resolve(available) }
})

it('restarts through the shell and reports a bridge failure separately from both updates', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<undefined>()
  try {
    await f.emit(idle)
    f.restart.mockImplementationOnce(() => pending.promise)
    act(() => { f.source.restart(); f.source.restart(); f.source.open('core') })
    expect(f.restart).toHaveBeenCalledOnce()
    expect(f.open).not.toHaveBeenCalled()
    expect(f.snapshot().opening).toBe('restart')
    await act(async () => { pending.reject(new Error('IPC unavailable')) })
    expect(f.snapshot()).toEqual({ failed: true, failedAction: 'restart', presentation: idle })
    expect(screen.getByRole('button', { name: '重试更新' })).toBeTruthy()
    // 重启没有对应的更新行，下一次状态推送后只显示更新本身的状态。
    await f.emit(idle)
    expect(f.snapshot()).toEqual({ failed: false, presentation: idle })
    // `/restart` 先下载更新时，进度可以打开查看。
    f.restart.mockImplementationOnce(() => new Promise(() => {}))
    act(() => { f.source.restart() })
    await f.emit({ ...idle, runtime: item('downloading') })
    expect(f.snapshot().opening).toBeUndefined()
  } finally { f.view.unmount(); f.status.resolve(idle) }
})

it('checks both updates once at a time and attributes a failure to the row that asked', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<undefined>()
  try {
    await f.emit(idle)
    f.check.mockImplementationOnce(() => pending.promise)
    act(() => { f.source.check('runtime'); f.source.check('core') })
    expect(f.check).toHaveBeenCalledOnce()
    await act(async () => { pending.reject(new Error('IPC unavailable')) })
    expect(f.snapshot()).toMatchObject({ failed: true, failedAction: 'runtime' })
    // 另一类更新的进度不清除这一行的失败；这一类更新有新进展后清除。
    await f.emit({ ...idle, core: item('downloading', { percent: 3 }) })
    expect(f.snapshot()).toMatchObject({ failed: true, failedAction: 'runtime' })
    await f.emit({ ...idle, runtime: item('checking') })
    expect(f.snapshot()).toMatchObject({ failed: false })
    expect(f.snapshot().failedAction).toBeUndefined()
    f.check.mockRejectedValueOnce(new Error('IPC unavailable'))
    await act(async () => { f.source.check() })
    expect(f.snapshot().failedAction).toBe('core')
    f.check.mockResolvedValueOnce()
    await act(async () => { f.source.check('runtime') })
    expect(f.snapshot().failed).toBe(false)
    const late = Promise.withResolvers<undefined>()
    f.check.mockImplementationOnce(() => late.promise)
    f.source.check()
    f.source.dispose()
    await act(async () => { late.reject(new Error('late IPC failure')) })
    expect(f.snapshot().failed).toBe(false)
  } finally { pending.resolve(undefined); f.view.unmount(); f.status.resolve(idle) }
})

it('saves only changed preferences and keeps the pushed values authoritative', async () => {
  const f = fixture()
  const saving = Promise.withResolvers<undefined>()
  try {
    f.source.setPreferences({ composerHint: false })
    await f.emit({ core: IDLE })
    f.source.setPreferences({ composerHint: false })
    await f.emit(idle)
    f.source.setPreferences({ idle: 'quiet' })
    expect(f.setPreferences).not.toHaveBeenCalled()
    f.setPreferences.mockImplementationOnce(() => saving.promise)
    act(() => { f.source.setPreferences({ idle: 'night', composerHint: true }); f.source.setPreferences({ composerHint: false }) })
    expect(f.setPreferences).toHaveBeenCalledExactlyOnceWith({ idle: 'night', composerHint: true })
    expect(f.snapshot()).toMatchObject({ saving: 'saving', savingKeys: ['idle'], presentation: { preferences: { idle: 'quiet' } } })
    await act(async () => { saving.resolve(undefined) })
    expect(f.snapshot().saving).toBe('saved')
    f.setPreferences.mockRejectedValueOnce(new Error('disk full'))
    await act(async () => { f.source.setPreferences({ awayMinutes: 30 }) })
    expect(f.snapshot()).toMatchObject({ saving: 'failed', savingKeys: ['awayMinutes'], failed: false })
    for (const settle of ['resolve', 'reject'] as const) {
      const other = fixture()
      const late = Promise.withResolvers<undefined>()
      await other.emit(idle)
      other.setPreferences.mockImplementationOnce(() => late.promise)
      other.source.setPreferences({ awayMinutes: 5 })
      other.view.unmount()
      await act(async () => { if (settle === 'resolve') late.resolve(undefined); else late.reject(new Error('late IPC failure')) })
      expect(other.snapshot().saving).toBe('saving')
      other.status.resolve(idle)
    }
  } finally { saving.resolve(undefined); f.view.unmount(); f.status.resolve(idle) }
})

it('renders the same semantic update in the active Web locale', async () => {
  const f = fixture()
  try {
    await f.emit(available)
    expect(screen.getByRole('button', { name: '新版本' })).toBeTruthy()
    f.view.rerender(<f.Indicator dictionary={en} />)
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy()
    await f.emit({ ...idle, runtime: item('available') })
    expect(screen.getByRole('button', { name: 'Download hot update' })).toBeTruthy()
  } finally { f.view.unmount(); f.status.resolve(available) }
})

it('shows fallback progress and error details when the shell omits optional fields', async () => {
  const f = fixture()
  try {
    await f.emit({ core: { current: '1.0.0', phase: 'downloading' } })
    expect(screen.getByRole('button', { name: '0%' })).toBeTruthy()
    expect(await tooltip()).toBe('核心更新\n正在下载：0%')
    await f.emit({ core: { current: '1.0.0', phase: 'error' } })
    expect(await tooltip()).toBe('核心更新\n安装更新失败，请稍后重试。')
    await f.emit({ core: { current: '1.0.0', phase: 'waiting' } })
    expect(await tooltip()).toBe('核心更新\n等待空闲\n点击可选择立即更新')
  } finally { f.view.unmount(); f.status.resolve(idle) }
})

it.each([
  ['checking', '正在检查更新…', 'Checking for updates…'],
  ['verifying', '正在校验更新文件…', 'Verifying update files…'],
  ['installing', '正在准备重启…', 'Preparing to restart…'],
] as const)('names the state on the button and the update in the tooltip during %s', async (phase, chinese, english) => {
  const f = fixture()
  try {
    await f.emit({ ...idle, runtime: item(phase, { version: '0.1.7-alpha.2' }) })
    expect(screen.getByRole('button', { name: chinese }).getAttribute('aria-disabled')).toBe('true')
    expect(await tooltip()).toBe('热更新：0.1.7-alpha.2')
    f.view.rerender(<f.Indicator dictionary={en} />)
    expect(screen.getByRole('button', { name: english }).getAttribute('aria-description')).toBe('Hot update: 0.1.7-alpha.2')
  } finally { f.view.unmount(); f.status.resolve(idle) }
})

it('localizes fullscreen timeout guidance and preserves the retry action', async () => {
  const f = fixture()
  const copy: string[] = []
  try {
    await f.emit({ ...idle, core: item('error', { failure: 'fullscreen-timeout' }) })
    for (const dictionary of [zh, en]) {
      f.view.rerender(<f.Indicator dictionary={dictionary} />)
      copy.push(await tooltip() ?? '')
    }
    expect(copy).toMatchInlineSnapshot(`
      [
        "核心更新：1.0.1
      无法退出全屏，请退出全屏后重试更新",
        "Core update: 1.0.1
      Could not exit fullscreen. Exit fullscreen, then retry the update.",
      ]
    `)
    fireEvent.click(screen.getByRole('button'))
    expect(f.open).toHaveBeenCalledExactlyOnceWith('core')
  } finally { f.view.unmount(); f.status.resolve(available) }
})

it('says what a pending update waits for and offers to update now', async () => {
  const f = fixture()
  try {
    await f.emit({ ...idle, preferences: { ...PREFERENCES, runtimePolicy: 'automatic' }, runtime: item('waiting', { version: '1.2.3-rc.1' }),
      activity: { agents: 2, held: 0, tasks: 1, terminals: true } })
    const pending = screen.getByRole('button', { name: '待更新' })
    const detail = await tooltip()
    expect(pending.getAttribute('aria-description')).toBe(detail)
    expect(detail).toMatchInlineSnapshot(`
      "热更新：1.2.3-rc.1
      等待空闲：2 个 Agent、1 个后台任务、终端命令
      点击可选择立即更新"
    `)
    fireEvent.click(pending)
    expect(f.open).toHaveBeenCalledExactlyOnceWith('runtime')
    await act(async () => {})
    f.view.rerender(<f.Indicator dictionary={en} />)
    expect(screen.getByRole('button', { name: 'Update pending' }).getAttribute('aria-description'))
      .toBe('Hot update: 1.2.3-rc.1\nWaiting for idle: 2 agents, 1 background task, terminal commands\nSelect to update now instead.')
  } finally { f.view.unmount(); f.status.resolve(idle) }
})

it('keeps a configuration error actionable while download progress continues', async () => {
  const f = fixture()
  await f.emit({ ...idle, configurationError: 'format' })
  expect(await tooltip()).toBe('更新已暂停：配置文件格式有误')
  fireEvent.click(screen.getByRole('button', { name: '配置不可用' }))
  await act(async () => {})
  expect(f.open).toHaveBeenCalledExactlyOnceWith('core')
  // 配置错误时桌面壳只说明原因，因此检查和校验不阻止打开。
  await f.emit({ ...idle, core: item('checking'), configurationError: 'cleanup' })
  fireEvent.click(screen.getByRole('button', { name: '配置不可用' }))
  await act(async () => {})
  expect(f.open).toHaveBeenCalledTimes(2)
  f.view.unmount()
  f.status.resolve(idle)
})

it('opens download status while the original download action remains pending and coalesces status clicks', async () => {
  const f = fixture()
  const download = Promise.withResolvers<undefined>()
  const statusDialog = Promise.withResolvers<undefined>()
  try {
    await act(async () => { f.status.resolve(available) })
    f.open.mockImplementationOnce(() => download.promise).mockImplementationOnce(() => statusDialog.promise)
    fireEvent.click(screen.getByRole('button', { name: '新版本' }))
    await f.emit({ ...available, runtime: item('available') })
    expect(f.snapshot().opening).toBe('core')
    await f.emit({ ...idle, core: item('downloading', { percent: 12 }) })
    const progress = screen.getByRole('button', { name: '12%' })
    fireEvent.click(progress)
    fireEvent.click(progress)
    expect(f.open).toHaveBeenCalledTimes(2)
    await act(async () => { download.reject(new Error('superseded by the progress window')) })
    expect(progress.getAttribute('aria-disabled')).toBe('true')
    await f.emit({ ...idle, core: item('downloading', { percent: 13 }) })
    expect(f.snapshot()).toMatchObject({ failed: false, opening: 'core' })
    await act(async () => { statusDialog.resolve(undefined) })
    expect(progress.getAttribute('aria-disabled')).toBe('false')
  } finally {
    f.view.unmount()
    download.resolve(undefined)
    statusDialog.resolve(undefined)
  }
})
