/** 在回环地址和真实子进程上检查交接；状态行和 IPC 回执是唯一同步点。 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, type TestContext } from 'vitest'
import { WEB_STOP_COMMAND, WEB_UPGRADE_COMMAND } from '../src/web-supervisor-trigger.ts'

const fixture = fileURLToPath(new URL('./web-supervisor-fixture.ts', import.meta.url))

const onWindows = process.platform === 'win32'

function launch(test: TestContext, platform: NodeJS.Platform, scenario: string) {
  const child = spawn(process.execPath, ['--no-warnings', '--import', 'tsx/esm', fixture, 'web', scenario, platform], {
    env: {
      DSH_WEB_HOT_UPGRADE: '1',
      TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../tsconfig.base.json', import.meta.url)),
      SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const exited = once(child, 'close')
  const abort = (): void => { child.kill('SIGTERM') }
  test.signal.addEventListener('abort', abort, { once: true })
  test.onTestFinished(async () => {
    test.signal.removeEventListener('abort', abort)
    if (child.exitCode === null && child.signalCode === null) abort()
    await exited
  })
  child.stdout.resume()
  const output = createInterface({ input: child.stderr })[Symbol.asyncIterator]()
  let log = ''
  async function wait(pattern: RegExp): Promise<RegExpExecArray> {
    while (true) {
      const line = await output.next()
      if (line.done) throw new Error(`Missing ${String(pattern)} in ${log}`)
      log += `${line.value}\n`
      const match = pattern.exec(line.value)
      if (match !== null) return match
    }
  }
  async function worker(status = 'ready') {
    const match = await wait(new RegExp(`^dsh web: ${status} pid=(\\d+) port=(\\d+) supervisor=(\\d+)`))
    expect(Number(match[3])).toBe(child.pid)
    return { pid: Number(match[1]), port: Number(match[2]) }
  }
  async function request(port: number, body: string) {
    const socket = connect({ host: '127.0.0.1', port, signal: test.signal })
    test.onTestFinished(() => { socket.destroy() })
    await once(socket, 'connect')
    socket.write(body)
    return socket
  }
  function upgrade(): void {
    if (platform === 'win32') child.stdin.write(`${WEB_UPGRADE_COMMAND}\r\n`)
    else child.kill('SIGHUP')
  }
  function stop(): void {
    if (platform === 'win32') child.stdin.write(`${WEB_STOP_COMMAND}\r\n`)
    else child.kill('SIGTERM')
  }
  return { child, exited, worker, wait, request, upgrade, stop }
}

// POSIX 主机同时运行 Windows 的触发和子进程隔离逻辑；控制台信号的传播只能在 Windows 上检查。
describe.for<NodeJS.Platform>(onWindows ? ['win32'] : ['linux', 'win32'])('standalone Web supervisor with %s controls', (platform) => {
  // fixture 用 SIGUSR2 控制释放时机，Windows 不提供该信号。
  it.skipIf(onWindows)('delivers unread connections across two releases on one listener', async (test) => {
    const app = launch(test, platform, 'pause')
    const first = await app.worker()
    expect(await text(await app.request(first.port, 'initial'))).toBe(`${first.pid}:initial`)
    let old = first
    for (const body of ['second', 'third']) {
      app.upgrade()
      await app.wait(new RegExp(`held pid=${old.pid}`))
      const queued = await app.request(first.port, body)
      process.kill(old.pid, 'SIGUSR2')
      const next = await app.worker()
      expect(next.pid).not.toBe(old.pid)
      expect(next.port).toBe(first.port)
      expect(await text(queued)).toBe(`${next.pid}:${body}`)
      old = next
    }
    app.stop()
    expect(await app.exited).toEqual([0, null])
  })

  it.for(['invalid', 'incompatible', 'abort', ...onWindows ? [] : ['cancel']])('keeps the old writer after %s', async (scenario, test) => {
    const app = launch(test, platform, scenario)
    const first = await app.worker()
    app.upgrade()
    if (scenario === 'cancel') {
      const candidate = await app.wait(/candidate pid=(\d+)/)
      await app.wait(/held pid=/)
      process.kill(Number(candidate[1]), 'SIGUSR2')
    }
    expect(await app.worker('resumed')).toEqual(first)
    expect(await text(await app.request(first.port, 'after'))).toBe(`${first.pid}:after`)
  })

  it('routes keeper frames only for the new writer and reports a lost keeper', async (test) => {
    const app = launch(test, platform, 'keeper')
    const first = await app.worker()
    app.upgrade()
    const next = await app.worker()
    expect(await text(await app.request(next.port, 'keeper'))).toBe(`${first.pid}:echo`)
    process.kill(first.pid, 'SIGTERM')
    await app.wait(/lost keeper=1/)
    app.upgrade()
    const last = await app.worker()
    app.stop()
    await app.wait(new RegExp(`shutdown pid=${last.pid}`))
    await app.wait(new RegExp(`shutdown pid=${next.pid}`))
    expect(await app.exited).toEqual([0, null])
  })

  it.skipIf(onWindows)('bounds queued connections and stops both generations during a handoff', async (test) => {
    const app = launch(test, platform, 'pause')
    const first = await app.worker()
    app.upgrade()
    await app.wait(/held pid=/)
    const queued = await Promise.all(Array.from({ length: 128 }, () => app.request(first.port, '')))
    expect(await text(await app.request(first.port, ''))).toBe('')
    app.child.kill('SIGINT')
    await app.wait(/shutdown pid=/)
    await app.wait(/shutdown pid=/)
    expect(await app.exited).toEqual([130, null])
    await Promise.all(queued.map(socket => text(socket)))
  })

  it('reports a worker crash after passing a live connection', async (test) => {
    const app = launch(test, platform, 'normal')
    const first = await app.worker()
    const response = await text(await app.request(first.port, 'ping'))
    expect(response).toContain(String(first.pid))
    process.kill(first.pid, 'SIGKILL')
    expect(await app.exited).toEqual([1, null])
  })

  it('stops rather than reopening the released writer if activation fails', async (test) => {
    const app = launch(test, platform, 'mismatch')
    await app.worker()
    app.upgrade()
    await app.wait(/listener address changed/)
    expect(await app.exited).toEqual([1, null])
  })
})

describe('Windows controls', () => {
  it('accepts only the complete command and keeps serving after standard input closes', async (test) => {
    const app = launch(test, 'win32', 'normal')
    const first = await app.worker()
    app.child.stdin.write('up')
    app.child.stdin.write('grade now\n\n')
    await app.wait(/unknown command/)
    app.upgrade()
    const next = await app.worker()
    expect(next.pid).not.toBe(first.pid)
    app.child.stdin.end()
    await app.wait(/standard input closed/)
    expect(await text(await app.request(first.port, 'after'))).toBe(`${next.pid}:after`)
  })

  // Windows 上的 child.kill 会直接终止进程，不会产生控制台信号。
  it.skipIf(onWindows)('stops instead of upgrading when the console closes', async (test) => {
    const app = launch(test, 'win32', 'normal')
    const first = await app.worker()
    app.child.kill('SIGHUP')
    await app.wait(new RegExp(`shutdown pid=${first.pid}`))
    expect(await app.exited).toEqual([0, null])
  })

  it('relays worker output, keeps standard input private and exits while a descendant holds the pipes', async (test) => {
    const app = launch(test, 'win32', 'output')
    const stdout = once(createInterface({ input: app.child.stdout }), 'line')
    const holder = Number((await app.wait(/holder pid=(\d+)/))[1])
    test.onTestFinished(() => { process.kill(holder, 'SIGKILL') })
    const first = await app.worker()
    expect(await stdout).toEqual([`stdin ended pid=${first.pid}`])
    app.stop()
    expect(await app.exited).toEqual([0, null])
    expect(process.kill(holder, 0)).toBe(true)
  })
})
