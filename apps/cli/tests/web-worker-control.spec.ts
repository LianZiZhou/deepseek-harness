/** 一代 Web 进程与父进程之间的换代协议；Host 由脚本代替。 */

import { EventEmitter } from 'node:events'
import { Socket } from 'node:net'
import type { WebConnectionLease, WebConnectionSource } from '@deepseek-ai/dsh-host-webserver'
import { expect, it, vi } from 'vitest'
import { HANDOFF_FORMATS } from '../src/host-handoff/formats.ts'
import { controlWebWorker, type ActiveWebHost, type WebKeptWork, type WebWorkerSteps } from '../src/web-worker-control.ts'
import type { WebParentMessage, WebWorkerMessage } from '../src/web-supervisor-protocol.ts'

/** 父进程一端：记录收到的消息，并在请求暂停转交时立即确认。 */
class Parent extends EventEmitter {
  connected = true
  holdsSockets = true
  readonly received: WebWorkerMessage[] = []
  send(message: WebWorkerMessage, callback: (error: Error | null) => void): boolean {
    this.received.push(message)
    callback(null)
    if (message.type === 'web-hold-sockets' && this.holdsSockets) this.tell({ type: 'web-sockets-held' })
    return true
  }
  tell(message: WebParentMessage, handle?: Socket): void { this.emit('message', message, handle) }
  disconnect(): void { this.connected = false; this.emit('disconnect') }
  async receives(type: WebWorkerMessage['type'], count = 1): Promise<void> {
    await vi.waitFor(() => { expect(this.received.filter(message => message.type === type)).toHaveLength(count) })
  }
  get types(): string[] { return this.received.map(({ type }) => type) }
}

function scriptedHost() {
  return {
    drain: vi.fn<ActiveWebHost['drain']>(async (_signal, holdSockets) => { await holdSockets() }),
    resume: vi.fn<ActiveWebHost['resume']>(async () => {}),
    release: vi.fn<ActiveWebHost['release']>(async () => undefined),
    stop: vi.fn<ActiveWebHost['stop']>(async () => {}),
  }
}

function run(host: ActiveWebHost, overrides: Partial<WebWorkerSteps> = {}) {
  const parent = new Parent()
  const start = vi.fn<WebWorkerSteps['start']>(async () => host)
  const done = controlWebWorker(parent, { validate: async () => {}, start, ...overrides })
  // 各用例自行断言结果；这里只避免断言之前出现未处理的拒绝。
  done.catch(() => {})
  return { parent, start, done }
}

async function runServing(host: ActiveWebHost, overrides: Partial<WebWorkerSteps> = {}) {
  const worker = run(host, overrides)
  worker.parent.tell({ type: 'web-activate' })
  await worker.parent.receives('web-ready')
  return worker
}

it('应用打印帮助后直接退出，不宣布服务就绪', async () => {
  const { parent, done } = run(scriptedHost(), { start: async () => undefined })
  parent.tell({ type: 'web-activate' })
  await done
  expect(parent.types).toEqual(['web-validated'])
})

it('只在激活后启动 Host，并在释放写权后报告', async () => {
  const host = scriptedHost()
  const { parent, start, done } = run(host)
  await parent.receives('web-validated')
  expect(parent.received).toEqual([{ type: 'web-validated', protocol: 1, formats: HANDOFF_FORMATS }])
  expect(start).not.toHaveBeenCalled()
  parent.tell({ type: 'web-activate' })
  await parent.receives('web-ready')
  const released = Promise.withResolvers<undefined>()
  host.release.mockReturnValue(released.promise)
  parent.tell({ type: 'web-drain' })
  await vi.waitFor(() => { expect(host.release).toHaveBeenCalled() })
  expect(parent.types).toEqual(['web-validated', 'web-ready', 'web-hold-sockets'])
  released.resolve(undefined)
  await done
  expect(parent.received.at(-1)).toEqual({ type: 'web-released' })
  expect(host.stop).not.toHaveBeenCalled()
})

it('校验失败时不启动 Host', async () => {
  const { parent, start, done } = run(scriptedHost(), { validate: async () => { throw new Error('bad patch') } })
  await expect(done).rejects.toThrow('bad patch')
  expect(parent.received).toEqual([{ type: 'web-fatal', message: 'bad patch' }])
  expect(start).not.toHaveBeenCalled()
})

