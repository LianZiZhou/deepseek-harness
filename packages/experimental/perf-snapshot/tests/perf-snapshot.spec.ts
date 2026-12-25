/**
 * Process-table parsing, tree selection, the sustained-load trigger, snapshot files and retention, configuration
 * resolution, and the `/perf-snapshot` command.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import * as plugin from '@deepseek-ai/dsh-perf-snapshot'
import { captureSnapshot } from '../src/capture.ts'
import { TriggerState, UsageMonitor } from '../src/monitor.ts'
import { LinuxProcessTableReader, parseLinuxProcStat, parsePsOutput, selectTree, type ProcessRow } from '../src/process-table.ts'
import { resolve } from '../src/resolve.ts'
import { WindowsProcessTableReader, type WindowsProcessApi, type WindowsProcessUsage } from '../src/windows-process-table.ts'

const temporary: string[] = []
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'perf-snapshot-'))
  temporary.push(path)
  return path
}

/** V8's collector, obtained without starting the test process with `--expose-gc`. */
function garbageCollector(): () => void {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  setFlagsFromString('--no-expose-gc')
  return collect
}

function row(pid: number, ppid: number, cpuPercent = 0): ProcessRow {
  return { pid, ppid, cpuPercent, rssBytes: 1024, command: `p${String(pid)}` }
}

function statLine(pid: number, comm: string, ppid: number, utime: number, stime: number, start: number, rss: number): string {
  const fields = ['S', ppid, 0, 0, 0, 0, 0, 0, 0, 0, 0, utime, stime, 0, 0, 0, 0, 0, 0, start, 0, rss]
  return `${String(pid)} (${comm}) ${fields.join(' ')}\n`
}

describe('process table parsing', () => {
  it('reads Linux stat fields after a command name holding spaces and parentheses', () => {
    expect(parseLinuxProcStat(statLine(7, 'node (worker) 2', 3, 120, 30, 999, 50))).toEqual({
      ppid: 3, cpuTicks: 150, startTicks: 999, rssPages: 50, comm: 'node (worker) 2',
    })
    expect(parseLinuxProcStat('garbage')).toBeUndefined()
  })

  it('reads ps rows with arguments and converts KiB to bytes', () => {
    expect(parsePsOutput('  10     1  12.5  2048 /usr/bin/node --flag a b\nbad line\n')).toEqual([
      { pid: 10, ppid: 1, cpuPercent: 12.5, rssBytes: 2048 * 1024, command: '/usr/bin/node --flag a b' },
    ])
  })

  it('derives Linux CPU from tick deltas, reads command lines, and ignores a reused PID', async () => {
    const proc = await tempDir()
    const write = async (pid: number, line: string) => {
      await mkdir(join(proc, String(pid)), { recursive: true })
      await writeFile(join(proc, String(pid), 'stat'), line)
    }
    await write(1, statLine(1, 'init', 0, 0, 0, 1, 10))
    await write(2, statLine(2, 'busy', 1, 0, 0, 5, 10))
    await write(3, statLine(3, 'reused', 1, 0, 0, 5, 10))
    await writeFile(join(proc, '2', 'cmdline'), 'node\u0000server.js\u0000--port\u00008080\u0000')
    const reader = new LinuxProcessTableReader(proc, { clockTicksPerSecond: 100, pageSize: 4096 })
    const first = await reader.read()
    expect(first.every(entry => entry.cpuPercent === 0)).toBe(true)
    expect(first.find(entry => entry.pid === 2)?.command).toBe('node server.js --port 8080')
    expect(first.find(entry => entry.pid === 1)?.command).toBe('init')
    await write(2, statLine(2, 'busy', 1, 1_000, 0, 5, 20))
    await write(3, statLine(3, 'reused', 1, 1_000, 0, 6, 10))
    const rows = await reader.read()
    const busy = rows.find(entry => entry.pid === 2)!
    expect(busy.cpuPercent).toBeGreaterThan(0)
    expect(busy.rssBytes).toBe(20 * 4096)
    expect(rows.find(entry => entry.pid === 3)!.cpuPercent).toBe(0)
  })
})

