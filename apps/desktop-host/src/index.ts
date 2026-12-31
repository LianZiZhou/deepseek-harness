/** Launch the Desktop profile through the Web application and report its URL to Electron. */

import { delimiter, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import type { PluginOperationRunId } from '@deepseek-ai/dsh-plugin-manager/diagnostic'
import { formatFatalDiagnostic, formatFatalMessage } from './fatal-diagnostic.ts'
import { credentialsDocumentFailureOf } from '@deepseek-ai/dsh-credentials-local/document-recovery'
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { enableLaunchCompileCache, runProfile } from '@deepseek-ai/dsh/profile-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { localDragResource } from './file-drag.ts'
import * as rendererProfile from './renderer-profile.ts'
import * as sharedTexture from './shared-texture.ts'

import {
  AdoptedWork, DesktopUpdateTaskError, HANDOFF_FORMATS, holdScheduleStart, incompatibleKeepers,
  installDesktopUpdateTaskControl, isDesktopUpdateTaskAction, KeeperLinks, WorkKeeper,
} from '@deepseek-ai/dsh/host-handoff'
import type { DesktopHostShutdownComplete, DesktopUpdateTaskReply } from './types.ts'
import { installDesktopQuitInspection } from './quit-inspection.ts'
import { installPlatformSessionPublisher } from './platform-session.ts'
import { installOperationDiagnostics } from './operation-diagnostics.ts'
import { DesktopAuthenticationEnd, receiveDesktopSecret } from './authentication.ts'
import * as DesktopAuthentication from '@deepseek-ai/dsh-host-authentication-desktop'
import { KeeperBridge } from './keeper-bridge.ts'

/** 没有父进程能强制结束 keeper 时，它结束工作的时限；超过后由进程退出处理程序清理剩余子进程。 */
const ORPHANED_END_MS = 15_000

/** Return the disposed application's memory now, because this process can stay behind for days. */
async function collectGarbage(): Promise<void> {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as NodeJS.GCFunction
  // Only the last-resort flavor also releases the emptied pages.
  await collect({ type: 'major', execution: 'async', flavor: 'last-resort' })
}

async function main(): Promise<void> {
  // Before the profile's plugins load; this entry's static imports are already compiled.
  enableLaunchCompileCache()
  const runId = randomUUID() as PluginOperationRunId
  const authentication = receiveDesktopSecret(process)
  const bridge = new KeeperBridge(process)
  const links = new KeeperLinks(bridge)
  if (process.connected) process.send?.({ type: 'starting', runId, formats: HANDOFF_FORMATS }, (error) => {
    if (error !== null) authentication.dispose()
  })
  const send = (message: object): Promise<void> => new Promise((resolve, reject) => {
    if (!process.connected || process.send === undefined) { resolve(); return }
    process.send(message, (error) => { if (error === null) resolve(); else reject(error) })
  })
  let secret: string
  try {
    secret = await authentication.secret
    authentication.signal.throwIfAborted()
  } catch (error) {
    if (!(error instanceof DesktopAuthenticationEnd)) throw error
    if (error.kind === 'shutdown') await send({ type: 'shutdown-complete' })
    if (process.connected) process.disconnect()
    return
  }
  const issue = incompatibleKeepers(links.keepers)
  if (issue !== undefined) throw new DesktopUpdateTaskError(issue, 'DESKTOP_UPDATE_KEEPER_INCOMPATIBLE')
  const runtimeDir = process.argv[2] as string
  const projectDir = process.argv[3] as string
  const { values, positionals: [pnpm, nodeBin] } = parseArgs({
    args: process.argv.slice(5),
    allowPositionals: true,
    options: { 'frame-receiver-path': { type: 'string' } },
  })
  const receiverPath = values['frame-receiver-path']
  if (receiverPath !== undefined && !isAbsolute(receiverPath)) throw new Error('--frame-receiver-path must be absolute')
  // Set before the launch-environment snapshot and profile evaluation; empty means the payload sits beside the runtime directory.
  process.env.DSH_PRIMARY_RUNTIME = process.argv[4] || join(runtimeDir, '..', 'runtime', 'primary-runtime')
  const installAnchor = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
  const profile = loadProfileDirectory('dsh', projectDir, installAnchor)
  reportSkippedBundles('dsh', profile)
  // 旧版 Main 不一定会发送 resume，只有明确接管调度的启动器才延后首次投递。
  const waitForResume = process.env.DSH_DESKTOP_RESUME_SCHEDULE === '1'
  delete process.env.DSH_DESKTOP_RESUME_SCHEDULE
  let releaseSchedule: (() => void) | undefined
  const application = runProfile({
    prepareContext: (ctx) => { if (waitForResume) releaseSchedule = holdScheduleStart(ctx) },
    environment: loadLayeredEnv('dsh'),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
    ...(pnpm === undefined ? {} : {
      packageManager: {
        command: process.execPath,
        args: ['--expose-internals', pnpm],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
          PATH: `${nodeBin ?? ''}${delimiter}${process.env.PATH ?? ''}`,
        },
      },
    }),
  })
  let stopping: Promise<void> | undefined
  const dragReads = new Map<number, AbortController>()
  const dragTasks = new Set<Promise<void>>()
  const control: {
    adopted?: AdoptedWork
    updateTasks?: ReturnType<typeof installDesktopUpdateTaskControl>
    quitInspection?: ReturnType<typeof installDesktopQuitInspection>
  } = {}
  /** Serves the units left behind by a shutdown that keeps work, from the first one it takes. */
  let keeper: WorkKeeper | undefined
  const endKeeper = (): void => {
    if (keeper === undefined) return
    void keeper.end()
    if (bridge.serving && !process.connected) setTimeout(() => { process.exit(1) }, ORPHANED_END_MS).unref()
  }
  const stop = (keepWork = false): Promise<void> => stopping ??= (async () => {
    for (const abort of dragReads.values()) abort.abort()
    await Promise.allSettled(dragTasks)
    // Startup failure is reported by main; shutdown only owns a tree that booted.
    const running = await application.catch(() => undefined)
    if (keepWork && running !== undefined) {
      const kept = new WorkKeeper(links.serve((frame) => { kept.receive(frame) }), () => { links.report(kept.units) })
      keeper = kept
      await control.adopted?.handOver(kept)
    }
    // 保留工作交由 Main 的停止时限约束，不让普通退出计时器提前结束命令。
    if (keepWork) await running?.shutdown.release()
    else await running?.shutdown.shutdown(0)
    if (keeper !== undefined && !keeper.empty && process.connected) {
      // 输出管道随 Main 关闭；此后写入日志不能结束本进程。
      for (const output of [process.stdout, process.stderr]) output.on('error', () => {})
      bridge.serve()
      await send({ type: 'shutdown-complete', units: keeper.units } satisfies DesktopHostShutdownComplete)
      await collectGarbage()
      await keeper.finished
      await links.idle
      process.exit()
    }
    await keeper?.end()
    await send({ type: 'shutdown-complete' } satisfies DesktopHostShutdownComplete)
    if (process.connected) process.disconnect()
    // A handle a disposed plugin left open would otherwise keep the Host alive past the shell's graceful
    // deadline; a startup failure keeps its own diagnostic exit.
    if (running !== undefined) process.exit()
  })()
  bridge.on('message', (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) return
    if (message.type === 'shutdown') {
      // A second request reaches a process that already keeps work: the application quits.
      if (stopping !== undefined) endKeeper()
      else void stop('keepWork' in message && message.keepWork === true)
      return
    }
    if (message.type === 'file-drag-cancel') {
      if ('requestId' in message && typeof message.requestId === 'number') dragReads.get(message.requestId)?.abort()
      return
    }
    if (message.type === 'file-drag-resource') {
      if (!('requestId' in message) || typeof message.requestId !== 'number' || !Number.isSafeInteger(message.requestId)
        || !('address' in message) || typeof message.address !== 'string') return
      const { requestId, address } = message
      const abort = new AbortController()
      dragReads.set(requestId, abort)
      const task = (async () => {
        try {
          if (stopping !== undefined) throw new Error('Host stopping')
          const { ctx } = await application
          const resource = await localDragResource(ctx, address, abort.signal)
          await send({ type: 'file-drag-resource', requestId, resource })
        } catch (error) {
          if (!abort.signal.aborted) console.error(error)
          await send({ type: 'file-drag-resource', requestId, resource: null, error: 'File drag resource unavailable' })
        } finally { dragReads.delete(requestId) }
      })().catch((error: unknown) => { console.error(error) })
      dragTasks.add(task)
      void task.finally(() => { dragTasks.delete(task) })
      return
    }
    if (message.type === 'quit-inspection') {
      if (!('requestId' in message) || !Number.isSafeInteger(message.requestId)) return
      const requestId = message.requestId
      void (async () => {
        try {
          if (stopping !== undefined || control.quitInspection === undefined) throw new Error('desktop quit: Host is unavailable')
          const inspection = await control.quitInspection()
          await send({ type: 'quit-inspection', requestId, ...inspection })
        } catch (error) {
          // The shell treats an unknown state as interruptible work and asks before quitting.
          await send({ type: 'quit-inspection', requestId, activeTasks: true, scheduledTasks: false,
            error: error instanceof Error ? error.message : String(error) })
        }
      })().catch((error: unknown) => { console.error(error) })
      return
    }
    if (message.type !== 'update-tasks' || !('requestId' in message) || typeof message.requestId !== 'number'
      || !Number.isSafeInteger(message.requestId) || !('action' in message) || !isDesktopUpdateTaskAction(message.action)) return
    const { requestId, action } = message
    void (async () => {
      let reply: DesktopUpdateTaskReply
      try {
        if (stopping !== undefined || control.updateTasks === undefined) throw new Error('desktop update: Host is unavailable')
        reply = { type: 'update-tasks', requestId, activity: await control.updateTasks(action) }
        if (action === 'resume') releaseSchedule?.()
      } catch (error) {
        reply = { type: 'update-tasks', requestId, activity: null, error: error instanceof Error ? error.message : String(error) }
      }
      await send(reply)
    })().catch((error: unknown) => { console.error(error) })
  })
  // The message listener handles the same `shutdown` message and reads whether to keep work.
  const onAuthenticationEnd = (): void => { queueMicrotask(() => { void stop() }) }
  authentication.signal.addEventListener('abort', onAuthenticationEnd, { once: true })
  if (authentication.signal.aborted) onAuthenticationEnd()
  bridge.once('disconnect', () => {
    void stop()
    endKeeper()
  })
  const { ctx } = await application
  const canPublish = (): boolean => stopping === undefined && process.connected && !authentication.signal.aborted
  if (!canPublish()) return
  ctx.effect(() => () => {
    authentication.signal.removeEventListener('abort', onAuthenticationEnd)
    authentication.dispose()
  }, 'desktop-host: authentication channel')
  installOperationDiagnostics(ctx, record => send({ type: 'plugin-operation', record }), 32, runId)
  const adopted = control.adopted = new AdoptedWork(ctx, links)
  await adopted.connect()
  control.updateTasks = installDesktopUpdateTaskControl(ctx, { adopted })
  control.quitInspection = installDesktopQuitInspection(ctx)
  if (receiverPath !== undefined) ctx.provide('desktopFrameReceiver', { path: receiverPath })
  await ctx.use(sharedTexture)
  await ctx.use(rendererProfile)
  installPlatformSessionPublisher(ctx, (session) => {
    if (process.connected) process.send?.({ type: 'platform-session', session })
  })
  await ctx.use(DesktopAuthentication, { readSecret: () => secret }).await()
  if (!canPublish()) return
  const admission = ctx.connection.authentication.authenticate({
    headers: { cookie: `dsh-desktop-session=${secret}` },
  })
  if ('rejection' in admission) throw new Error('Desktop authentication provider did not accept its startup credential')
  const url = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}/`
  const injections = ctx.webServer.collectIndexInjections(admission.peer)
  if (!canPublish()) return
  process.send?.({ type: 'ready', url, injections }, (error) => { if (error !== null) console.error(error) })
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = formatFatalMessage(error)
    // The shell receives the complete inspected error here, not through stderr:
    // stderr bytes and this IPC message race, and the shell reports the first
    // failure it sees.
    const diagnostic = formatFatalDiagnostic(error)
    // The credential store is a required startup entry, so its rejection of the document arrives here
    // inside the startup failure; the shell offers its specific recovery only when the Host names the document.
    const credentialsDocument = credentialsDocumentFailureOf(error)
    if (process.connected) {
      process.send?.(
        { type: 'fatal', message, diagnostic, ...credentialsDocument === undefined ? {} : { credentialsDocument } },
        (error) => { if (error !== null) console.error(error) },
      )
    }
    console.error(error)
    process.exitCode = 1
    if (process.connected) process.disconnect()
  })
}
