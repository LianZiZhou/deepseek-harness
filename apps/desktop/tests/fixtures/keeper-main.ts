/**
 * 即将退出的 Main 进程。参数依次为记录目录、等待毫秒数、动作和新启动的 keeper 数：`install` 移交后退出，`abort` 移交后撤回再退出。
 * 启动时先接替上一个 Main 的 keeper，标准输出为一行结果。
 */

import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DesktopHostKeepers } from '../../src/host-keepers.ts'

const [directory = '', leaseMs = '', action = '', count = ''] = process.argv.slice(2)
const keepers = new DesktopHostKeepers({ directory, leaseMs: Number(leaseMs) })
const restoration = await keepers.restoreAfterInstall()
const pids: number[] = []
for (let index = 0; index < Number(count); index += 1) {
  const child = spawn(process.execPath, ['--import', 'tsx/esm', fileURLToPath(new URL('./keeper-host.ts', import.meta.url))], {
    detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  child.stdout?.resume()
  child.stderr?.resume()
  const [{ units, pid }] = await once(child, 'message') as [{ units: unknown; pid: number }]
  const receive = keepers.channel.attach(child, { fail: () => {}, stopping: () => true })
  child.on('message', receive)
  keepers.keep({ child, exited: once(child, 'close') }, units, true)
  pids.push(pid)
}
const prepared = await keepers.prepareInstall({ keptWork: 1 })
if (action === 'abort') await keepers.abortInstall()
process.stdout.write(`${JSON.stringify({ pids, prepared, restoration })}\n`, () => { process.exit() })
