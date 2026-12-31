/** 受监管的 `dsh web` 进程：先只读校验配置，获准后启动 profile 并接管上一代的工作。 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createRuntimeResolution, loadProfileDirectory, readProfilePatches, resolveProfileDir } from '@deepseek-ai/dsh-app-boot'
import type { WebConnectionSource, WebServer } from '@deepseek-ai/dsh-host-webserver'
import {
  AdoptedWork, DesktopUpdateTaskError, holdScheduleStart, incompatibleKeepers, installDesktopUpdateTaskControl, KeeperLinks, WorkKeeper,
  type DesktopHostActivity, type DesktopUpdateTaskAction,
} from './host-handoff/index.ts'
import type { ProcessShutdown } from './process-shutdown.ts'
import { createProfileContext, INSTALL_ANCHOR, runProfile, type RunProfileOptions } from './profile-boot.ts'
import { controlWebWorker, WebWorkerError, type ActiveWebHost, type WebKeptWork } from './web-worker-control.ts'

/** 查询是否到达安全点的间隔；须远小于步骤暂停的租期。 */
const SAFE_POINT_POLL_MS = 250

/**
 * 检查配置层能否读取和组合，不写入任何文件；不校验各插件的配置字段。
 * @param options - 即将启动的 profile。
 * @throws 配置缺失或无法解析，或启动参数会重建 profile 时。
 */
export async function validateWebProfile(options: RunProfileOptions): Promise<void> {
  if (options.fromDefaultProfile !== undefined) {
    throw new WebWorkerError(
      'dsh web: --from-default-profile replaces the profile on every start and cannot be combined with hot upgrades',
      'WEB_WORKER_UNSUPPORTED_CONFIGURATION',
    )
  }
  const dir = resolveProfileDir(options.profile)
  // 首次启动时由激活阶段创建 profile。
  if (!existsSync(join(dir, 'package.json'))) return
  const profile = loadProfileDirectory('dsh', dir, INSTALL_ANCHOR)
  await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile })
  readProfilePatches('dsh', createProfileContext(options, profile), profile)
}

/** 是否所有工作都已停在安全点，或能由保留进程继续持有。 */
function canHandOver({ agents, held, ending }: DesktopHostActivity): boolean {
  return agents === held && ending.tasks === 0 && !ending.terminals
}

/** 换代操作依赖的 Host 部件。 */
export interface WebHostParts {
  readonly control: (action: DesktopUpdateTaskAction) => Promise<DesktopHostActivity>
  readonly webServer: Pick<WebServer, 'holdUpgrades'>
  readonly adopted: Pick<AdoptedWork, 'handOver'>
  readonly links: Pick<KeeperLinks, 'serve' | 'report'>
  readonly shutdown: Pick<ProcessShutdown, 'shutdown' | 'release'>
}

/**
 * 组合已恢复工作的 Host 的换代操作。
 * @param parts - 同一个已启动 profile 的部件。
 * @returns 供 {@link controlWebWorker} 调用的 Host。
 */
export function activeWebHost({ control, webServer, adopted, links, shutdown }: WebHostParts): ActiveWebHost {
  let releaseUpgrades: (() => void) | undefined
  const unlock = async (): Promise<void> => {
    try { await control('unlock') }
    finally { releaseUpgrades?.(); releaseUpgrades = undefined }
  }
  return {
    async drain(signal, holdSockets) {
      try {
        while (!canHandOver(await control('hold'))) await delay(SAFE_POINT_POLL_MS, undefined, { signal })
        await holdSockets()
        releaseUpgrades = await webServer.holdUpgrades()
        await control('lock')
        signal.throwIfAborted()
        await control('park')
      } catch (error) {
        try { await unlock() }
        catch (undoError) { console.error('dsh web: the cancelled upgrade could not be undone completely', undoError) }
        throw error
      }
    },
    async resume() {
      // 解锁会立即放行定时投递；Session 恢复前收到提醒会开始新的一轮，已停止的 goal 随之失效。
      // 恢复失败时保持锁定，由调用方停止 Host。
      await control('resume')
      await unlock()
    },
    async release(): Promise<WebKeptWork | undefined> {
      const keeper = new WorkKeeper(links.serve((frame) => { keeper.receive(frame) }), () => { links.report(keeper.units) })
      await adopted.handOver(keeper)
      // 不设退出时限：强制退出会结束刚移交给本进程的命令。
      try {
        await shutdown.release()
      } catch (error) {
        // 随后的停止会因同一错误强制退出，来不及再报告原因。
        console.error('dsh web: the previous version could not be released', error)
        throw error
      }
      if (keeper.empty) return undefined
      return { units: keeper.units, finished: keeper.finished, end: () => keeper.end() }
    },
    stop: code => shutdown.shutdown(code),
  }
}

async function startWebHost(
  options: RunProfileOptions, links: KeeperLinks, connections: WebConnectionSource,
): Promise<ActiveWebHost | undefined> {
  const incompatible = incompatibleKeepers(links.keepers)
  if (incompatible !== undefined) throw new DesktopUpdateTaskError(`dsh web: ${incompatible}`, 'DESKTOP_UPDATE_KEEPER_INCOMPATIBLE')
  let releaseSchedule: (() => void) | undefined
  const { ctx, shutdown } = await runProfile({
    ...options,
    prepareContext: async (hostCtx) => {
      await options.prepareContext?.(hostCtx)
      hostCtx.provide('webConnectionSource', connections)
      // 定时投递须等上一代的 Session 恢复后才能开始。
      releaseSchedule = holdScheduleStart(hostCtx)
    },
  })
  // --help 和参数错误由应用处理。等待已有的退出流程设置退出码，不在销毁的上下文注册服务。
  if (shutdown.requestedExit !== undefined) {
    await shutdown.requestedExit
    return undefined
  }
  const adopted = new AdoptedWork(ctx, links, { strict: true })
  const control = installDesktopUpdateTaskControl(ctx, { adopted, strict: true })
  try {
    if (ctx.get('webServer')?.port === undefined) {
      throw new WebWorkerError('dsh web: the profile started no web server', 'WEB_WORKER_SERVER_UNAVAILABLE')
    }
    await adopted.connect()
    await control('resume')
  } catch (error) {
    await shutdown.shutdown(1)
    throw error
  }
  releaseSchedule?.()
  return activeWebHost({
    // 配置重新加载会替换该服务，因此在使用时读取。
    control, webServer: { holdUpgrades: () => ctx.webServer.holdUpgrades() }, adopted, links, shutdown,
  })
}

/**
 * 作为受监管的一代运行 profile，本代释放全部工作后退出进程。
 * @param options - 与普通启动相同的 profile 参数。
 * @returns 不会正常返回；校验、启动或交接失败时拒绝，由调用方报告并以非零状态退出。
 */
export async function runWebWorker(options: RunProfileOptions): Promise<void> {
  // 父进程在激活前公布保留进程，因此须在第一次等待之前开始接收。
  const links = new KeeperLinks(process)
  await controlWebWorker(process, {
    validate: () => validateWebProfile(options),
    start: connections => startWebHost(options, links, connections),
  })
  await links.idle
  // 已停止的插件可能留下句柄，不能让它们阻止本代退出。
  process.exit()
}