describe('WindowsProcessTableReader', () => {
  interface Fake { ppid: number; createdAt: bigint; cpuTime: bigint; command?: string; denied?: boolean }

  function api(processes: Map<number, Fake>, commandReads: number[] = []): WindowsProcessApi {
    return {
      list: () => [...processes].map(([pid, entry]) => ({ pid, ppid: entry.ppid, executable: `p${String(pid)}.exe` })),
      usage(pid, withCommand): WindowsProcessUsage | undefined {
        const entry = processes.get(pid)!
        if (entry.denied === true) return undefined
        const wanted = withCommand(entry.createdAt)
        if (wanted) commandReads.push(pid)
        const command = wanted ? entry.command : undefined
        return { createdAt: entry.createdAt, cpuTime: entry.cpuTime, workingSetBytes: pid * 1024, command }
      },
    }
  }

  it('reports the parent of the Host with its children and derives CPU from process-time deltas', async () => {
    const processes = new Map<number, Fake>([
      [10, { ppid: 1, createdAt: 1n, cpuTime: 0n, command: 'app.exe' }],
      [11, { ppid: 10, createdAt: 2n, cpuTime: 0n, command: 'app.exe --type=renderer' }],
      [12, { ppid: 10, createdAt: 3n, cpuTime: 0n }],
    ])
    const commandReads: number[] = []
    let now = 0n
    const reader = new WindowsProcessTableReader(api(processes, commandReads), () => now)
    expect((await reader.read()).every(entry => entry.cpuPercent === 0)).toBe(true)
    now = 1_000_000_000n
    processes.set(11, { ...processes.get(11)!, cpuTime: 15_000_000n })
    expect(selectTree(await reader.read(), 10)).toEqual([
      { pid: 10, ppid: 1, cpuPercent: 0, rssBytes: 10 * 1024, command: 'app.exe' },
      { pid: 11, ppid: 10, cpuPercent: 150, rssBytes: 11 * 1024, command: 'app.exe --type=renderer' },
      { pid: 12, ppid: 10, cpuPercent: 0, rssBytes: 12 * 1024, command: 'p12.exe' },
    ])
    expect(commandReads).toEqual([10, 11, 12])
  })

  it('separates reused PIDs and keeps processes that deny the query', async () => {
    const processes = new Map<number, Fake>([
      [10, { ppid: 1, createdAt: 50n, cpuTime: 0n, command: 'new app' }],
      [11, { ppid: 10, createdAt: 5n, cpuTime: 0n, command: 'child of an exited process' }],
      [12, { ppid: 10, createdAt: 60n, cpuTime: 0n, denied: true }],
    ])
    let now = 0n
    const reader = new WindowsProcessTableReader(api(processes), () => now)
    const first = await reader.read()
    expect(selectTree(first, 10).map(entry => entry.pid)).toEqual([10, 12])
    expect(first.find(entry => entry.pid === 12)).toMatchObject({ cpuPercent: 0, rssBytes: 0, command: 'p12.exe' })
    now = 1_000_000_000n
    processes.set(10, { ppid: 1, createdAt: 70n, cpuTime: 90_000_000n, command: 'reused' })
    expect((await reader.read())[0]).toMatchObject({ cpuPercent: 0, command: 'reused' })
  })

  it.runIf(process.platform === 'win32')('reads this process from Windows', async () => {
    const own = (await new WindowsProcessTableReader().read()).find(entry => entry.pid === process.pid)
    expect(own).toMatchObject({ ppid: process.ppid })
    expect(own!.rssBytes).toBeGreaterThan(0)
  })
})

describe('UsageMonitor', () => {
  it('rejects a sample whose process table lacks the root', async () => {
    const monitor = new UsageMonitor({ read: () => Promise.resolve([row(2, 1)]) }, 1, 10)
    try { await expect(monitor.sample()).rejects.toThrow('process 1 is missing from the process table') }
    finally { monitor.dispose() }
  })

  it('keeps the command lines of its samples without the process tables they came from', async () => {
    const collect = garbageCollector()
    const tables = 40
    let reads = 0
    // Each table is a new string of 0.4 MB, as `ps` prints it; a kept substring would hold all of it.
    const read = (): Promise<ProcessRow[]> => {
      reads += 1
      const other = `${String(1_000 + reads)} 1 0.0 1024 /usr/bin/other ${'x'.repeat(1_000)}`
      return Promise.resolve(parsePsOutput(Buffer.from(`1 0 ${String(reads)}.0 1024 /usr/bin/app --profile default\n${`${other}\n`.repeat(400)}`).toString()))
    }
    const monitor = new UsageMonitor({ read: async () => (await read()).filter(({ pid }) => pid === 1) }, 1, tables)
    try {
      await monitor.sample()
      collect()
      const before = process.memoryUsage().heapUsed
      for (let sample = 0; sample < tables; sample++) await monitor.sample()
      collect()
      expect(monitor.history()).toHaveLength(tables)
      expect(monitor.history().at(-1)?.top[0]?.command).toBe('/usr/bin/app --profile default')
      expect((process.memoryUsage().heapUsed - before) / 1e6).toBeLessThan(tables * 0.1)
    }
    finally { monitor.dispose() }
  })
})

