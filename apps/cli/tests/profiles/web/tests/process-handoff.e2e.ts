/** 在独立进程中验证两次 Web 换代对命令、终端和未完成回合的影响。 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { webGet, webRequest } from './default-web-process.ts'
import type { Observation } from './fixtures/process-handoff.ts'
import { startHotWeb } from './hot-handoff-process.ts'

// 换代信号和测试命令分别需要 SIGHUP 和 POSIX Bash。
it.skipIf(process.platform === 'win32')('continues a live command, its waiting turn and a sidebar shell through two Web replacements', async (test) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-process-handoff-'))
  test.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const patch = join(root, 'handoff.patch.yml')
  const configure = (phase: string) => writeFile(patch, JSON.stringify([
    ...['hmr', 'llm-deepseek', 'session-title-llm', 'session-telemetry-otel', 'agent-instructions'].map(id => ({ id, disabled: true })),
    { id: 'agent-default-model', config: { provider: 'handoff', model: 'scripted' } },
    { id: 'terminal-controller', config: { shell: { name: 'bash', path: '/bin/bash', args: ['--noprofile', '--norc', '-i'] } } },
    { insert: [{ id: 'process-handoff', name: new URL('./fixtures/process-handoff.ts', import.meta.url).href, config: { phase } }] },
  ]))
  await configure('A')
  const app = await startHotWeb(test, root, patch, { SHELL: '/bin/bash', DSH_PERMISSION_MODE: 'danger-full-access' })
  const login = await webGet(app.url, test.signal)
  const cookie = login.headers['set-cookie']?.[0]?.split(';')[0]
  if (!cookie) throw new Error(`Missing Web login cookie: ${login.status}`)
  const observe = async (pid: number) => {
    const response = await webRequest(new URL('/api/process-handoff', app.url), test.signal, { method: 'POST', headers: { cookie } })
    expect(response.status, response.text).toBe(200)
    const result = JSON.parse(response.text) as Observation
    expect(result.pid).toBe(pid)
    expect(result.shellPid).toBeGreaterThan(1)
    return result
  }
  const a = await observe(app.pid)
  const starts = await readFile(join(root, 'starts'), 'utf8')
  expect(starts).toMatch(/^\d+\n$/u)
  const line = (phase: string) => `output-${phase}-${starts}`
  const { id, startedAt } = a.job
  const running = { id, startedAt, status: 'running' }
  expect(a).toMatchObject({ job: running, output: line('A'), events: [['job/registered', id]] })
  expect(a.requests).toHaveLength(2)
  const { shellPid } = a
  expect(process.kill(shellPid, 0)).toBe(true)
  await configure('B')
  const b = await observe(await app.reload())
  expect(b.pid).not.toBe(a.pid)
  expect(b).toMatchObject({ shellPid, job: running, output: line('A') + line('B') })
  expect(b.screen).toContain(`shell-A-kept-${shellPid}`)
  expect(b.requests).toHaveLength(1)
  const first = b.requests[0]!
  expect(first.tools.map(tool => tool.id)).toEqual(['start', 'wait-A'])
  expect(first.tools[1]!.content).toContain(line('A').trim())
  expect(first.tools[1]!.content).toContain('wait ended early by the host')
  expect(first.inputs).toHaveLength(1)

  await configure('C')
  const c = await observe(await app.reload())
  expect(new Set([a.pid, b.pid, c.pid]).size).toBe(3)
  expect(c).toMatchObject({ shellPid, job: { id, startedAt, status: 'completed', exitCode: 0 }, output: line('A') + line('B') + line('C') })
  expect(c.screen).toContain(`shell-B-kept-${shellPid}`)
  expect(c.events).toEqual([['job/registered', id], ['job/settled', id]])
  expect(c.requests).toHaveLength(3)
  const [continued, queued, notified] = c.requests
  expect(continued!.inputs).toEqual(first.inputs)
  expect(continued!.tools.slice(0, 2)).toEqual(first.tools)
  expect(continued!.tools.map(tool => tool.id)).toEqual(['start', 'wait-A', 'wait-B'])
  const second = continued!.tools[2]!.content
  expect(second).toContain('wait ended early by the host')
  expect(second).toContain(line('B').trim())
  expect(second).not.toContain(line('A').trim())
  expect(queued!.inputs).toHaveLength(2)
  expect(queued!.inputs[1]).toContain('Queued after both handoffs')
  expect(notified!.inputs).toHaveLength(3)
  expect(notified!.inputs[2]).toContain(id)
  expect(await readFile(join(root, 'starts'), 'utf8')).toBe(starts)
  await expect.poll(() => {
    try { return process.kill(shellPid, 0) } catch (error) { return (error as NodeJS.ErrnoException).code }
  }).toBe('ESRCH')
  await app.stop()
})
