/** 稳定的 Web 监听进程。只有当前代能接收连接及控制保留工作。 */

import { fork, type ChildProcess, type ForkOptions, type SpawnOptions } from 'node:child_process'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { createServer, type Socket } from 'node:net'
import { z } from 'zod'
import { incompatibleHandoff, type HandoffFormats } from './host-handoff/formats.ts'
import type { DesktopKeeperMessage } from './host-handoff/types.ts'
import { PROCESS_SHUTDOWN_TIMEOUT_MS } from './process-shutdown.ts'
import { WEB_HANDOFF_PROTOCOL, type WebParentMessage } from './web-supervisor-protocol.ts'
import { listenForWebControl } from './web-supervisor-trigger.ts'

const workerMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('web-validated'), protocol: z.int(),
    formats: z.strictObject({ protocol: z.int(), keptWork: z.int(), parkedSessions: z.int(), sessionFormat: z.int() }),
  }),
  z.object({ type: z.literal('web-hold-sockets') }),
  z.object({ type: z.literal('web-listen'), host: z.string().min(1), port: z.int().min(0).max(65535) }),
  z.object({ type: z.literal('web-ready') }),
  z.object({ type: z.literal('web-released'), units: z.unknown().optional() }),
  z.object({ type: z.literal('web-resumed') }),
  z.object({ type: z.literal('web-fatal'), message: z.string() }),
  z.object({ type: z.literal('keeper-frame'), keeper: z.int().exactOptional(), frame: z.unknown() }),
  z.object({ type: z.literal('keeper-units'), units: z.unknown() }),
])

interface Host {
  child: ChildProcess
  formats: HandoffFormats
}

type Phase =
  | { tag: 'checking'; candidate: ChildProcess; current: Host | undefined }
  | { tag: 'draining' | 'holding'; current: Host; next: Host }
  | { tag: 'cancelling'; current: Host; next: Host | undefined; held: boolean }
  | { tag: 'retiring'; previous: ChildProcess; next: Host }
  | { tag: 'activating' | 'binding' | 'bound' | 'active'; current: Host }
  | { tag: 'stopping'; current: Host | undefined }

interface Keeper {
  keeper: number
  child: ChildProcess
  units: unknown
  lost: boolean
}

const MAX_WAITING = 128
const CONNECTION_TIMEOUT = 30_000
const START_TIMEOUT = 60_000
const DRAIN_TIMEOUT = 300_000
/** 子进程退出后，等待其剩余输出的时间；它的后代可能仍持有同一管道。 */
const OUTPUT_TIMEOUT = 1_000

function log(message: string): void {
  process.stderr.write(`dsh web: ${message}\n`)
}

/**
 * 启动一代子进程，使终端产生的信号只到达父进程。POSIX 使用独立会话；Windows 使用独立的隐藏控制台，
 * 此时子进程不能继承任何标准流，所以由父进程转发输出，并独占标准输入。
 */
function forkWorker(platform: NodeJS.Platform, entry: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess {
  if (platform !== 'win32') return fork(entry, args, { env, detached: true })
  const options: ForkOptions & Pick<SpawnOptions, 'windowsHide'> = {
    env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  }
  const child = fork(entry, args, options)
  // Windows 的管道写入是同步的。必须持续读取，否则子进程会停住。
  child.stdout?.on('data', (chunk: Buffer) => { process.stdout.write(chunk) })
  child.stderr?.on('data', (chunk: Buffer) => { process.stderr.write(chunk) })
  child.once('exit', () => {
    const timer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy() }, OUTPUT_TIMEOUT)
    child.once('close', () => { clearTimeout(timer) })
  })
  return child
}

function stopChild(child: ChildProcess): Promise<void> {
  if (child.connected) child.send({ type: 'shutdown' } satisfies WebParentMessage, () => { /* 只以进程退出为准。 */ })
  let timer = setTimeout(() => {
    log(`worker pid=${String(child.pid)} did not shut down; sending SIGTERM`)
    child.kill('SIGTERM')
    timer = setTimeout(() => { child.kill('SIGKILL') }, PROCESS_SHUTDOWN_TIMEOUT_MS)
  }, PROCESS_SHUTDOWN_TIMEOUT_MS * 2)
  return new Promise((resolve) => {
    child.once('close', () => { clearTimeout(timer); resolve() })
  })
}

