/** Quit-time inspection of interruptible work and armed scheduled reminders for the Electron shell. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-terminal-controller'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-schedule'

/** What quitting the Host now would affect. */
export interface DesktopQuitInspection {
  /** 运行中的 Agent、排队消息、活动作业或未退出的本地终端。 */
  readonly activeTasks: boolean
  /** A loaded session holds a scheduled reminder whose timer is armed in this process. */
  readonly scheduledTasks: boolean
}

/**
 * 检查停止宿主会中断的工作，包括等待审批的 Agent、排队消息、后台作业和本地 PTY。
 * @param liveAgents - 所有常驻 Agent，包括子 Agent。
 * @param jobs - 全局及各 Agent 的作业注册表。
 * @param subprocess - 宿主的子进程服务；未加载时仍检查 Agent 单独使用的提供方。
 * @param adoptedTerminals - 是否有侧栏终端在运行；更新前打开的终端由旧进程保留，不在本进程的提供方里。
 * @returns 会话工作优先于后台作业和本地终端；没有工作时为 null。
 */
function desktopActiveWork(
  liveAgents: ReturnType<Context['agents']['list']>,
  jobs: Context['jobs'],
  subprocess: Context['subprocess'] | undefined,
  adoptedTerminals: boolean,
): 'session' | 'background' | null {
  if (liveAgents.some(agent => agent.status === 'running'
    || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)) return 'session'
  if ([undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
    .some(job => job.status === 'running' || job.status === 'stopping'))) return 'background'

  const providers = new Set(liveAgents.map(agent => agent.ctx.get('subprocess')))
  providers.add(subprocess)
  for (const provider of providers) {
    if (provider?.hasRunningTerminals?.()) return 'background'
  }
  return adoptedTerminals ? 'background' : null
}

/**
 * Register the quit inspector on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal makes the inspector reject.
 * @returns Inspector reporting active tasks together with armed reminders of the loaded sessions
 *   (the `schedule` family of `workspace/session-activity`); reminders in sessions that were never
 *   loaded during this run cannot fire and are not counted.
 */
export function installDesktopQuitInspection(ctx: Context): () => Promise<DesktopQuitInspection> {
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  return async () => {
    if (stopped) throw new Error('desktop quit: Host is stopping')
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop quit: task services are unavailable')
    const liveAgents = agents.list()
    const activeTasks = desktopActiveWork(liveAgents, jobs, ctx.get('subprocess'), ctx.get('terminalController')?.running === true) !== null
    let scheduledTasks = false
    for (const agent of liveAgents) {
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
      if (activity.some(entry => entry.kind === 'schedule')) { scheduledTasks = true; break }
    }
    return { activeTasks, scheduledTasks }
  }
}
