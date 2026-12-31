/**
 * 会话日志里 `session-defaults/applied` 的记录，以及折叠它的 `sessionDefaults` 投影。
 * @module @deepseek-ai/dsh-session-defaults/session
 */
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { AppliedDefaults, SessionStart } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** 各层给空白会话的值变了；整体替换上一条记录。只写日志，模型看不到。 */
    'session-defaults/applied': AppliedDefaults
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    sessionDefaults: BlankSessionState | null
  }
}

/** 空白会话中，判断哪些值由用户自己改过所需的内容。 */
export interface BlankSessionState {
  /** 创建时记录的权限预设；没有记录时为 null。 */
  readonly initialPermission: string | null
  /** 会话是否记录过模型；没有时跟随默认模型。 */
  readonly modelRecorded: boolean
  readonly applied: AppliedDefaults | null
}

const routeSchema = z.object({ provider: z.string(), model: z.string() })

const appliedSchema: z.ZodType<AppliedDefaults> = z.object({
  agentPreset: z.string().exactOptional(),
  permission: z.string().exactOptional(),
  model: routeSchema.readonly().exactOptional(),
  reasoningEffort: routeSchema.extend({ effort: z.string() }).readonly().exactOptional(),
  startText: z.string().exactOptional(),
}).readonly()

const stateSchema: z.ZodType<BlankSessionState | null> = z.object({
  initialPermission: z.string().nullable(),
  modelRecorded: z.boolean(),
  applied: appliedSchema.nullable(),
}).readonly().nullable()

const viewSchema: z.ZodType<SessionStart | null> = z.object({ startText: z.string().exactOptional() }).readonly().nullable()

const BLANK: BlankSessionState = { initialPermission: null, modelRecorded: false, applied: null }

/** 空白会话的状态；第一轮开始后固定为 null，默认值从此与会话无关。 */
export const sessionDefaultsProjectionDefinition = {
  key: 'sessionDefaults',
  stateSchema,
  init: () => BLANK,
  apply: (state, event) => {
    if (state === null) return null
    switch (event.type) {
      case 'turn/start': return null
      case 'permission/preset': return state.initialPermission === null ? { ...state, initialPermission: event.data.preset } : state
      case 'model/selection': return state.modelRecorded ? state : { ...state, modelRecorded: true }
      case 'session-defaults/applied': return { ...state, applied: event.data }
      // 其他事件不影响默认值。
      default: return state
    }
  },
  wire: {
    viewSchema,
    view: (state) => {
      if (state === null) return null
      const startText = state.applied?.startText
      return startText === undefined ? {} : { startText }
    },
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'sessionDefaults', BlankSessionState | null>
