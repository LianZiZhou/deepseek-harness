/** 保留的工作跨越 Main 进程更换；keeper、它持有的命令和旧 Main 都是真实进程，当前测试进程是最后一个 Main。 */

import { execFile } from 'node:child_process'
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DesktopHostKeepers } from '../src/host-keepers.ts'
import type { DesktopHostChild } from '../src/host-process.ts'
import { KeeperRecords, reconnectKeeper, type KeeperOffer } from '../src/keeper-bridge.ts'
import { privateKeeperDirectory } from './fixtures/keeper-directory.ts'

const repository = fileURLToPath(new URL('../../..', import.meta.url))
const WAIT = { timeout: 20_000, interval: 20 }

interface MainReport { pids: number[]; prepared: { keepers: number }; restoration: { restored: number; lost: number; formats?: unknown } }
interface Units { jobs: { record: { id: string; label: string } }[] }
interface Announcement { type: 'keepers'; keepers: { keeper: number; units: Units; lost: boolean }[] }

let directory: string
let started: number[]

beforeEach(async () => { directory = await privateKeeperDirectory(); started = [] })
afterEach(async () => {
  // 断言失败时，命令随 keeper 的 IPC 断开而退出。
  for (const pid of started) {
    if (!alive(pid)) continue
    try { process.kill(pid, 'SIGKILL') }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error
    }
  }
  await vi.waitFor(() => { expect(started.filter(alive)).toEqual([]) }, WAIT)
  await rm(directory, { recursive: true, force: true })
})

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

/** 运行一个 Main 直到它退出。 */
async function runMain(action: 'install' | 'abort', count: number, leaseMs = 60_000): Promise<MainReport> {
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', 'tsx/esm', join(repository, 'apps/desktop/tests/fixtures/keeper-main.ts'), directory, String(leaseMs), action, String(count),
  ], {
    cwd: repository, windowsHide: true, timeout: 30_000,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(key))),
      TSX_TSCONFIG_PATH: join(repository, 'tsconfig.base.json'),
    },
  })
  const report = JSON.parse(stdout) as MainReport
  started.push(...report.pids)
  return report
}

async function offers(): Promise<KeeperOffer[]> {
  const { keepers } = JSON.parse(await readFile(join(directory, 'keepers.json'), 'utf8')) as { keepers: { offer: KeeperOffer }[] }
  return keepers.map(({ offer }) => offer)
}

/** 首个 Host 的 Main 一侧。 */
function startHost(keepers: DesktopHostKeepers): {
  sent: unknown[]
  request(keeper: number, method: string, params: object): Promise<unknown>
} {
  const sent: unknown[] = []
  const child: DesktopHostChild = { connected: true, send: (message) => { sent.push(message); return true }, kill: () => true }
  const receive = keepers.channel.attach(child, { fail: () => {}, stopping: () => false })
  let next = 0
  return {
    sent,
    async request(keeper, method, params) {
      const id = String(next += 1)
      receive({ type: 'keeper-frame', keeper, frame: { type: 'request', id, method, params } })
      return await vi.waitFor(() => {
        const answer = sent.map(message => message as { keeper?: number; frame?: { type: string; id: string; value: unknown } })
          .find(message => message.keeper === keeper && message.frame?.type === 'result' && message.frame.id === id)
        if (answer === undefined) throw new Error(`${method} is not answered`)
        return answer.frame?.value
      }, WAIT)
    },
  }
}

const endpoint = (id: string): string => process.platform === 'win32' ? `\\\\.\\pipe\\dsh-keeper-${id}` : `/tmp/dsh-keeper-${id}/bridge.sock`

