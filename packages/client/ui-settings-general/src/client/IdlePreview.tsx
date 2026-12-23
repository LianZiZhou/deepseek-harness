/**
 * 空闲条件的动态示意图：横向是时间，每行是一个参与者，最后一行是等待应用的更新。
 * 选中、悬停或聚焦的卡片循环播放；其余卡片和减少动态效果时停在播放完成的画面。
 */
import type { CSSProperties, ReactElement } from 'react'
import {
  IconAgentsOutlineRegular, IconCheckOutlineMedium, IconClockOutlineMedium, IconClockOutlineRegular, IconCloseOutlineMedium,
  IconCursorOutlineRegular, IconDarkOutlineMedium, IconDownloadOutlineRegular, IconLayersOutlineRegular, IconRefreshOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopIdleCondition } from '../types.ts'
import type { SettingsTranslate } from './update-copy.ts'
import css from './IdlePreview.module.css'

/** 时间轴上的一段，起止为 0 到 100 的百分比位置。 */
interface Span {
  readonly from: number
  readonly to: number
  /**
   * `step` 是 Agent 的一步，`task` 是后台任务，`input` 是一次键盘或鼠标操作；
   * `lost` 是被中断而没有执行的部分，`held` 是停在安全点的时间，`countdown` 是无操作计时，`night` 是夜间时段；
   * `waiting` 是更新就绪后的等待，`applied` 是新版本运行的时间。
   */
  readonly kind: 'step' | 'task' | 'input' | 'lost' | 'held' | 'countdown' | 'night' | 'waiting' | 'applied'
}

/** 时间轴上的一个结果，画在同一行前一段的末尾。 */
interface Mark {
  readonly at: number
  readonly kind: 'done' | 'cut' | 'held' | 'idle' | 'night'
}

interface Lane {
  readonly actor: 'agent' | 'task' | 'input' | 'clock'
  readonly spans: readonly Span[]
  readonly marks: readonly Mark[]
}

/** 一种空闲条件的画面：三行参与者和应用更新的时刻。 */
interface Scene {
  readonly lanes: readonly Lane[]
  readonly applyAt: number
}

/** 图例和图中共用的参与者图标。 */
const ACTOR_ICONS = {
  agent: IconAgentsOutlineRegular,
  task: IconLayersOutlineRegular,
  input: IconCursorOutlineRegular,
  clock: IconClockOutlineRegular,
  update: IconDownloadOutlineRegular,
} as const

/** `held` 由样式画成两条竖线；带圆框的暂停图标在 8px 下无法辨认。 */
const MARK_ICONS = {
  done: IconCheckOutlineMedium,
  cut: IconCloseOutlineMedium,
  held: undefined,
  idle: IconClockOutlineMedium,
  night: IconDarkOutlineMedium,
} as const

function spans(kind: Span['kind'], ...edges: readonly (readonly [number, number])[]): readonly Span[] {
  return edges.map(([from, to]) => ({ kind, from, to }))
}

const SCENES: Readonly<Record<DesktopIdleCondition, Scene>> = {
  'agents': {
    applyAt: 62,
    lanes: [
      { actor: 'agent', spans: spans('step', [0, 13], [13, 23], [23, 37]), marks: [{ at: 37, kind: 'done' }] },
      { actor: 'agent', spans: spans('step', [0, 9], [9, 25], [25, 38], [38, 50]), marks: [{ at: 50, kind: 'done' }] },
      { actor: 'task', spans: [...spans('task', [0, 62]), ...spans('lost', [73, 96])], marks: [{ at: 62, kind: 'cut' }] },
    ],
  },
  'quiet': {
    applyAt: 82,
    lanes: [
      { actor: 'agent', spans: spans('step', [0, 13], [13, 23], [23, 37]), marks: [{ at: 37, kind: 'done' }] },
      { actor: 'agent', spans: spans('step', [0, 9], [9, 25], [25, 38], [38, 50]), marks: [{ at: 50, kind: 'done' }] },
      { actor: 'task', spans: spans('task', [0, 70]), marks: [{ at: 70, kind: 'done' }] },
    ],
  },
  'safe-point': {
    applyAt: 60,
    lanes: [
      { actor: 'agent', spans: [...spans('step', [0, 13], [13, 25], [25, 43]), ...spans('held', [53, 70]), ...spans('step', [70, 82], [82, 90], [90, 100])],
        marks: [{ at: 43, kind: 'held' }] },
      { actor: 'agent', spans: [...spans('step', [0, 9], [9, 22], [22, 34]), ...spans('held', [44, 70]), ...spans('step', [70, 78], [78, 93], [93, 100])],
        marks: [{ at: 34, kind: 'held' }] },
      { actor: 'task', spans: spans('task', [0, 22]), marks: [{ at: 22, kind: 'done' }] },
    ],
  },
  'away': {
    applyAt: 84,
    lanes: [
      { actor: 'agent', spans: spans('step', [0, 9], [9, 20], [20, 30]), marks: [{ at: 30, kind: 'done' }] },
      { actor: 'task', spans: spans('task', [0, 24]), marks: [{ at: 24, kind: 'done' }] },
      { actor: 'input', spans: [...spans('input', [0, 7], [9, 13], [17, 26], [30, 34]), ...spans('countdown', [45, 80])], marks: [{ at: 34, kind: 'idle' }] },
    ],
  },
  'night': {
    applyAt: 78,
    lanes: [
      { actor: 'agent', spans: spans('step', [0, 9], [9, 20], [20, 30]), marks: [{ at: 30, kind: 'done' }] },
      { actor: 'task', spans: spans('task', [0, 40]), marks: [{ at: 40, kind: 'done' }] },
      { actor: 'clock', spans: spans('night', [64, 100]), marks: [{ at: 64, kind: 'night' }] },
    ],
  },
}

