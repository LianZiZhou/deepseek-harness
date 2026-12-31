/** 在原端口用首次登录的 Cookie 读写同一 Session 的定时任务。 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule'
import { expect, it, vi } from 'vitest'
import { webGet, webRequest } from './default-web-process.ts'
import { startHotWeb } from './hot-handoff-process.ts'

async function login(url: URL, signal: AbortSignal) {
  const auth = await webGet(url, signal)
  const cookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
  if (!cookie) throw new Error('Web did not issue a login cookie')
  return async (method: string, args: object): Promise<unknown> => {
    const rpcId = randomUUID()
    const response = await webRequest(new URL(`/api/${method}`, url), signal, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    })
    expect(response.status, response.text).toBe(200)
    const envelope = JSON.parse(response.text) as { result: { value?: unknown } }
    expect(envelope).toMatchObject({ type: 'server-response', rpcId, result: { ok: true } })
    return envelope.result.value
  }
}

// Windows 没有 POSIX 的 SIGHUP 换代语义。
it.skipIf(process.platform === 'win32')('keeps the login, Session and task across two Web handoffs and a rejected candidate', async (test) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-web-hot-handoff-'))
  test.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const patch = join(root, 'handoff.patch.yml')
  await writeFile(patch, '[]\n')
  const web = await startHotWeb(test, root, patch)
  const rpc = await login(web.url, test.signal)
  const sessionId = randomUUID()
  expect(await rpc('session/create', { request: { sessionId, cwd: root } })).toMatchObject({ sessionId })
  const target = { kind: 'session', sessionId }
  const task = await rpc('schedule/create', { request: {
    title: 'Retained task', prompt: 'Review changes', timing: { kind: 'after', after_seconds: 86_400 }, target,
  } }) as ScheduleCatalogEntry
  expect(task).toMatchObject({ title: 'Retained task', status: 'active', target })

  const verify = async (expected: ScheduleCatalogEntry) => {
    const anonymous = await webRequest(new URL('/api/session/list', web.url), test.signal, { method: 'POST' })
    expect(anonymous.status).toBe(401)
    expect(await rpc('session/list', { _request: {} })).toMatchObject({ items: [{ sessionId }] })
    expect(await rpc('schedule/catalog', {})).toEqual([expected])
  }
  const expectExited = async (pid: number) => {
    await vi.waitFor(() => {
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
    }, { timeout: test.task.timeout })
  }
  await verify(task)
  const second = await web.reload()
  expect(second).not.toBe(web.pid)
  await expectExited(web.pid)
  await verify(task)

  // 预检必须拒绝语法错误的配置，原进程仍能接受并持久化写入。
  await writeFile(patch, '[\n')
  expect(await web.reload('resumed')).toBe(second)
  await verify(task)
  const edited = await rpc('schedule/edit', { request: {
    id: task.id, action: 'update', patch: { title: 'Edited after rejection' }, expectedUpdatedAt: task.updatedAt,
  } }) as ScheduleCatalogEntry
  expect(edited).toMatchObject({ id: task.id, title: 'Edited after rejection', status: 'active', target })
  await verify(edited)

  await writeFile(patch, '[]\n')
  const third = await web.reload()
  expect([web.pid, second]).not.toContain(third)
  await expectExited(second)
  await verify(edited)
  await web.stop()
  await expectExited(third)
})