/**
 * 使用启动本进程的 Node 参数和 CLI 入口逐代启动 Web，直到收到退出信号或失去唯一写入者。
 * @param platform - 决定换代触发方式和子进程隔离方式的平台。
 * @returns 所有子进程退出且监听关闭后的 CLI 退出码。
 */
export async function runWebSupervisor(platform: NodeJS.Platform = process.platform): Promise<number> {
  const entry = process.argv[1]
  const args = process.argv.slice(2)
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_WEB_WORKER: '1' }
  delete env.DSH_WEB_HOT_UPGRADE
  const children = new Set<ChildProcess>()
  const closing = new Map<ChildProcess, Promise<void>>()
  const keepers = new Map<number, Keeper>()
  let nextId = 1
  const stopped = Promise.withResolvers<number>()
  const waiting = new Map<Socket, NodeJS.Timeout>()
  let sending = 0
  const server = createServer({ pauseOnConnect: true, noDelay: true }, accept)
  let address: { host: string; port: number } | undefined
  let phase: Phase
  let deadline: NodeJS.Timeout | undefined

  function transition(next: Phase, timeout?: number): void {
    phase = next
    clearTimeout(deadline)
    if (timeout === undefined) return
    deadline = setTimeout(() => {
      log(`${next.tag} timed out`)
      if (next.tag === 'checking' && next.current !== undefined) resume(next.current, next.candidate)
      else if (next.tag === 'draining' || next.tag === 'holding') cancel(next.current, next.next)
      else stop(1)
    }, timeout)
  }

  function stop(code: number): void {
    if (phase.tag === 'stopping') return
    transition({ tag: 'stopping', current: 'current' in phase ? phase.current : undefined })
    stopped.resolve(code)
  }

  function shutdown(child: ChildProcess): Promise<void> {
    const exited = closing.get(child) ?? stopChild(child)
    closing.set(child, exited)
    return exited
  }

  function start(current?: Host): void {
    if (entry === undefined) throw new HarnessError('dsh web: missing CLI entry point', 'WEB_CLI_ENTRY_MISSING')
    let child: ChildProcess
    try {
      const argv = current === undefined ? args : [...args, '--no-open']
      child = forkWorker(platform, entry, argv, env)
    } catch (error) {
      log(`cannot fork worker: ${String(error)}`)
      if (current === undefined) throw error
      serve(current, 'resumed')
      return
    }
    transition({ tag: 'checking', candidate: child, current }, START_TIMEOUT)
    children.add(child)
    child.on('message', (message: unknown) => { receive(child, message) })
    child.on('error', (error) => { failed(child, error.message) })
    // IPC 断开不代表进程已退出；即便子进程卡在清理阶段，也要收回它。
    child.once('disconnect', () => { if (children.has(child)) void shutdown(child) })
    child.once('close', (code, signal) => {
      children.delete(child)
      closing.delete(child)
      if (phase.tag === 'stopping') return
      const keeper = kept(child)
      if (keeper !== undefined) {
        keeper.lost = true
        const host = owner()
        if (host?.connected) {
          send(host, { type: 'keeper-gone', keeper: keeper.keeper })
          if (phase.tag !== 'draining' && phase.tag !== 'holding' && phase.tag !== 'cancelling') keepers.delete(keeper.keeper)
        }
        return
      }
      if (phase.tag === 'retiring' && phase.previous === child && code === 0) activate(phase.next)
      else if (phase.tag === 'activating' && phase.current.child === child && address === undefined && code === 0) stop(0)
      else failed(child, `exited (code ${String(code)}, signal ${String(signal)})`)
    })
  }

  function failed(child: ChildProcess, reason: string): void {
    if (phase.tag === 'stopping') return
    const detail = `worker pid=${String(child.pid)} ${reason}`
    if (phase.tag === 'checking' && phase.candidate === child && phase.current !== undefined) {
      log(detail)
      resume(phase.current, child)
    } else if ((phase.tag === 'draining' || phase.tag === 'holding' || phase.tag === 'cancelling') && phase.next?.child === child) {
      log(detail)
      if (children.has(child)) void shutdown(child)
      cancel(phase.current, undefined)
    } else if (owner() === child || ('candidate' in phase && phase.candidate === child)
      || (phase.tag === 'retiring' && (phase.next.child === child || phase.previous === child))) {
      log(`${detail}; stopping without replaying work`)
      stop(1)
    }
  }

  function cancel(current: Host, next: Host | undefined): void {
    // 取消可能晚于不可撤销的释放，只有旧代能确认是否继续服务。
    const held = phase.tag === 'holding' || (phase.tag === 'cancelling' && phase.held)
    transition({ tag: 'cancelling', current, next, held }, START_TIMEOUT)
    send(current.child, { type: 'web-drain-cancel' })
  }

  function resume(current: Host, candidate: ChildProcess | undefined): void {
    if (candidate !== undefined && children.has(candidate)) void shutdown(candidate)
    // 旧代继续服务时已收到 keeper-gone，后续换代不再重复报告。
    for (const [id, keeper] of keepers) if (keeper.lost) keepers.delete(id)
    serve(current, 'resumed')
  }

  function activate(current: Host): void {
    transition({ tag: 'activating', current }, START_TIMEOUT)
    const announcements = Array.from(keepers.values(), ({ keeper, units, lost }) => ({ keeper, units, lost }))
    send(current.child, { type: 'keepers', keepers: announcements })
    for (const { keeper, lost } of announcements) if (lost) keepers.delete(keeper)
    send(current.child, { type: 'web-activate' })
  }

  function owner(): ChildProcess | undefined {
    return 'current' in phase ? phase.current?.child : undefined
  }

  function kept(child: ChildProcess): Keeper | undefined {
    return [...keepers.values()].find(keeper => keeper.child === child)
  }

  function send(child: ChildProcess, message: WebParentMessage | DesktopKeeperMessage): void {
    if (!child.connected) return
    child.send(message, (error) => { if (error) failed(child, error.message) })
  }

  function receive(child: ChildProcess, value: unknown): void {
    const parsed = workerMessage.safeParse(value)
    if (!parsed.success) {
      if (phase.tag === 'checking' && phase.candidate === child) failed(child, 'invalid preflight message')
      return
    }
    const message = parsed.data
    const keeper = kept(child)
    if (keeper !== undefined) {
      if (message.type === 'keeper-units') keeper.units = message.units
      const host = owner()
      if (message.type === 'keeper-frame' && host !== undefined) {
        send(host, { type: 'keeper-frame', keeper: keeper.keeper, frame: message.frame })
      }
      return
    }
    if (phase.tag === 'stopping' && message.type !== 'keeper-frame') return
    if (message.type === 'web-fatal') {
      failed(child, message.message)
      return
    }
    if (phase.tag === 'checking' && phase.candidate === child && message.type === 'web-validated') {
      const { current } = phase
      const next = { child, formats: message.formats }
      const issue = message.protocol !== WEB_HANDOFF_PROTOCOL ? 'incompatible Web protocol'
        : incompatibleHandoff(message.formats, current?.formats)
      if (issue !== undefined) failed(child, issue)
      else if (current === undefined) activate(next)
      else {
        transition({ tag: 'draining', current, next }, DRAIN_TIMEOUT)
        send(current.child, { type: 'web-drain' })
      }
      return
    }
    if (child !== owner()) return
    if (message.type === 'keeper-frame' && message.keeper !== undefined) {
      const target = keepers.get(message.keeper)
      if (target !== undefined && !target.lost) send(target.child, { type: 'keeper-frame', frame: message.frame })
    } else if (phase.tag === 'activating' && message.type === 'web-listen') {
      bind(phase.current, message.host, message.port)
    } else if (phase.tag === 'bound' && message.type === 'web-ready') {
      serve(phase.current, 'ready')
    } else if (phase.tag === 'draining' && message.type === 'web-hold-sockets') {
      transition({ ...phase, tag: 'holding' }, START_TIMEOUT)
      send(child, { type: 'web-sockets-held' })
    } else if (phase.tag === 'draining' || phase.tag === 'holding' || phase.tag === 'cancelling') {
      const { current, next } = phase
      if (message.type === 'web-resumed') resume(current, next?.child)
      else if (message.type === 'web-released') {
        if (phase.tag === 'draining' || (phase.tag === 'cancelling' && !phase.held)) {
          log('worker released before socket handoff')
          stop(1)
        } else if (next === undefined) {
          log('worker released after candidate failure; cannot resume')
          stop(1)
        } else if (message.units !== undefined) {
          const keeper = nextId++
          keepers.set(keeper, { keeper, child, units: message.units, lost: false })
          activate(next)
        } else {
          transition({ tag: 'retiring', previous: child, next }, START_TIMEOUT)
        }
      }
    }
  }

  function bind(current: Host, host: string, port: number): void {
    transition({ tag: 'binding', current }, START_TIMEOUT)
    if (address !== undefined) {
      if (address.host !== host || (port !== 0 && address.port !== port)) {
        bindError('the listener address changed; restart dsh web')
        return
      }
      bound(current, address.port)
      return
    }
    server.listen({ host, port }, () => {
      if (phase.tag !== 'binding') return
      const assigned = server.address()
      if (assigned === null || typeof assigned === 'string') {
        bindError('missing TCP listener address')
        return
      }
      address = { host, port: assigned.port }
      bound(current, assigned.port)
    })
  }

  function bound(current: Host, port: number): void {
    transition({ tag: 'bound', current }, START_TIMEOUT)
    send(current.child, { type: 'web-bound', port })
  }

  function bindError(error: string): void {
    if (phase.tag === 'binding') send(phase.current.child, { type: 'web-bound', error })
    log(`cannot listen: ${error}`)
    stop(1)
  }

  function serve(current: Host, status: 'ready' | 'resumed'): void {
    transition({ tag: 'active', current })
    log(`${status} pid=${String(current.child.pid)} port=${String(address?.port)} supervisor=${process.pid} keepers=${keepers.size}`)
    for (const [socket, timer] of waiting) {
      clearTimeout(timer)
      waiting.delete(socket)
      if (!socket.destroyed) transfer(current.child, socket)
    }
  }

  function accept(socket: Socket): void {
    if (phase.tag === 'stopping' || waiting.size + sending >= MAX_WAITING) {
      socket.destroy()
      return
    }
    socket.once('error', () => { socket.destroy() })
    if ((phase.tag === 'active' || phase.tag === 'checking' || phase.tag === 'draining') && phase.current !== undefined) {
      transfer(phase.current.child, socket)
      return
    }
    const timer = setTimeout(() => { socket.destroy() }, CONNECTION_TIMEOUT)
    waiting.set(socket, timer)
    socket.once('close', () => {
      clearTimeout(timer)
      waiting.delete(socket)
    })
  }

  function transfer(child: ChildProcess, socket: Socket): void {
    if (!child.connected) {
      socket.destroy()
      return
    }
    // 句柄一经发送就不再重投；即使发送失败也不能排除对方已读取请求。
    sending++
    child.send({ type: 'web-socket' } satisfies WebParentMessage, socket, { keepOpen: false }, (error) => {
      sending--
      if (error) socket.destroy()
    })
  }

  function upgrade(): void {
    if (phase.tag === 'active') start(phase.current)
    else if (phase.tag !== 'stopping') log(`upgrade request ignored while ${phase.tag}`)
  }

  server.on('error', (error) => { bindError(error.message) })
  start()
  const closeControl = listenForWebControl(platform, { upgrade, stop, log })
  try {
    const code = await stopped.promise
    // 监听句柄在 close 时停止接收连接。崩溃的子进程无法回报转交过的套接字计数，不能再等 close 回调。
    server.close()
    for (const socket of waiting.keys()) socket.destroy()
    // 先让应用完成持久化并释放保留工作，再关闭中继的另一端。
    await Promise.all([...children].filter(child => kept(child) === undefined).map(shutdown))
    await Promise.all([...children].map(shutdown))
    return code
  } finally {
    closeControl()
  }
}