describe('selectTree', () => {
  it('keeps the root and every descendant, root first', () => {
    const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 11), row(20, 1)]
    expect(selectTree(rows, 10).map(entry => entry.pid)).toEqual([10, 11, 12])
    expect(selectTree(rows, 99)).toEqual([])
  })
})

describe('TriggerState', () => {
  const policy = { cpuThresholdPercent: 200, memoryThresholdBytes: 1_000, busyThresholdPercent: 70, sustainedSamples: 2, cooldownMs: 1_000 }

  it('fires after consecutive high samples, preferring CPU, then waits out the cooldown', () => {
    const state = new TriggerState(policy)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 2_000, busyPercent: 0 }, 0)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 2_000, busyPercent: 0 }, 10)).toBe('cpu')
    state.markCaptured(10)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0, busyPercent: 0 }, 20)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0, busyPercent: 0 }, 500)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 0, treeRssBytes: 2_000, busyPercent: 0 }, 1_100)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 0, treeRssBytes: 2_000, busyPercent: 0 }, 1_200)).toBe('memory')
  })

  it('restarts the streak after a low sample', () => {
    const state = new TriggerState(policy)
    state.observe({ treeCpuPercent: 250, treeRssBytes: 0, busyPercent: 0 }, 0)
    state.observe({ treeCpuPercent: 10, treeRssBytes: 0, busyPercent: 0 }, 1)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0, busyPercent: 0 }, 2)).toBeUndefined()
  })

  it('triggers on a busy main thread although the CPU stays below its threshold', () => {
    const state = new TriggerState(policy)
    expect(state.observe({ treeCpuPercent: 100, treeRssBytes: 0, busyPercent: 90 }, 0)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 100, treeRssBytes: 0, busyPercent: 90 }, 1)).toBe('busy')
  })
})

describe('captureSnapshot', () => {
  it('writes the profile, history, tree, and Host state, and keeps only the newest directories', async () => {
    const root = await tempDir()
    await mkdir(join(root, 'unrelated'))
    const spec = {
      reason: 'manual' as const, root, cpuProfileMs: 50, heapSnapshot: false, maxSnapshots: 2, rootPid: process.pid,
      history: [], processes: [row(process.pid, process.ppid)],
    }
    const first = await captureSnapshot(spec, new Date('2026-01-01T00:00:00Z'))
    expect(first.errors).toEqual([])
    expect([...first.files].sort()).toEqual(['history.json', 'host.cpuprofile', 'host.json', 'processes.json', 'summary.json'])
    const profile = JSON.parse(await readFile(join(first.directory, 'host.cpuprofile'), 'utf8')) as { nodes: unknown[] }
    expect(profile.nodes.length).toBeGreaterThan(0)
    const host = JSON.parse(await readFile(join(first.directory, 'host.json'), 'utf8')) as { pid: number }
    expect(host.pid).toBe(process.pid)

    await captureSnapshot({ ...spec, cpuProfileMs: 0 }, new Date('2026-01-01T00:00:01Z'))
    const third = await captureSnapshot({ ...spec, cpuProfileMs: 0, reason: 'cpu' }, new Date('2026-01-01T00:00:02Z'))
    expect(third.files).not.toContain('host.cpuprofile')
    expect((await readdir(root)).sort()).toEqual([
      'snapshot-2026-01-01T00-00-01-000Z-manual',
      'snapshot-2026-01-01T00-00-02-000Z-cpu',
      'unrelated',
    ])
  })

  it('records the Desktop renderer for the same length and reports a failed recording without losing other files', async () => {
    const root = await tempDir()
    const spec = { reason: 'cpu' as const, root, cpuProfileMs: 20, heapSnapshot: false, maxSnapshots: 5, rootPid: process.pid, history: [], processes: [] }
    const recorded = await captureSnapshot({ ...spec, profileRenderer: durationMs => Promise.resolve({ nodes: [], durationMs }) },
      new Date('2026-01-01T00:00:00Z'))
    expect(JSON.parse(await readFile(join(recorded.directory, 'renderer.cpuprofile'), 'utf8'))).toEqual({ nodes: [], durationMs: 20 })
    const failed = await captureSnapshot({ ...spec, errors: ['process table: denied'], profileRenderer: () => Promise.reject(new Error('window closed')) },
      new Date('2026-01-01T00:00:01Z'))
    expect(failed.errors).toEqual(['process table: denied', 'renderer.cpuprofile: window closed'])
    expect(failed.files).toContain('host.cpuprofile')
    expect(failed.files).not.toContain('renderer.cpuprofile')
  })

  it('reads the heap after a full collection only for a manual snapshot', async () => {
    const root = await tempDir()
    const spec = { root, cpuProfileMs: 0, heapSnapshot: false, maxSnapshots: 5, rootPid: process.pid, history: [], processes: [] }
    const read = async (directory: string) => JSON.parse(await readFile(join(directory, 'host.json'), 'utf8')) as { heapUsedAfterGcBytes?: number }
    const manual = await captureSnapshot({ ...spec, reason: 'manual' }, new Date('2026-01-01T00:00:00Z'))
    expect((await read(manual.directory)).heapUsedAfterGcBytes).toBeGreaterThan(0)
    const automatic = await captureSnapshot({ ...spec, reason: 'cpu' }, new Date('2026-01-01T00:00:01Z'))
    expect(await read(automatic.directory)).not.toHaveProperty('heapUsedAfterGcBytes')
  })

  it('writes a heap snapshot on request', async () => {
    const root = await tempDir()
    const result = await captureSnapshot({
      reason: 'manual', root, cpuProfileMs: 0, heapSnapshot: true, maxSnapshots: 1, rootPid: process.pid, history: [], processes: [],
    })
    expect(result.files).toContain('host.heapsnapshot')
    expect((await readFile(join(result.directory, 'host.heapsnapshot'), 'utf8')).startsWith('{"snapshot"')).toBe(true)
  }, 30_000)
})