describe('keepers across a replaced application', { timeout: 60_000 }, () => {
  it('keeps every command running through two application replacements and ends them on quit', async () => {
    const first = await runMain('install', 2)
    expect(first).toMatchObject({ prepared: { keepers: 2 }, restoration: { restored: 0, lost: 0 } })
    const originalOffers = await offers()
    if (process.platform !== 'win32') {
      expect((await stat(join(directory, 'keepers.json'))).mode & 0o777).toBe(0o600)
      expect((await stat(`/tmp/dsh-keeper-${String(originalOffers[0]?.id)}`)).mode & 0o777).toBe(0o700)
    }
    const second = await runMain('install', 1)
    expect(second).toMatchObject({ prepared: { keepers: 3 }, restoration: { restored: 2, lost: 0, formats: { keptWork: 1 } } })

    const reclaimed: number[] = []
    const keepers = new DesktopHostKeepers({
      directory, leaseMs: 60_000,
      onReconnectedExit: (pid) => { reclaimed.push(pid) },
    })
    onTestFinished(() => keepers.stop())
    const lastOffers = await offers()
    expect(await keepers.restoreAfterInstall()).toEqual({ restored: 3, lost: 0, formats: { keptWork: 1 } })
    expect(keepers.active).toBe(3)
    expect(await readdir(directory)).toEqual([])
    // 密钥和端点只能使用一次。
    for (const offer of [...originalOffers, ...lastOffers]) await expect(reconnectKeeper(offer)).rejects.toThrow()

    const host = startHost(keepers)
    const { keepers: announced } = host.sent[0] as Announcement
    expect(announced.map(({ lost }) => lost)).toEqual([false, false, false])
    const keeperPids = [...first.pids, ...second.pids]
    const jobs = announced.map(({ keeper, units }) => ({ keeper, ...units.jobs[0]?.record }))
    expect(jobs.map(({ id }) => id).sort()).toEqual(keeperPids.map(pid => `job-${String(pid)}`).sort())
    const commands = jobs.map(({ label }) => Number(label))
    expect(commands.every(alive)).toBe(true)
    for (const { keeper, id } of jobs) {
      expect(await host.request(keeper, 'list', {})).toMatchObject({ jobs: [{ record: { id } }] })
      const record = await host.request(keeper, 'job.follow', { id }) as { output: { total: number } }
      // 命令在更换期间和重连后都有输出。
      expect(record.output.total).toBeGreaterThan(0)
      await vi.waitFor(() => {
        const reports = host.sent.map(message => message as { keeper?: number; frame?: { method?: string } })
        expect(reports.some(report => report.keeper === keeper && report.frame?.method === 'job.changed')).toBe(true)
      }, WAIT)
    }

    // 模拟 IPC 已断开、系统仍报告旧进程存活，直到允许观察真实的退出状态。
    const kill = process.kill.bind(process)
    const probe = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 0 && keeperPids.includes(pid)) return true
      return kill(pid, signal)
    })
    const stopping = keepers.stop()
    try {
      await vi.waitFor(() => { expect(keepers.active).toBe(0) }, WAIT)
      expect(reclaimed).toEqual([])
    } finally {
      probe.mockRestore()
      await stopping
    }
    expect(reclaimed.toSorted((a, b) => a - b)).toEqual(keeperPids.toSorted((a, b) => a - b))
    await vi.waitFor(() => { expect([...keeperPids, ...commands].filter(alive)).toEqual([]) }, WAIT)
  })

  it('ends the work when no application returns in time and reports it as lost', async () => {
    const { pids } = await runMain('install', 1, 300)
    await vi.waitFor(() => { expect(pids.filter(alive)).toEqual([]) }, WAIT)
    if (process.platform !== 'win32') await expect(stat(endpoint((await offers())[0]?.id ?? ''))).rejects.toThrow('ENOENT')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { vi.restoreAllMocks() })
    const keepers = new DesktopHostKeepers({ directory, leaseMs: 300 })
    expect(await keepers.restoreAfterInstall()).toEqual({ restored: 0, lost: 1, formats: { keptWork: 1 } })
    expect(keepers.active).toBe(0)
    const [announcement] = startHost(keepers).sent as [Announcement]
    expect(announcement).toMatchObject({ type: 'keepers', keepers: [{ keeper: 1, lost: true }] })
    expect(announcement.keepers[0]?.units.jobs).toHaveLength(1)
  })

  it('ends the work with the application after the installation was withdrawn', async () => {
    const { pids, prepared } = await runMain('abort', 1)
    expect(prepared).toEqual({ keepers: 1 })
    await vi.waitFor(() => { expect(pids.filter(alive)).toEqual([]) }, WAIT)
    expect(await new DesktopHostKeepers({ directory, leaseMs: 60_000 }).restoreAfterInstall()).toEqual({ restored: 0, lost: 0 })
  })

  it('rejects a wrong token and unknown messages without giving up the handoff', async () => {
    await runMain('install', 1)
    const [offer] = await offers() as [KeeperOffer]
    await expect(reconnectKeeper({ ...offer, token: '0'.repeat(64) })).rejects.toThrow()
    for (const bytes of ['{"type":"shutdown"}\n', 'not json\n', 'x'.repeat(2_000)]) {
      const socket = connect(endpoint(offer.id))
      socket.on('error', () => {})
      socket.resume().write(bytes)
      await new Promise<void>((resolve) => { socket.once('close', () => { resolve() }) })
    }
    const keepers = new DesktopHostKeepers({ directory, leaseMs: 60_000 })
    expect(await keepers.restoreAfterInstall()).toMatchObject({ restored: 1, lost: 0 })
    await keepers.stop()
    expect(started.filter(alive)).toEqual([])
  })
})

