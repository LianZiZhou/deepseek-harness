/** 应用已销毁的 Host 进程：用产品的连接和保留逻辑持有一个真实命令。 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import type { HandedOverJob, JobId, JobOutcome, JobOutputRead } from '@deepseek-ai/dsh-jobs'
import { KeeperBridge } from '../../../desktop-host/src/keeper-bridge.ts'
import { KeeperLinks, WorkKeeper } from '@deepseek-ai/dsh/host-handoff'

/** keeper 被测试清理程序强制结束时，命令也随 IPC 断开退出。 */
const command = spawn(process.execPath, ['-e',
  'process.on("disconnect", () => process.exit()); setInterval(() => console.log("tick"), 20)',
], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore', 'ipc'] })
const chunks: JobOutputRead['chunks'][number][] = []
let total = 0
const listeners = new Set<() => void>()
assert(command.stdout)
command.stdout.setEncoding('utf8').on('data', (text: string) => {
  chunks.push({ at: total, text })
  total += Buffer.byteLength(text)
  for (const listener of listeners) listener()
  process.stdout.write('keeper log\n')
})
const done = new Promise<JobOutcome>((resolve) => {
  command.once('close', () => { resolve({ status: 'killed' }) })
})
const job: HandedOverJob = {
  record: () => ({
    id: `job-${String(process.pid)}` as JobId, kind: 'bash', label: String(command.pid), startedAt: 0,
    output: { chunks, total, cursor: 0, spillPaths: [] },
  }),
  readFrom: from => ({ chunks: chunks.filter(({ at }) => at >= from), next: total, lossy: false }),
  subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  cancel: () => { command.kill('SIGKILL') },
  done,
}

for (const output of [process.stdout, process.stderr]) output.on('error', () => {})
const bridge = new KeeperBridge(process)
const links = new KeeperLinks(bridge)
const keeper: WorkKeeper = new WorkKeeper(links.serve((frame) => { keeper.receive(frame) }), () => { links.report(keeper.units) })
keeper.keepJob(job, false)
bridge.on('message', (message) => {
  if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown') void keeper.end()
})
bridge.once('disconnect', () => { void keeper.end() })
bridge.serve()
await once(command.stdout, 'data')
process.send?.({ type: 'shutdown-complete', units: keeper.units, pid: process.pid })
void keeper.finished.then(async () => { await links.idle; process.exit() })