describe('resolve', () => {
  const config = plugin.Config({})

  it('roots the tree at the parent unless the parent is the system', () => {
    expect(resolve(config, { pid: 50, ppid: 40 }).rootPid).toBe(40)
    expect(resolve(config, { pid: 50, ppid: 1 }).rootPid).toBe(50)
    expect(resolve(plugin.Config({ processTree: 'host' }), { pid: 50, ppid: 40 }).rootPid).toBe(50)
  })

  it('turns off the trigger with autoCapture and honors an explicit directory', () => {
    expect(resolve(plugin.Config({ autoCapture: false, directory: '/tmp/x' }))).toMatchObject({ trigger: undefined, root: '/tmp/x' })
    expect(resolve(config).trigger).toEqual({
      cpuThresholdPercent: 200, memoryThresholdBytes: 4_096 * 1024 * 1024,
      busyThresholdPercent: 70, sustainedSamples: 3, cooldownMs: 600_000,
    })
  })
})

describe('/perf-snapshot', () => {
  const mounted: Context[] = []
  afterEach(async () => { await Promise.all(mounted.splice(0).map(ctx => ctx.fiber.dispose())) })

  async function mount(directory: string): Promise<CommandDefinition> {
    const ctx = new Context()
    mounted.push(ctx)
    const definitions: CommandDefinition[] = []
    ctx.provide('commands', { register: (definition: CommandDefinition) => { definitions.push(definition); return () => {} } })
    await ctx.plugin(plugin, plugin.Config({ directory, cpuProfileMs: 0, autoCapture: false }))
    expect(definitions.map(definition => definition.name)).toEqual(['perf-snapshot'])
    return definitions[0]!
  }

  function invoke(definition: CommandDefinition, rawInput: string) {
    return definition.handler({ rawInput, signal: new AbortController().signal } as CommandInvocation)
  }

  it('writes a snapshot and reports where', async () => {
    const directory = await tempDir()
    const result = await invoke(await mount(directory), '')
    expect(result.kind).toBe('success')
    expect(result.kind === 'success' && result.text).toMatch(/^Wrote .*snapshot-.*-manual\n/u)
    expect((await readdir(directory)).filter(name => name.startsWith('snapshot-'))).toHaveLength(1)
  })

  it('rejects unknown arguments', async () => {
    const result = await invoke(await mount(await tempDir()), 'everything')
    expect(result).toEqual({ kind: 'error', text: 'Usage: /perf-snapshot [heap]' })
  })
})
