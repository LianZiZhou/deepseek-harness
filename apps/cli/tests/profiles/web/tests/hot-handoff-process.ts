/** 真实 Web 父进程的登录入口、换代完成信号和有界退出。 */
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { execa } from 'execa'
import { expect, type TestContext } from 'vitest'
import { PROCESS_SHUTDOWN_TIMEOUT_MS } from '../../../../src/process-shutdown.ts'
import { WEB_STOP_COMMAND, WEB_UPGRADE_COMMAND } from '../../../../src/web-supervisor-trigger.ts'

/**
 * 在隔离目录中启动构建后的 Web，注册清理后才等待首代就绪。
 * @param test - 控制取消及退出清理的测试。
 * @param root - 调用方提供和清理的临时工作目录。
 * @param patch - 每次候选预检重新读取的绝对路径。
 * @param env - 场景专用的子进程环境变量。
 * @returns 首次登录 URL、首代 worker PID、请求换代并等待结果的方法和退出方法。
 */
export async function startHotWeb(test: TestContext, root: string, patch: string, env: NodeJS.ProcessEnv = {}) {
  const launch = resolveExampleLaunch({
    srcBin: fileURLToPath(new URL('../../../../src/bin.ts', import.meta.url)),
    mode: 'lib',
    configArgs: ['web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ComSpec: process.env.ComSpec,
      ...env, HOME: root, USERPROFILE: root, DSH_HOME: join(root, 'home'), DSH_AGENTS_HOME: join(root, '.agents'),
      DSH_TELEMETRY_DISABLED: '1', DSH_WEB_HOT_UPGRADE: '1',
    },
  })
  test.signal.throwIfAborted()
  const child = execa(launch.command, launch.args, {
    cwd: root, env: launch.env, extendEnv: false, stdin: 'pipe', reject: false,
    cancelSignal: test.signal, forceKillAfterDelay: PROCESS_SHUTDOWN_TIMEOUT_MS * 2,
  })
  test.onTestFinished(async () => {
    if (!test.signal.aborted) child.kill('SIGTERM')
    await child
  })

  const entry = Promise.withResolvers<URL>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const match = /^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S*)$/u.exec(line)
    if (match) entry.resolve(new URL(match[1]!))
  })
  // 登录 URL 在 worker 完成接管前就会打印，只接受父进程的完成信号。
  let activation = Promise.withResolvers<{ status: string; pid: number; port: string }>()
  createInterface({ input: child.stderr }).on('line', (line) => {
    const match = /^dsh web: (ready|resumed) pid=(\d+) port=(\d+)\b/u.exec(line)
    if (match) activation.resolve({ status: match[1]!, pid: Number(match[2]), port: match[3]! })
  })
  const wait = <T>(event: Promise<T>) => Promise.race([event, child.then((result) => {
    throw new Error(`Web exited unexpectedly: ${String(result.exitCode ?? result.signal)}\n${result.stderr}`)
  })])
  const url = await wait(entry.promise)
  const activePid = async (status: 'ready' | 'resumed') => {
    const worker = await wait(activation.promise)
    expect(worker).toMatchObject({ status, port: url.port })
    expect(worker.pid).not.toBe(child.pid)
    expect(process.kill(worker.pid, 0)).toBe(true)
    return worker.pid
  }
  return {
    url, pid: await activePid('ready'),
    async reload(expected: 'ready' | 'resumed' = 'ready') {
      activation = Promise.withResolvers()
      if (process.platform === 'win32') child.stdin.write(`${WEB_UPGRADE_COMMAND}\r\n`)
      else expect(child.kill('SIGHUP')).toBe(true)
      return activePid(expected)
    },
    async stop() {
      if (process.platform === 'win32') child.stdin.end(`${WEB_STOP_COMMAND}\r\n`)
      else expect(child.kill('SIGTERM')).toBe(true)
      const result = await child
      expect(result.timedOut, result.stderr).toBe(false)
      expect(result.signal, result.stderr).toBeUndefined()
      expect(result.exitCode, result.stderr).toBe(0)
    },
  }
}
