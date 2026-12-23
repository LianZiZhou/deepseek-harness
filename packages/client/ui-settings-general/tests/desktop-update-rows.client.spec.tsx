// @vitest-environment jsdom
/** 热更新、核心更新和输入框提示的设置行：每个阶段的状态文字与按钮、两个开关组成的策略、失败的归属。 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import {
  allowAllAccess, bindSnapshotSelector, contextMenuHook, makeTranslate, responsiveHooks, themeHooks,
} from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { act, type ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerHintRow, CoreUpdateRow, HotUpdateRow, type DesktopUpdateRowProps } from '../src/client/DesktopUpdateRows.tsx'
import { IdleConditionRow } from '../src/client/IdleConditionRow.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import type {
  DesktopUpdateFailureKind, DesktopUpdateItem, DesktopUpdatePreferences, DesktopUpdatePresentation, DesktopUpdateView,
} from '../src/types.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const PREFERENCES: DesktopUpdatePreferences = {
  runtimePolicy: 'automatic', corePolicy: 'manual', idle: 'quiet', awayMinutes: 10, nightStartHour: 2, nightEndHour: 6, composerHint: true,
}
const IDLE: DesktopUpdateItem = { current: '1.0.0', phase: 'idle' }

function item(phase: DesktopUpdateItem['phase'], extra: Partial<DesktopUpdateItem> = {}): DesktopUpdateItem {
  return { current: '1.0.0', phase, version: '1.0.1', ...extra }
}

function presentation(
  over: Partial<DesktopUpdatePresentation> = {}, preferences: Partial<DesktopUpdatePreferences> = {},
): DesktopUpdatePresentation {
  return { runtime: IDLE, core: IDLE, preferences: { ...PREFERENCES, ...preferences }, ...over }
}

const unusedHook = (() => { throw new Error('unused by the update rows') }) as never
const standard = {
  useSessions: unusedHook, useSessionStatus: unusedHook, usePanelInfo: unusedHook, useSessionRetainInfo: unusedHook,
  useResource: unusedHook, useWorkspaces: unusedHook, ...allowAllAccess, useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
}

function mount(Row: ComponentType<DesktopUpdateRowProps>, initial: DesktopUpdateView, dictionary: Record<string, string> = zh) {
  const store = createSnapshotStore(initial)
  const actions = { checkUpdates: vi.fn(), openUpdate: vi.fn(), setUpdatePreferences: vi.fn() }
  const view = render(<Row {...standard} {...actions} t={makeTranslate(dictionary)} useDesktopUpdate={bindSnapshotSelector(store)} />)
  return { ...actions, view, show: (next: DesktopUpdateView) => { act(() => { store.set(next) }) } }
}

function shown(state: DesktopUpdatePresentation, view: Partial<DesktopUpdateView> = {}): DesktopUpdateView {
  return { failed: false, presentation: state, ...view }
}

describe('update tracks', () => {
  it('stays absent before the shell reports and hides hot updates the distribution does not support', () => {
    const hot = mount(HotUpdateRow, { failed: false })
    expect(hot.view.container.innerHTML).toBe('')
    hot.show(shown({ core: IDLE }))
    expect(hot.view.container.innerHTML).toBe('')
    hot.view.unmount()
    const core = mount(CoreUpdateRow, { failed: false })
    expect(core.view.container.innerHTML).toBe('')
    core.show(shown({ core: IDLE }))
    expect(screen.getByRole('group', { name: '核心更新' })).toBeTruthy()
    // 没有偏好的发行版只能手动更新。
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it.each<[DesktopUpdateItem, string, string, string, 'check' | 'open' | 'busy']>([
    [IDLE, '已是最新', '检查更新', '检查更新', 'check'],
    [{ ...IDLE, phase: 'checking' }, '正在检查更新…', '检查更新', '检查更新', 'busy'],
    [item('available'), '可更新到 1.0.1', '下载', '下载', 'open'],
    [item('downloading', { percent: 42 }), '正在下载 1.0.1 · 42%', '查看进度', '查看进度', 'open'],
    [item('verifying'), '正在校验 1.0.1', '查看进度', '查看进度', 'busy'],
    [item('ready'), '1.0.1 已就绪', '立即应用', '安装并重启', 'open'],
    [item('waiting'), '1.0.1 已就绪 · 等待空闲', '立即应用', '安装并重启', 'open'],
    [item('installing'), '正在准备重启…', '立即应用', '安装并重启', 'busy'],
    [item('error', { failure: 'install-network' }), '安装更新失败，请检查网络连接后重试。', '重试', '重试', 'open'],
    // 桌面壳没有给出版本和进度时，文字仍然完整。
    [{ ...IDLE, phase: 'downloading' }, '正在下载 新版本 · 0%', '查看进度', '查看进度', 'open'],
  ])('shows %j with its next action', (state, status, hotAction, coreAction, effect) => {
    for (const [Row, kind, title, action] of [[HotUpdateRow, 'runtime', '热更新', hotAction], [CoreUpdateRow, 'core', '核心更新', coreAction]] as const) {
      const row = mount(Row, shown(presentation({ [kind]: state })))
      const button = within(screen.getByRole('group', { name: title })).getByRole('button', { name: action })
      const line = document.getElementById(button.getAttribute('aria-describedby')!)!
      expect(line.textContent).toBe(`当前版本 1.0.0 · ${status}`)
      expect(within(line).queryByRole('alert')?.textContent ?? null).toBe(state.phase === 'error' ? status : null)
      expect(button.getAttribute('aria-disabled')).toBe(String(effect === 'busy'))
      fireEvent.click(button)
      expect(row.checkUpdates.mock.calls).toEqual(effect === 'check' ? [[kind]] : [])
      expect(row.openUpdate.mock.calls).toEqual(effect === 'open' ? [[kind]] : [])
      row.view.unmount()
    }
  })

  it('pauses both rows on a configuration error and keeps the explanation reachable', () => {
    const row = mount(CoreUpdateRow, shown(presentation({ core: item('checking'), configurationError: 'format' })))
    expect(screen.getByText(/更新已暂停/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    const details = screen.getByRole('button', { name: '查看详情' })
    expect(details.getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(details)
    expect(row.openUpdate).toHaveBeenCalledExactlyOnceWith('core')
  })

  it('shows a bridge failure only on the row that asked and holds both buttons during an operation', () => {
    const row = mount(HotUpdateRow, shown(presentation(), { failed: true, failedAction: 'core' }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { failed: true, failedAction: 'runtime' }))
    expect(screen.getByRole('alert').textContent).toBe('操作未完成，请重试')
    row.show(shown(presentation(), { opening: 'core' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true')
  })

  it.each([[HotUpdateRow, 'runtimePolicy', '空闲时自动应用'], [CoreUpdateRow, 'corePolicy', '空闲时自动安装']] as const)(
    'combines the two switches of %o into one policy', (Row, key, applyName) => {
      const row = mount(Row, shown(presentation({}, { [key]: 'manual' })))
      const download = screen.getByRole('switch', { name: '自动下载' })
      const apply = screen.getByRole('switch', { name: applyName })
      const state = () => [download, apply].map(control => control.getAttribute('aria-checked'))
      expect(state()).toEqual(['false', 'false'])
      expect(apply.hasAttribute('disabled')).toBe(true)
      fireEvent.click(download)
      expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ [key]: 'download' })
      row.show(shown(presentation({}, { [key]: 'download' })))
      expect(state()).toEqual(['true', 'false'])
      fireEvent.click(apply)
      expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ [key]: 'automatic' })
      row.show(shown(presentation({}, { [key]: 'automatic' })))
      expect(state()).toEqual(['true', 'true'])
      fireEvent.click(apply)
      expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ [key]: 'download' })
      fireEvent.click(download)
      expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ [key]: 'manual' })
      expect(row.setUpdatePreferences).toHaveBeenCalledTimes(4)
    })

  it('ignores the switches while saving and explains a failed save on the affected row', () => {
    const row = mount(CoreUpdateRow, shown(presentation(), { saving: 'saving', savingKeys: ['corePolicy'] }))
    fireEvent.click(screen.getByRole('switch', { name: '自动下载' }))
    expect(row.setUpdatePreferences).not.toHaveBeenCalled()
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['runtimePolicy'] }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { saving: 'failed' }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['corePolicy'] }))
    expect(screen.getByRole('alert').textContent).toBe('未能保存更新设置，请重试')
  })

  it.each<[Partial<DesktopUpdatePresentation>, Partial<DesktopUpdatePreferences>, string, string]>([
    [{ activity: { agents: 1, held: 0, tasks: 2, terminals: false } }, {}, '等待空闲：1 个 Agent、2 个后台任务', 'Waiting for idle: 1 agent, 2 background tasks'],
    [{ activity: { agents: 3, held: 1, tasks: 0, terminals: true } }, { idle: 'safe-point' }, '等待空闲：1/3 个 Agent 已暂停、终端命令', 'Waiting for idle: 1 of 3 agents paused, terminal commands'],
    [{ activity: { agents: 0, held: 0, tasks: 0, terminals: false } }, { idle: 'away', awayMinutes: 30 }, '等待空闲：30 分钟无操作', 'Waiting for idle: 30 minutes without input'],
    [{}, { idle: 'night' }, '等待空闲：02:00 至 06:00', 'Waiting for idle: 02:00 to 06:00'],
    [{}, { idle: 'night', nightEndHour: 2 }, '等待空闲', 'Waiting for idle'],
  ])('says what a waiting update waits for: %j %j', (over, preferences, chinese, english) => {
    for (const [dictionary, expected] of [[zh, chinese], [en, english]] as const) {
      const row = mount(HotUpdateRow, shown(presentation({ runtime: item('waiting'), ...over }, preferences)), dictionary)
      expect(row.view.container.textContent).toContain(`${makeTranslate(dictionary)('desktop.update.status.ready', { version: '1.0.1' })} · ${expected}`)
      row.view.unmount()
    }
  })

  it('names every failure kind with its own guidance in all eight languages', () => {
    const kinds: readonly DesktopUpdateFailureKind[] = ['configuration', 'check', 'check-network', 'download', 'download-network', 'download-space',
      'download-permission', 'download-busy', 'install', 'install-network', 'stop-failed', 'tasks-unavailable', 'fullscreen-timeout']
    for (const dictionary of [zh, en, ja, es, fr, de, ru, pt]) {
      const row = mount(CoreUpdateRow, shown(presentation()), dictionary)
      const messages = kinds.map((failure) => {
        row.show(shown(presentation({ core: item('error', { failure }) })))
        return screen.getByRole('alert').textContent
      })
      expect(new Set(messages).size).toBe(kinds.length)
      expect(messages.every(message => message !== null && !message.includes('desktop.'))).toBe(true)
      row.view.unmount()
    }
  })
})

describe('composer hint switch', () => {
  it('saves the choice and reports a failed save beside the switch', () => {
    const row = mount(ComposerHintRow, shown({ core: IDLE }))
    expect(row.view.container.innerHTML).toBe('')
    row.show(shown(presentation()))
    const toggle = screen.getByRole('switch', { name: '在输入框下方提示更新' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(row.setUpdatePreferences).toHaveBeenCalledExactlyOnceWith({ composerHint: false })
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['idle'] }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['composerHint'] }))
    expect(screen.getByRole('alert').textContent).toBe('未能保存更新设置，请重试')
  })
})

describe('idle condition', () => {
  const card = (name: string) => screen.getByRole('radio', { name })
  const playing = () => [...document.querySelectorAll('[data-condition]')]
    .filter(element => element.querySelector('[data-playing]') !== null).map(element => element.getAttribute('data-condition'))

  it('offers five described conditions with one selected and marks the default', () => {
    const row = mount(IdleConditionRow, shown({ core: IDLE }))
    expect(row.view.container.innerHTML).toBe('')
    row.show(shown(presentation()))
    const group = screen.getByRole('radiogroup', { name: '空闲条件' })
    expect(within(group).getAllByRole('radio').map(radio => [
      radio.getAttribute('data-condition'), radio.getAttribute('aria-checked'), radio.getAttribute('tabindex'),
      document.getElementById(radio.getAttribute('aria-describedby')!)!.textContent,
    ])).toEqual([
      ['agents', 'false', '-1', zh['desktop.idle.agents.description']],
      ['quiet', 'true', '0', zh['desktop.idle.quiet.description']],
      ['safe-point', 'false', '-1', zh['desktop.idle.safe-point.description']],
      ['away', 'false', '-1', '全部任务结束，且 10 分钟没有键盘和鼠标操作'],
      ['night', 'false', '-1', '全部任务结束，且时间在 02:00 至 06:00 之间'],
    ])
    expect(within(card('全部任务结束后')).getByText('默认')).toBeTruthy()
    // 参数只在所选条件需要时出现。
    expect(screen.queryByRole('button', { name: /无操作时长|开始时间/ })).toBeNull()
    fireEvent.click(card('所有 Agent 完成后'))
    expect(row.setUpdatePreferences).toHaveBeenCalledExactlyOnceWith({ idle: 'agents' })
  })

  it('selects and focuses the neighbouring condition with the arrow keys', () => {
    const row = mount(IdleConditionRow, shown(presentation()))
    for (const [key, target, idle] of [
      ['ArrowRight', 'Agent 到安全点时', 'safe-point'], ['ArrowDown', 'Agent 到安全点时', 'safe-point'],
      ['ArrowLeft', '所有 Agent 完成后', 'agents'], ['ArrowUp', '所有 Agent 完成后', 'agents'],
    ] as const) {
      expect(fireEvent.keyDown(card('全部任务结束后'), { key })).toBe(false)
      expect(document.activeElement).toBe(card(target))
      expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ idle })
    }
    fireEvent.keyDown(card('所有 Agent 完成后'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(card('夜间时段内'))
    fireEvent.keyDown(card('夜间时段内'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(card('所有 Agent 完成后'))
    row.setUpdatePreferences.mockClear()
    expect(fireEvent.keyDown(card('全部任务结束后'), { key: 'Tab' })).toBe(true)
    row.show(shown(presentation(), { saving: 'saving', savingKeys: ['idle'] }))
    card('全部任务结束后').focus()
    fireEvent.keyDown(card('全部任务结束后'), { key: 'ArrowRight' })
    fireEvent.click(card('夜间时段内'))
    expect(row.setUpdatePreferences).not.toHaveBeenCalled()
    expect(card('全部任务结束后').getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(card('全部任务结束后'))
  })

  it('plays the selected, hovered, and keyboard-focused previews and holds the rest', () => {
    const focusVisible = vi.spyOn(HTMLElement.prototype, 'matches').mockReturnValue(true)
    mount(IdleConditionRow, shown(presentation()))
    expect(playing()).toEqual(['quiet'])
    const target = card('离开电脑后')
    fireEvent.pointerEnter(target, { pointerType: 'mouse' })
    expect(playing()).toEqual(['quiet', 'away'])
    fireEvent.pointerLeave(target)
    fireEvent.focus(target)
    expect(playing()).toEqual(['quiet', 'away'])
    fireEvent.blur(target)
    expect(playing()).toEqual(['quiet'])
    focusVisible.mockReturnValue(false)
    fireEvent.focus(target)
    expect(playing()).toEqual(['quiet'])
  })

  it('keeps the drawings and the legend out of the accessibility tree and free of fixed text', () => {
    mount(IdleConditionRow, shown(presentation()), en)
    for (const radio of screen.getAllByRole('radio')) {
      const preview = radio.firstElementChild!
      expect(preview.getAttribute('aria-hidden')).toBe('true')
      expect(preview.textContent).toBe('')
    }
    expect(screen.getByText('Keyboard and mouse').parentElement!.getAttribute('aria-hidden')).toBe('true')
  })

  it('adjusts the minutes of the away condition', () => {
    const row = mount(IdleConditionRow, shown(presentation({}, { idle: 'away' })))
    fireEvent.click(screen.getByRole('button', { name: '无操作时长: 10 分钟' }))
    expect(screen.getAllByRole('menuitem').map(option => option.textContent)).toEqual(['5 分钟', '10 分钟', '15 分钟', '30 分钟', '60 分钟'])
    fireEvent.click(screen.getByRole('menuitem', { name: '30 分钟' }))
    expect(row.setUpdatePreferences).toHaveBeenCalledExactlyOnceWith({ awayMinutes: 30 })
  })

  it('adjusts the hours of the overnight condition, including a full day', () => {
    const row = mount(IdleConditionRow, shown(presentation({}, { idle: 'night' })))
    fireEvent.click(screen.getByRole('button', { name: '开始时间: 02:00' }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(24)
    fireEvent.click(screen.getByRole('menuitem', { name: '23:00' }))
    expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ nightStartHour: 23 })
    fireEvent.click(screen.getByRole('button', { name: '结束时间: 06:00' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '07:00' }))
    expect(row.setUpdatePreferences).toHaveBeenLastCalledWith({ nightEndHour: 7 })
    row.show(shown(presentation({}, { idle: 'night', nightStartHour: 0, nightEndHour: 0 })))
    expect(screen.getByText(zh['desktop.idle.night.wholeDay'])).toBeTruthy()
  })

  it('explains a failed save of the condition or its options', () => {
    const row = mount(IdleConditionRow, shown(presentation(), { saving: 'failed' }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['corePolicy'] }))
    expect(screen.queryByRole('alert')).toBeNull()
    row.show(shown(presentation(), { saving: 'failed', savingKeys: ['nightEndHour'] }))
    expect(screen.getByRole('alert').textContent).toBe('未能保存更新设置，请重试')
  })
})
