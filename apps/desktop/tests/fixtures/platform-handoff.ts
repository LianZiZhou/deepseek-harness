/** 独立的 Main 进程。首次交接后直接退出；接替者在退出时回收原 Host 和终端。 */

import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { parseRemoteStreamServerMessage, REMOTE_STREAM_MUX_PATH } from '@deepseek-ai/dsh-api-gateway/stream-protocol'
import WebSocket from 'ws'
import { desktopHandoffFormats } from '../../src/host-handoff.ts'
import { DesktopHostKeepers } from '../../src/host-keepers.ts'
import { DesktopHostProcess, probeDesktopHost, type DesktopHostReady } from '../../src/host-process.ts'

const [phase = '', project = '', profile = '', primary = '', node = '', directory = ''] = process.argv.slice(2)
const agentId = 'handoff-session'
const id = 'handoff-terminal'

async function invoke(ready: DesktopHostReady, method: string, args: object): Promise<void> {
  const response = await fetch(new URL(`/api/${method}`, ready.url), {
    method: 'POST', headers: { cookie: ready.authenticationCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
    signal: AbortSignal.timeout(10_000), redirect: 'error',
  })
  const text = await response.text()
  assert.ok(response.ok && (JSON.parse(text) as { result: { ok: boolean } }).result.ok, `${method}: ${text}`)
}

async function interact(ready: DesktopHostReady): Promise<number> {
  // 无模型回合的空会话不落盘；新 Host 只重新创建会话，不重新创建终端。
  await invoke(ready, 'session/create', { request: { sessionId: agentId, cwd: profile, agentPreset: 'standard' } })
  if (phase === 'before') await invoke(ready, 'terminal/create', { agentId, request: { id, cols: 100, rows: 30 } })
  const url = new URL(REMOTE_STREAM_MUX_PATH, ready.url)
  url.protocol = 'ws:'
  const socket = new WebSocket(url, { headers: { cookie: ready.authenticationCookie, origin: new URL(ready.url).origin } })
  const closed = new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
  const signal = AbortSignal.timeout(15_000)
  try {
    await once(socket, 'open', { signal })
    const streamId = randomUUID()
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint: 'terminal/attach', payload: { args: { agentId, id } } }))
    let output = ''
    let sent = false
    for await (const [bytes] of on(socket, 'message', { signal, close: ['close'] })) {
      assert.ok(Buffer.isBuffer(bytes))
      const frame = parseRemoteStreamServerMessage(bytes.toString('utf8'))
      assert.ok(frame.type === 'item', JSON.stringify(frame))
      const item = frame.value as { type: string; data: string; screen: string }
      if (item.type === 'snapshot') {
        if (phase === 'after') assert.match(item.screen, /reply-before-[0-9]+/u)
        output = item.screen
      } else if (item.type === 'output') output += item.data
      if (!sent && output.includes('listening')) {
        sent = true
        socket.send(JSON.stringify({ type: 'item', streamId, value: { type: 'write', sequence: 1, data: `${phase}\r` } }))
      }
      const match = new RegExp(`reply-${phase}-([0-9]+)[^0-9]`, 'u').exec(output)
      if (match) return Number(match[1])
    }
    throw new Error(`Terminal ended without replying: ${output}`)
  } finally {
    socket.terminate()
    await closed
  }
}

const reclaimed: number[] = []
const keepers = new DesktopHostKeepers({ directory, leaseMs: 60_000, onReconnectedExit: (pid) => { reclaimed.push(pid) } })
const restoration = await keepers.restoreAfterInstall()
let host: DesktopHostProcess | undefined
try {
  const after = phase === 'after'
  assert.equal(restoration.lost, 0)
  assert.equal(restoration.restored, after ? 1 : 0)
  const expectedFormats = after ? desktopHandoffFormats(restoration.formats) : await probeDesktopHost(node, project)
  assert.ok(expectedFormats)
  let pid: number | undefined
  host = new DesktopHostProcess(after ? process.execPath : node, project, profile, {
    independent: true, primaryRuntime: primary, expectedFormats, keeperChannel: keepers.channel,
    channels: [{ attach(child) { pid = child.pid; return () => false } }],
  })
  const ready = await host.start()
  await host.updateTasks('resume')
  const terminal = await interact(ready)
  assert.ok(pid && terminal > 1)
  if (!after) {
    const locked = await host.updateTasks('lock')
    assert.ok(locked.terminals && !locked.ending.terminals)
    await host.stop(true, (owned, units) => { keepers.keep(owned, units, true) })
    assert.equal((await keepers.prepareInstall(host.formats)).keepers, 1)
  } else {
    await host.stop(true)
    await keepers.stop()
  }
  process.stdout.write(JSON.stringify({ main: process.pid, host: pid, terminal, reclaimed }), () => { process.exit() })
} catch (error) {
  try { await host?.stop() } finally { await keepers.stop() }
  throw error
}
