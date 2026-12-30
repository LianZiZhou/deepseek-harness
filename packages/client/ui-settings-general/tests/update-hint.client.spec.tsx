// @vitest-environment jsdom
/** 输入框下方的更新提示：每个阶段的文字、悬停说明、隐藏条件和点击。 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateHint } from '../src/client/UpdateHint.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import type { DesktopUpdateItem, DesktopUpdatePreferences, DesktopUpdatePresentation, DesktopUpdateView } from '../src/types.ts'

afterEach(cleanup)

const PREFERENCES: DesktopUpdatePreferences = {
  runtimePolicy: 'manual', corePolicy: 'manual', idle: 'quiet', awayMinutes: 10, nightStartHour: 2, nightEndHour: 6, composerHint: true,
}
const IDLE: DesktopUpdateItem = { current: '1.0.0', phase: 'idle' }

function item(phase: DesktopUpdateItem['phase'], extra: Partial<DesktopUpdateItem> = {}): DesktopUpdateItem {
  return { current: '1.0.0', phase, version: '1.0.1', ...extra }
}

function presentation(
  over: Partial<DesktopUpdatePresentation>, preferences: Partial<DesktopUpdatePreferences> = {},
): DesktopUpdatePresentation {
  return { runtime: IDLE, core: IDLE, preferences: { ...PREFERENCES, ...preferences }, ...over }
}

function hint(
  state: DesktopUpdatePresentation | undefined, dictionary: Record<string, string> = zh, view: Partial<DesktopUpdateView> = {},
) {
  const restart = vi.fn()
  const current: DesktopUpdateView = { failed: false, ...(state === undefined ? {} : { presentation: state }), ...view }
  const rendered = render(
    <UpdateHint useDesktopUpdate={select => select(current)} restart={restart} t={makeTranslate(dictionary)} />,
  )
  return { restart, rendered }
}

function name(): string | null {
  return screen.getByRole('button').getAttribute('aria-label')
}

async function tooltip(): Promise<readonly string[]> {
  vi.useFakeTimers()
  try {
    fireEvent.focus(screen.getByRole('button'))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const text = screen.getByRole('tooltip').textContent ?? ''
    expect(screen.getByRole('button').getAttribute('aria-description')).toBe(text)
    return text.split('\n')
  } finally { vi.useRealTimers() }
}

describe('update hint', () => {
  it.each<[string, DesktopUpdatePresentation]>([
    ['有可用更新 · /restart', presentation({ runtime: item('available') })],
    ['有可用更新 · /restart', presentation({ core: item('available') })],
    ['正在下载更新 42% · /restart', presentation({ runtime: item('downloading', { percent: 42 }) })],
    ['正在下载更新 0% · /restart', presentation({ core: item('downloading') })],
    ['正在校验更新 · /restart', presentation({ core: item('verifying') })],
    ['热更新已就绪 · /restart', presentation({ runtime: item('ready') })],
    ['核心更新已就绪 · /restart', presentation({ core: item('ready') })],
    ['有可用更新，空闲后应用 · /restart', presentation({ runtime: item('waiting') })],
    ['有可用更新，空闲后应用 · /restart', { core: item('waiting') }],
  ])('names the button %s', (expected, state) => {
    hint(state)
    expect(name()).toBe(expected)
    expect(screen.getByRole('button').textContent).toBe(expected.replace(' · ', '·'))
    // 进度变化不朗读。
    expect(document.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull()
  })

  it('follows the order in which /restart picks an update', () => {
    const state = (runtime: DesktopUpdateItem, core: DesktopUpdateItem) => presentation({ runtime, core })
    const cases: readonly [DesktopUpdatePresentation, string][] = [
      [state(item('ready'), item('ready')), '核心更新已就绪'],
      [state(item('ready'), item('downloading', { percent: 5 })), '热更新已就绪'],
      [state(item('available'), item('waiting')), '有可用更新，空闲后应用'],
      [state(item('downloading', { percent: 7 }), item('downloading', { percent: 5 })), '正在下载更新 7%'],
      [state(item('available'), item('downloading', { percent: 5 })), '正在下载更新 5%'],
      [state(item('error'), item('available')), '有可用更新'],
      [state(item('available'), item('checking')), '有可用更新'],
    ]
    for (const [value, expected] of cases) {
      hint(value)
      expect(name()).toBe(`${expected} · /restart`)
      cleanup()
    }
  })

  it('restarts on click and reports an operation in progress as unavailable', () => {
    const { restart } = hint(presentation({ runtime: item('ready') }))
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-disabled')).toBe('false')
    fireEvent.click(button)
    expect(restart).toHaveBeenCalledOnce()
    cleanup()
    hint(presentation({ runtime: item('ready') }), zh, { opening: 'restart' })
    expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true')
  })
})

describe('tooltip', () => {
  it('lists every pending version and what /restart does', async () => {
    hint(presentation({ runtime: item('ready'), core: item('available', { current: '1.0.0', version: '1.1.0' }) }))
    expect(await tooltip()).toEqual(['热更新：1.0.0 → 1.0.1', '核心更新：1.0.0 → 1.1.0', '输入 /restart 立即更新'])
  })

  it('omits a version that the carrier did not report', async () => {
    hint(presentation({ core: { current: '1.0.0', phase: 'available' } }))
    expect(await tooltip()).toEqual(['输入 /restart 下载并更新'])
  })

  it.each<[Partial<DesktopUpdatePreferences>, string, string]>([
    [{ idle: 'agents' }, '所有 Agent 完成后', '等待空闲'],
    [{ idle: 'quiet' }, '全部任务结束后', '等待空闲'],
    [{ idle: 'safe-point' }, 'Agent 完成当前步骤后', '等待空闲'],
    [{ idle: 'away' }, '离开电脑后', '等待空闲：10 分钟无操作'],
    [{ idle: 'night' }, '夜间时段内', '等待空闲：02:00 至 06:00'],
    [{ idle: 'night', nightStartHour: 4, nightEndHour: 4 }, '全部任务结束后', '等待空闲'],
  ])('names the chosen idle condition %o', async (preferences, condition, reason) => {
    hint(presentation({ runtime: item('waiting') }, preferences))
    expect(await tooltip()).toEqual(['热更新：1.0.0 → 1.0.1', `空闲条件：${condition}`, reason, '输入 /restart 立即更新'])
  })

  it('counts the work that the update waits for', async () => {
    hint(presentation({ runtime: item('waiting'), activity: { agents: 2, held: 0, tasks: 1, terminals: true } }))
    expect((await tooltip())[2]).toBe('等待空闲：2 个 Agent、1 个后台任务、终端命令')
  })

  it('keeps /restart literal in every language', async () => {
    for (const dictionary of [zh, en, ja, es, fr, de, ru, pt]) {
      hint(presentation({ runtime: item('waiting'), activity: { agents: 2, held: 1, tasks: 1, terminals: true } }), dictionary)
      expect(name()).toMatch(/ · \/restart$/)
      const lines = await tooltip()
      expect(lines).toHaveLength(4)
      expect(lines.at(-1)).toContain('/restart')
      expect(lines.join('\n')).not.toMatch(/\{\w+\}|desktop\./)
      cleanup()
    }
  })
})

describe('hidden', () => {
  it.each<[string, DesktopUpdatePresentation | undefined]>([
    ['before the carrier reports', undefined],
    ['without an update', presentation({})],
    ['without a hot update track', { core: IDLE }],
    ['while checking', presentation({ runtime: item('checking'), core: item('checking') })],
    ['after a failure', presentation({ runtime: item('error', { failure: 'download' }) })],
    ['while installing', presentation({ runtime: item('ready'), core: item('installing') })],
    ['when turned off in settings', presentation({ runtime: item('ready') }, { composerHint: false })],
    ['while updates are paused by a settings file error', presentation({ runtime: item('ready'), configurationError: 'format' })],
    ['during an automatic hot update download', presentation({ runtime: item('downloading', { percent: 3 }) }, { runtimePolicy: 'automatic' })],
    ['while verifying an automatic hot update download', presentation({ runtime: item('verifying') }, { runtimePolicy: 'download' })],
    ['during an automatic core update download', presentation({ core: item('downloading', { percent: 3 }) }, { corePolicy: 'download' })],
  ])('renders nothing %s', (_when, state) => {
    expect(hint(state).rendered.container.innerHTML).toBe('')
  })
})
