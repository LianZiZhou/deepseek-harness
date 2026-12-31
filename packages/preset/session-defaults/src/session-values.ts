/** 检查并写入会话的模式和权限。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-permission-presets'
import { sourcesOf } from './resolve.ts'
import { followChoice, isGiven, unchanged, type FollowedChoice } from './settle.ts'
import type { AppliedDefaults, ResolvedField, SkippedDefault } from './types.ts'

/** 判断模式或权限是否仍是各层给出的值所需的内容。 */
export interface LastChoice {
  readonly applied: AppliedDefaults
  /** 没有记录时视为未改动的值。 */
  readonly initial: string | null | undefined
}

/** 写入一个值的结果；值不能使用时带有说明。 */
export interface WrittenChoice extends FollowedChoice {
  readonly skipped?: SkippedDefault
}

/**
 * 查出各层给出的模式实际对应的预设。
 * @param ctx - 服务自己的上下文。
 * @param field - 会话模式的解析结果。
 * @returns 预设 id，或者不能使用的说明。
 */
export async function usableMode(
  ctx: Context, field: ResolvedField<string>,
): Promise<{ readonly id: string } | { readonly skipped: SkippedDefault }> {
  try {
    const { id, broken } = await ctx.agentPresets.resolve(field.value)
    return broken === undefined ? { id } : { skipped: skippedMode(field, broken) }
  } catch (error) {
    return { skipped: skippedMode(field, errorMessage(error)) }
  }
}

/**
 * 让会话的模式跟随各层。
 * @param ctx - 服务自己的上下文。
 * @param agent - 会话的 Agent。
 * @param field - 会话模式的解析结果。
 * @param last - 上次的记录。
 * @param isBlank - 会话是否仍能换模式。
 * @returns 应当记录的值。
 */
export async function followMode(
  ctx: Context, agent: Agent, field: ResolvedField<string> | undefined, last: LastChoice, isBlank: () => boolean,
): Promise<WrittenChoice> {
  const previous = last.applied.agentPreset
  const given = isGiven(field)
  if (field === undefined || (!given && previous === undefined)) return unchanged(previous)
  const mode = await usableMode(ctx, field)
  if ('skipped' in mode) return { ...unchanged(previous), skipped: mode.skipped }
  const current = ctx.agentPresets.presetForSession(agent.session)
  const followed = followChoice({ target: mode.id, given, current, previous, initial: last.initial })
  if (followed.write === undefined || !isBlank()) return followed
  try {
    await ctx.agentPresets.select(agent, followed.write)
    return followed
  } catch (error) {
    return { ...unchanged(previous), skipped: skippedMode(field, errorMessage(error)) }
  }
}

/**
 * 让会话的权限跟随各层。
 * @param ctx - 服务自己的上下文。
 * @param agent - 会话的 Agent。
 * @param field - 权限的解析结果。
 * @param last - 上次的记录。
 * @returns 应当记录的值。
 */
export function followPermission(ctx: Context, agent: Agent, field: ResolvedField<string> | undefined, last: LastChoice): WrittenChoice {
  const { permissionPresets } = ctx
  const previous = last.applied.permission
  const followed = followChoice({
    target: field?.value, given: isGiven(field), current: permissionPresets.current(agent.session), previous, initial: last.initial,
  })
  if (field === undefined || followed.write === undefined) return followed
  try {
    permissionPresets.set(agent.session, followed.write)
    return followed
  } catch (error) {
    return { ...unchanged(previous), skipped: skippedPermission(field, errorMessage(error)) }
  }
}

/**
 * 说明一个权限不能使用。
 * @param field - 权限的解析结果。
 * @param detail - 原因。
 * @returns 跳过的值。
 */
export function skippedPermission(field: ResolvedField<string>, detail: string): SkippedDefault {
  return {
    field: 'permission', value: field.value, sources: sourcesOf(field), reason: 'unavailable',
    message: `permission "${field.value}" is not available: ${detail}`,
  }
}

function skippedMode(field: ResolvedField<string>, detail: string): SkippedDefault {
  return {
    field: 'agentPreset', value: field.value, sources: sourcesOf(field), reason: 'unavailable',
    message: `session mode "${field.value}" is not available: ${detail}`,
  }
}
