/**
 * 手动执行 `/continue` 或在限流期满后按授权继续，均不向模型追加用户输入。
 * @module @deepseek-ai/dsh-command-continue
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import { resumeDecision } from '@deepseek-ai/dsh-agent'
import { CommandDefinitionId, type CommandInvocation, type CommandResult } from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-settings'
import { RateLimitResumeService } from './rate-limit-resume.ts'
import type { RateLimitException, RateLimitRule } from './types.ts'

export { RateLimitResumeService }
export type * from './types.ts'

/** 关闭限流续跑时撤销对应的等待；询问和自动继续只决定新提示的初始授权。 */
export interface Config {
  /** 默认允许提示，关闭后取消所有等待并保留规则。 */
  autoResumeEnabled: Volatile<boolean>
  /** 允许在明确的限流重置时间自动继续的模型或供应商。默认为空。 */
  autoResume: Volatile<RateLimitRule[]>
  /** 仅询问或不提示的路由。精确模型优先于供应商，同一范围的例外优先于授权。 */
  rateLimitExceptions: Volatile<RateLimitException[]>
  /** 休眠或时钟跳变后重新核对到期时间的最大间隔，单位为毫秒。 */
  checkIntervalMs: number
}

const route = {
  provider: z.string().pattern(/\S/).required(),
  model: z.string().pattern(/\S/),
}

/** 继续命令的授权范围和时钟检查间隔。 */
export const Config = z.object({
  autoResumeEnabled: z.boolean().default(true).volatile(),
  autoResume: z.array(z.object(route).required()).default([]).volatile(),
  rateLimitExceptions: z.array(z.object({
    ...route,
    mode: z.union(['ask', 'off'] as const).required(),
  }).required()).default([]).volatile(),
  checkIntervalMs: z.natural().min(1).max(2_147_483_647).default(60_000),
})

export const name = 'command-continue'
export const inject = ['commands']

const USAGE = 'Usage: /continue (no arguments)'

/**
 * Resume the invoking Agent's unfinished last turn, or say why not.
 * @param invocation - the dispatched command line and its receiving Agent.
 * @returns the settled outcome; the resumed turn runs after it.
 */
function executeContinue(invocation: CommandInvocation): CommandResult {
  if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: USAGE }
  const decision = resumeDecision(invocation.agent)
  if (decision.kind === 'unavailable') return { kind: 'error', text: `Cannot continue: ${decision.reason}.` }
  decision.resume()
  return { kind: 'success', text: 'Continuing where the last turn stopped.' }
}

/**
 * 注册手动继续命令和当前 Host 的限流续跑服务。
 * @param ctx - 持有命令注册表的插件上下文。
 * @param config - 续跑偏好和时钟检查间隔。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.use(RateLimitResumeService, config)
  ctx.on('loader/volatile-update', () => { ctx.get('rateLimitResume')?.cancelDisabled() })
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  ctx.effect(() => ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-command-continue'),
    name: 'continue',
    description: 'Resume an interrupted turn without sending a new message',
    handler: executeContinue,
  }), 'command-continue lifecycle')
}