it('保留工作的进程等到工作结束才退出', async () => {
  const finished = Promise.withResolvers<undefined>()
  const end = vi.fn(async () => {})
  const kept: WebKeptWork = { units: { jobs: 1 }, finished: finished.promise, end }
  const { parent, done } = await runServing({ ...scriptedHost(), release: async () => kept })
  parent.tell({ type: 'web-drain' })
  await parent.receives('web-released')
  expect(parent.received.at(-1)).toEqual({ type: 'web-released', units: { jobs: 1 } })
  const exit = vi.fn()
  void done.then(exit)
  await new Promise((resolve) => { setImmediate(resolve) })
  expect(exit).not.toHaveBeenCalled()
  finished.resolve(undefined)
  await done
  expect(end).not.toHaveBeenCalled()
})

it.each(['shutdown', 'disconnect'] as const)('收到 %s 时结束保留的工作', async (reason) => {
  const end = vi.fn(async () => {})
  const kept: WebKeptWork = { units: {}, finished: new Promise(() => {}), end }
  const { parent, done } = await runServing({ ...scriptedHost(), release: async () => kept })
  parent.tell({ type: 'web-drain' })
  await parent.receives('web-released')
  if (reason === 'shutdown') parent.tell({ type: 'shutdown' })
  else parent.disconnect()
  await done
  expect(end).toHaveBeenCalledTimes(1)
})

it('交接被拒绝后继续服务，并能再次交接', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  const host = scriptedHost()
  host.drain.mockRejectedValueOnce(new Error('request still running'))
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await parent.receives('web-resumed')
  expect(host.release).not.toHaveBeenCalled()
  expect(report).toHaveBeenCalledTimes(1)
  parent.tell({ type: 'web-drain' })
  await done
  expect(parent.types).toEqual(['web-validated', 'web-ready', 'web-resumed', 'web-hold-sockets', 'web-released'])
})

it('取消会中断对连接暂停的等待', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const host = scriptedHost()
  const { parent, done } = await runServing(host)
  parent.holdsSockets = false
  parent.tell({ type: 'web-drain' })
  await parent.receives('web-hold-sockets')
  parent.tell({ type: 'web-drain-cancel' })
  await parent.receives('web-resumed')
  expect(host.resume).not.toHaveBeenCalled()
  parent.tell({ type: 'shutdown' })
  await done
  expect(host.stop).toHaveBeenCalledTimes(1)
})

it('与排空请求同时到达的取消仍然有效', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const host = scriptedHost()
  const { parent, done } = await runServing(host)
  parent.holdsSockets = false
  parent.tell({ type: 'web-drain' })
  parent.tell({ type: 'web-drain-cancel' })
  await parent.receives('web-resumed')
  expect(host.drain).not.toHaveBeenCalled()
  expect(parent.types).toEqual(['web-validated', 'web-ready', 'web-resumed'])

  parent.holdsSockets = true
  parent.tell({ type: 'web-drain' })
  await done
  expect(parent.types.at(-1)).toBe('web-released')
})

it('释放期间停止时改按正常退出时限停止', async () => {
  const released = Promise.withResolvers<undefined>()
  const host = scriptedHost()
  host.release.mockReturnValue(released.promise)
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await vi.waitFor(() => { expect(host.release).toHaveBeenCalled() })
  expect(host.stop).not.toHaveBeenCalled()
  parent.tell({ type: 'shutdown' })
  expect(host.stop.mock.calls).toEqual([[0]])
  released.resolve(undefined)
  await done
})

it('进度已保存时取消会先恢复工作，开始释放后的取消无效', async () => {
  const parked = Promise.withResolvers<undefined>()
  const host = scriptedHost()
  host.drain.mockReturnValueOnce(parked.promise)
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await vi.waitFor(() => { expect(host.drain).toHaveBeenCalledTimes(1) })
  parent.tell({ type: 'web-drain-cancel' })
  parked.resolve(undefined)
  await parent.receives('web-resumed')
  expect(host.resume).toHaveBeenCalledTimes(1)

  const released = Promise.withResolvers<undefined>()
  host.release.mockReturnValue(released.promise)
  parent.tell({ type: 'web-drain' })
  await vi.waitFor(() => { expect(host.release).toHaveBeenCalled() })
  parent.tell({ type: 'web-drain-cancel' })
  released.resolve(undefined)
  await done
  expect(host.resume).toHaveBeenCalledTimes(1)
  expect(parent.types.at(-1)).toBe('web-released')
})

