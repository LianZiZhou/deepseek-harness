/** 独立 Node 进程模拟 Web 应用，监听、派发和回收均由真实父进程执行。 */
import { spawn } from 'node:child_process'
import { Socket } from 'node:net'
import { HANDOFF_FORMATS } from '../src/host-handoff/formats.ts'
import type { DesktopKeeperMessage } from '../src/host-handoff/types.ts'
import { runWebSupervisor } from '../src/web-supervisor.ts'
import { WEB_HANDOFF_PROTOCOL, type WebParentMessage, type WebWorkerMessage } from '../src/web-supervisor-protocol.ts'

if (process.env.DSH_WEB_WORKER === '1') worker()
else process.exitCode = await runWebSupervisor(process.argv[4] as NodeJS.Platform)

function worker(): void {
  const scenario = process.argv[3]
  const next = process.argv.includes('--no-open')
  if (process.argv[2] !== 'web' || !process.execArgv.includes('--no-warnings') || process.env.DSH_WEB_HOT_UPGRADE) {
    process.exit(11)
  }
  const send = (message: WebWorkerMessage | DesktopKeeperMessage): void => { process.send?.(message) }
  let links: number[] | undefined
  let kept = false
  let pending: Socket | undefined
  process.once('disconnect', () => { process.exit(0) })
  process.on('message', (message: WebParentMessage | DesktopKeeperMessage, handle) => {
    switch (message.type) {
      case 'keepers':
        links = message.keepers.map(row => row.keeper)
        break
      case 'web-activate':
        if (links === undefined) process.exit(12)
        send({ type: 'web-listen', host: next && scenario === 'mismatch' ? 'localhost' : '127.0.0.1', port: 0 })
        break
      case 'web-bound':
        if ('error' in message) process.exit(13)
        send({ type: 'web-ready' })
        break
      case 'web-socket':
        if (!(handle instanceof Socket) || kept) process.exit(14)
        handle.once('data', (data: Buffer) => {
          if (data.toString() === 'keeper') {
            pending = handle
            const keeper = links?.[0]
            if (keeper === undefined) process.exit(17)
            send({ type: 'keeper-frame', keeper, frame: 'echo' })
          } else handle.end(`${process.pid}:${String(data)}`)
        })
        handle.resume()
        break
      case 'web-drain':
        if (scenario === 'abort') send({ type: 'web-resumed' })
        else send({ type: 'web-hold-sockets' })
        break
      case 'web-sockets-held':
        if (scenario === 'cancel') {
          process.stderr.write(`held pid=${process.pid}\n`)
          return
        }
        if (scenario === 'keeper') {
          kept = true
          send({ type: 'web-released', units: { pid: process.pid } })
          // 过代消息不得使保留进程重新获得写入权。
          send({ type: 'web-ready' })
          send({ type: 'web-resumed' })
          return
        }
        if (scenario === 'pause') {
          process.once('SIGUSR2', release)
          process.stderr.write(`held pid=${process.pid}\n`)
        } else release()
        break
      case 'web-drain-cancel':
        send({ type: 'web-resumed' })
        break
      case 'keeper-frame':
        if (kept) {
          send({ type: 'keeper-frame', frame: `${process.pid}:${String(message.frame)}` })
        } else pending?.end(String(message.frame))
        break
      case 'shutdown':
        process.stderr.write(`shutdown pid=${process.pid}\n`, () => { process.exit(0) })
        break
      case 'keeper-gone':
        process.stderr.write(`lost keeper=${message.keeper}\n`)
        break
      case 'keeper-units':
        break
      default:
        message satisfies never
    }
  })

  function release(): void {
    process.send?.({ type: 'web-released' } satisfies WebWorkerMessage, () => { process.exit(0) })
  }
  if (scenario === 'output') {
    // 脱离本进程的后代仍持有输出管道，不能阻止父进程确认退出。
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
      detached: true, stdio: ['ignore', 'inherit', 'inherit'],
    })
    holder.unref()
    process.stderr.write(`holder pid=${String(holder.pid)}\n`)
    process.stdin.once('end', () => { process.stdout.write(`stdin ended pid=${process.pid}\n`) }).resume()
  }
  if (next && scenario === 'invalid') process.exit(15)
  if (next && scenario === 'cancel') {
    process.once('SIGUSR2', () => { process.exit(16) })
    process.stderr.write(`candidate pid=${process.pid}\n`)
  }
  const formats = next && scenario === 'incompatible' ? { ...HANDOFF_FORMATS, parkedSessions: 999 } : HANDOFF_FORMATS
  send({ type: 'web-validated', protocol: WEB_HANDOFF_PROTOCOL, formats })
}
