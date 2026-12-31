/** 在回环地址和真实子进程上检查交接；状态行和 IPC 回执是唯一同步点。 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, type TestContext } from 'vitest'

const fixture = fileURLToPath(new URL('./web-supervisor-fixture.ts', import.meta.url))

function launch(test: TestContext, scenario: string) {
  const child = spawn(process.execPath, ['--no-warnings', fixture, 'web', scenario], {
    env: { DSH_WEB_HOT_UPGRADE: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const exited = once(child, 'close')
  const abort = (): void => { child.kill('SIGTERM') }
  test.signal.addEventListener('abort', abort, { once: true })
  test.onTestFinished(async () => {
    test.signal.removeEventListener('abort', abort)
    if (child.exitCode === null && child.signalCode === null) abort()
    await exited
  })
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
  return { child, exited, worker, wait, request }
}

// Windows 不提供 SIGHUP 和 SIGUSR2。
describe.skipIf(process.platform === 'win32')('standalone Web supervisor', () => {
  it('delivers unread connections across two releases on one listener', async (test) => {
    const app = launch(test, 'pause')
    const first = await app.worker()
    expect(await text(await app.request(first.port, 'initial'))).toBe(`${first.pid}:initial`)
    let old = first
    for (const body of ['second', 'third']) {
      app.child.kill('SIGHUP')
      await app.wait(new RegExp(`held pid=${old.pid}`))
      const queued = await app.request(first.port, body)
      process.kill(old.pid, 'SIGUSR2')
      const next = await app.worker()
      expect(next.pid).not.toBe(old.pid)
      expect(next.port).toBe(first.port)
      expect(await text(queued)).toBe(`${next.pid}:${body}`)
      old = next
    }
    app.child.kill('SIGTERM')
    expect(await app.exited).toEqual([0, null])
  })

  it.for(['invalid', 'incompatible', 'abort', 'cancel'])('keeps the old writer after %s', async (scenario, test) => {
    const app = launch(test, scenario)
    const first = await app.worker()
    app.child.kill('SIGHUP')
    if (scenario === 'cancel') {
      const candidate = await app.wait(/candidate pid=(\d+)/)
      await app.wait(/held pid=/)
      process.kill(Number(candidate[1]), 'SIGUSR2')
    }
    expect(await app.worker('resumed')).toEqual(first)
    expect(await text(await app.request(first.port, 'after'))).toBe(`${first.pid}:after`)
  })

  it('routes keeper frames only for the new writer and reports a lost keeper', async (test) => {
    const app = launch(test, 'keeper')
    const first = await app.worker()
    app.child.kill('SIGHUP')
    const next = await app.worker()
    expect(await text(await app.request(next.port, 'keeper'))).toBe(`${first.pid}:echo`)
    process.kill(first.pid, 'SIGTERM')
    await app.wait(/lost keeper=1/)
    app.child.kill('SIGHUP')
    const last = await app.worker()
    app.child.kill('SIGTERM')
    await app.wait(new RegExp(`shutdown pid=${last.pid}`))
    await app.wait(new RegExp(`shutdown pid=${next.pid}`))
    expect(await app.exited).toEqual([0, null])
  })

  it('bounds queued connections and stops both generations during a handoff', async (test) => {
    const app = launch(test, 'pause')
    const first = await app.worker()
    app.child.kill('SIGHUP')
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
    const app = launch(test, 'normal')
    const first = await app.worker()
    const response = await text(await app.request(first.port, 'ping'))
    expect(response).toContain(String(first.pid))
    process.kill(first.pid, 'SIGKILL')
    expect(await app.exited).toEqual([1, null])
  })

  it('stops rather than reopening the released writer if activation fails', async (test) => {
    const app = launch(test, 'mismatch')
    await app.worker()
    app.child.kill('SIGHUP')
    await app.wait(/listener address changed/)
    expect(await app.exited).toEqual([1, null])
  })
})