/** 只在测试专用目录或无凭据的测试记录上放宽权限。 */
async function allowRead(path: string, kind: 'file' | 'directory'): Promise<void> {
  if (process.platform !== 'win32') {
    await chmod(path, kind === 'directory' ? 0o755 : 0o644)
    return
  }
  const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe')
  const grant = kind === 'directory' ? '*S-1-1-0:(OI)(CI)R' : '*S-1-1-0:R'
  await promisify(execFile)(icacls, [path, '/grant', grant], { windowsHide: true })
}

describe('keeper handoff records', { timeout: 30_000 }, () => {
  it('refuses to save credentials in a shared directory', async () => {
    const shared = join(directory, 'shared')
    await mkdir(shared, { mode: 0o700 })
    await allowRead(shared, 'directory')
    const keepers = new DesktopHostKeepers({ directory: shared, leaseMs: 1_000 })
    await expect(keepers.prepareInstall({ sessions: 2 })).rejects.toMatchObject({ code: 'KEEPER_PATH_NOT_PRIVATE' })
    expect(await readdir(shared)).toEqual([])
  })

  it('ignores a handoff record that other users can read', async () => {
    await new KeeperRecords(directory).save({ keepers: [], formats: { sessions: 1 } })
    await allowRead(join(directory, 'keepers.json'), 'file')
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { report.mockRestore() })
    expect(await new DesktopHostKeepers({ directory, leaseMs: 1_000 }).restoreAfterInstall()).toEqual({ restored: 0, lost: 0 })
    expect(report).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'KEEPER_PATH_NOT_PRIVATE' }))
  })

  it('does not read, overwrite or withdraw a record through a directory link', async () => {
    const link = join(directory, 'bridge')
    const target = join(directory, 'target')
    const original = { formats: { sessions: 2 }, keepers: [] }
    await new KeeperRecords(target).save(original)
    await symlink(target, link, 'junction')
    const keepers = new DesktopHostKeepers({ directory: link, leaseMs: 1_000 })
    await expect(new KeeperRecords(link).load()).rejects.toMatchObject({ code: 'KEEPER_PATH_NOT_PRIVATE' })
    await expect(keepers.prepareInstall({ sessions: 3 })).rejects.toMatchObject({ code: 'KEEPER_PATH_NOT_PRIVATE' })
    expect(await new KeeperRecords(target).load()).toEqual(original)
  })

  it('accepts a platform-less record only on macOS and rejects a foreign platform', async () => {
    const records = new KeeperRecords(directory)
    const file = join(directory, 'keepers.json')
    const legacy = { version: 1, keepers: [], formats: { sessions: 2 } }
    await writeFile(file, JSON.stringify(legacy), { mode: 0o600 })
    if (process.platform === 'darwin') expect(await records.load()).toEqual({ keepers: [], formats: legacy.formats })
    else await expect(records.load()).rejects.toMatchObject({ code: 'KEEPER_RECORD_PLATFORM' })
    const platform = process.platform === 'linux' ? 'win32' : 'linux'
    await writeFile(file, JSON.stringify({ ...legacy, platform }))
    await expect(records.load()).rejects.toMatchObject({ code: 'KEEPER_RECORD_PLATFORM' })
  })

  it('keeps malformed credentials out of diagnostics', async () => {
    await writeFile(join(directory, 'keepers.json'), '{"token":not-a-secret}', { mode: 0o600 })
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { report.mockRestore() })
    await new DesktopHostKeepers({ directory, leaseMs: 1_000 }).restoreAfterInstall()
    expect(report).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'KEEPER_RECORD_INVALID' }))
    expect(String(report.mock.calls[0])).not.toContain('not-a-secret')
  })
})