it('无法恢复服务时先停止 Host 再报告失败', async () => {
  const parked = Promise.withResolvers<undefined>()
  const host = { ...scriptedHost(), drain: () => parked.promise, resume: async () => { throw new Error('storage unavailable') } }
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await new Promise((resolve) => { setImmediate(resolve) })
  parent.tell({ type: 'web-drain-cancel' })
  parked.resolve(undefined)
  await expect(done).rejects.toThrow('storage unavailable')
  expect(host.stop.mock.calls).toEqual([[1]])
  expect(parent.types.at(-1)).toBe('web-fatal')
})

it('释放失败时先停止 Host 再报告失败', async () => {
  const host = scriptedHost()
  host.release.mockRejectedValue(new Error('hand over failed'))
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await expect(done).rejects.toThrow('hand over failed')
  expect(host.stop.mock.calls).toEqual([[1]])
  expect(parent.types.slice(-2)).toEqual(['web-hold-sockets', 'web-fatal'])
})

it('排空期间停止时关闭 Host 而不报告恢复', async () => {
  const host = { ...scriptedHost(), drain: (signal: AbortSignal) => new Promise<void>((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new Error('stopped waiting')) }, { once: true })
  }) }
  const { parent, done } = await runServing(host)
  parent.tell({ type: 'web-drain' })
  await new Promise((resolve) => { setImmediate(resolve) })
  parent.tell({ type: 'shutdown' })
  await done
  expect(host.stop).toHaveBeenCalledTimes(1)
  expect(parent.types).toEqual(['web-validated', 'web-ready'])
})

it('激活前停止时不启动 Host', async () => {
  const { parent, start, done } = run(scriptedHost())
  await parent.receives('web-validated')
  parent.disconnect()
  await done
  expect(start).not.toHaveBeenCalled()
})

it('由父进程绑定端口，并让重新加载的服务器继续使用它', async () => {
  const accept = vi.fn()
  const listening = Promise.withResolvers<{ source: WebConnectionSource; lease: WebConnectionLease }>()
  const { parent, done } = run(scriptedHost(), { start: async (source) => {
    listening.resolve({ source, lease: await source.listen({ host: '127.0.0.1', port: 0 }, accept) })
    return scriptedHost()
  } })
  parent.tell({ type: 'web-activate' })
  await parent.receives('web-listen')
  expect(parent.received.at(-1)).toEqual({ type: 'web-listen', host: '127.0.0.1', port: 0 })
  parent.tell({ type: 'web-bound', port: 4321 })
  const { source, lease } = await listening.promise
  expect(lease.port).toBe(4321)
  const socket = new Socket()
  parent.tell({ type: 'web-socket' }, socket)
  // 传送途中断开的连接没有句柄。
  parent.tell({ type: 'web-socket' })
  expect(accept.mock.calls).toEqual([[socket]])
  await expect(source.listen({ host: '127.0.0.1', port: 0 }, accept)).rejects.toMatchObject({ name: 'WebWorkerError', code: 'WEB_WORKER_UNSUPPORTED_CONFIGURATION' })

  lease.close()
  const late = new Socket()
  parent.tell({ type: 'web-socket' }, late)
  expect(late.destroyed).toBe(true)
  await expect(source.listen({ host: '127.0.0.1', port: 5000 }, accept)).rejects.toMatchObject({ name: 'WebWorkerError', code: 'WEB_WORKER_UNSUPPORTED_CONFIGURATION' })
  expect((await source.listen({ host: '127.0.0.1', port: 4321 }, accept)).port).toBe(4321)
  await parent.receives('web-listen')
  parent.tell({ type: 'shutdown' })
  await done
})

it('绑定失败时报告原因，即使父进程随后要求停止', async () => {
  const host = scriptedHost()
  const { parent, done } = run(host, { start: async (connections) => { await connections.listen({ host: '127.0.0.1', port: 80 }, () => {}); return host } })
  parent.tell({ type: 'web-activate' })
  await parent.receives('web-listen')
  parent.tell({ type: 'web-bound', error: 'EADDRINUSE' })
  parent.tell({ type: 'shutdown' })
  await expect(done).rejects.toMatchObject({ name: 'WebWorkerError', code: 'WEB_WORKER_BIND_FAILED', message: 'EADDRINUSE' })
  expect(parent.received.at(-1)).toEqual({ type: 'web-fatal', message: 'EADDRINUSE' })
})

it('等待绑定时可以停止', async () => {
  const host = scriptedHost()
  const { parent, done } = run(host, { start: async (connections) => { await connections.listen({ host: '127.0.0.1', port: 0 }, () => {}); return host } })
  parent.tell({ type: 'web-activate' })
  await parent.receives('web-listen')
  parent.tell({ type: 'shutdown' })
  await done
  expect(parent.types).toEqual(['web-validated', 'web-listen'])
})