/** 位置以自定义属性传给样式，单位是时间轴宽度的百分比。 */
function place(position: { from?: number; to?: number; at?: number }): CSSProperties {
  return Object.fromEntries(Object.entries(position).map(([key, value]) => [`--${key}`, value]))
}

/**
 * @param props.condition - 要展示的空闲条件。
 * @param props.playing - 是否循环播放；停止时显示播放完成的画面。
 * @returns 对辅助技术隐藏的示意图；卡片的说明文字已描述同样的内容。
 */
export function IdlePreview({ condition, playing }: { condition: DesktopIdleCondition; playing: boolean }): ReactElement {
  const { lanes, applyAt } = SCENES[condition]
  const UpdateIcon = ACTOR_ICONS.update
  return <span className={css.preview} data-playing={playing || undefined} aria-hidden="true">
    <span className={css.actors}>
      {lanes.map((lane, index) => {
        const Icon = ACTOR_ICONS[lane.actor]
        return <span key={index} className={css.actor}><Icon size={12} /></span>
      })}
      <span className={css.actor} data-update=""><UpdateIcon size={12} /></span>
    </span>
    <span className={css.timeline}>
      {[...lanes, undefined].map((_, index) => <span key={index} className={css.track} />)}
      <span className={css.reveal}><span className={css.revealed}>
        {lanes.map((lane, index) => <span key={index} className={css.lane}>
          {lane.spans.map(({ kind, from, to }) => <span key={from} className={css.span} data-kind={kind} style={place({ from, to })} />)}
          {lane.marks.map(({ kind, at }) => {
            const Icon = MARK_ICONS[kind]
            return <span key={at} className={css.mark} data-kind={kind} style={place({ at })}>
              {Icon !== undefined && <Icon size={8} />}
            </span>
          })}
        </span>)}
        <span className={css.lane}>
          <span className={css.span} data-kind="waiting" style={place({ from: 0, to: applyAt })} />
          <span className={css.span} data-kind="applied" style={place({ from: applyAt, to: 100 })} />
        </span>
        <span className={css.moment} style={place({ at: applyAt })} />
      </span></span>
      <span className={css.playhead} />
      <span className={css.badgeWindow} style={place({ at: applyAt })}>
        <span className={css.ripple} />
        <span className={css.badge}><IconRefreshOutlineMedium size={10} /></span>
      </span>
    </span>
  </span>
}

const LEGEND_ACTORS = ['agent', 'task', 'input', 'clock', 'update'] as const satisfies readonly (keyof typeof ACTOR_ICONS)[]

/**
 * 卡片说明已包含同样的内容，因此图例只帮助看图，对辅助技术隐藏。
 * @param props.t - 当前语言的文案。
 * @returns 图中每一行和更新标记的含义，占用卡片网格的最后一格。
 */
export function IdlePreviewLegend({ t }: { t: SettingsTranslate }): ReactElement {
  return <div className={css.legend} aria-hidden="true">
    {LEGEND_ACTORS.map((actor) => {
      const Icon = ACTOR_ICONS[actor]
      return <span key={actor} className={css.legendItem}>
        <span className={css.actor} data-update={actor === 'update' ? '' : undefined}><Icon size={12} /></span>
        {t(`desktop.idle.legend.${actor}`)}
      </span>
    })}
    <span className={css.legendItem}>
      <span className={css.legendBadge}><IconRefreshOutlineMedium size={10} /></span>
      {t('desktop.idle.legend.applied')}
    </span>
  </div>
}
