/** 候选 Web 进程的只读配置检查，以及已激活 Host 的撤销和释放顺序。 */

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { expect, it, onTestFinished, vi } from 'vitest'
import { prepareProfile, type RunProfileOptions } from '../src/profile-boot.ts'
import { createProcessShutdown, PROCESS_SHUTDOWN_TIMEOUT_MS } from '../src/process-shutdown.ts'
import { activeWebHost, validateWebProfile, type WebHostParts } from '../src/web-worker.ts'

async function harnessHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'dsh-web-worker-'))
  vi.stubEnv('DSH_HOME', home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  return home
}

/** 目录中每个文件的内容。 */
async function contents(root: string): Promise<Record<string, string>> {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  const entries = await Promise.all(files.map(async ({ parentPath, name }) => {
    const path = join(parentPath, name)
    return [path, await readFile(path, 'utf8')] as const
  }))
  return Object.fromEntries<string>(entries)
}

function options(patchFiles: readonly string[] = []): RunProfileOptions {
  return { environment: createLaunchEnvironmentSnapshot([]), profile: 'web', patchFiles, args: [] }
}

it('首次启动前不创建 profile', async () => {
  const home = await harnessHome()
  await validateWebProfile(options())
  expect(await readdir(home)).toEqual([])
})

it('读取现有 profile 和 overlay 而不改动文件', async () => {
  const home = await harnessHome()
  const { dir } = prepareProfile('web')
  // 运行中的 Host 可能写回此文件，预检不能重置它。
  await writeFile(join(dir, 'cordis.yml'), '# written by the running Host\n[]\n')
  const overlay = join(home, 'overlay.yml')
  await writeFile(overlay, '[]\n')
  const before = await contents(home)
  await validateWebProfile(options([overlay]))
  expect(await contents(home)).toEqual(before)
})

it.each(['profile', 'overlay'] as const)('拒绝无法解析的 %s 配置', async (layer) => {
  const home = await harnessHome()
  const { patchPath } = prepareProfile('web')
  const overlay = join(home, 'overlay.yml')
  await writeFile(overlay, '[]\n')
  await writeFile(layer === 'profile' ? patchPath : overlay, '- [broken: yaml\n')
  await expect(validateWebProfile(options([overlay]))).rejects.toThrow()
})

it('拒绝会在每次换代时重建 profile 的参数', async () => {
  await harnessHome()
  await expect(validateWebProfile({ ...options(), fromDefaultProfile: 'web' }))
    .rejects.toMatchObject({ name: 'WebWorkerError', code: 'WEB_WORKER_UNSUPPORTED_CONFIGURATION' })
})

/** 按顺序记录操作的 Host；`failing` 中的操作会拒绝。 */
function recordedHost(overrides: Partial<WebHostParts> = {}) {
  const calls: string[] = []
  const failing = new Set<string>()
  const host = activeWebHost({
    control: async (action) => {
      calls.push(action)
      if (failing.has(action)) throw new Error(`${action} failed`)
      return { agents: 0, held: 0, tasks: 0, terminals: false, ending: { tasks: 0, terminals: false } }
    },
    webServer: { holdUpgrades: async () => {
      calls.push('hold upgrades')
      return () => { calls.push('release upgrades') }
    } },
    adopted: { handOver: async () => { calls.push('hand over') } },
    links: { serve: () => () => {}, report: () => {} },
    shutdown: createProcessShutdown(async () => {}, vi.fn(), vi.fn()),
    ...overrides,
  })
  const drain = () => host.drain(new AbortController().signal, async () => { calls.push('hold sockets') })
  return { host, calls, failing, drain }
}

it('撤销时先恢复 Session，再放行定时投递和新请求', async () => {
  const { host, calls, drain } = recordedHost()
  await drain()
  expect(calls.splice(0)).toEqual(['hold', 'hold sockets', 'hold upgrades', 'lock', 'park'])
  await host.resume()
  expect(calls).toEqual(['resume', 'unlock', 'release upgrades'])
})

it('Session 未恢复时保持锁定', async () => {
  const { host, calls, failing, drain } = recordedHost()
  await drain()
  calls.length = 0
  failing.add('resume')
  await expect(host.resume()).rejects.toThrow('resume failed')
  expect(calls).toEqual(['resume'])
})

it('保存进度失败时解锁', async () => {
  const { calls, failing, drain } = recordedHost()
  failing.add('park')
  await expect(drain()).rejects.toThrow('park failed')
  expect(calls.slice(-3)).toEqual(['park', 'unlock', 'release upgrades'])
})

it('插件清理超过退出时限时，释放仍等待清理完成而不退出进程', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const cleaned = Promise.withResolvers<undefined>()
  const exit = vi.fn()
  const { host, calls } = recordedHost({ shutdown: createProcessShutdown(async () => { await cleaned.promise }, exit, vi.fn()) })
  const released = vi.fn()
  const releasing = host.release().then(released)
  await vi.advanceTimersByTimeAsync(PROCESS_SHUTDOWN_TIMEOUT_MS * 2)
  expect(calls).toEqual(['hand over'])
  expect(exit).not.toHaveBeenCalled()
  expect(released).not.toHaveBeenCalled()
  cleaned.resolve(undefined)
  await releasing
  expect(released).toHaveBeenCalledExactlyOnceWith(undefined)
  expect(exit).not.toHaveBeenCalled()
})
