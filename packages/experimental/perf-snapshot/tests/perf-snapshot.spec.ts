/**
 * Process-table parsing, tree selection, the sustained-load trigger, snapshot files and retention, configuration
 * resolution, and the `/perf-snapshot` command.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import * as plugin from '@deepseek-ai/dsh-perf-snapshot'
import {
  captureSnapshot,
  LinuxProcessTableReader,
  parseLinuxProcStat,
  parsePsOutput,
  resolve,
  selectTree,
  TriggerState,
  type ProcessRow,
} from '@deepseek-ai/dsh-perf-snapshot'

const temporary: string[] = []
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'perf-snapshot-'))
  temporary.push(path)
  return path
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

describe('selectTree', () => {
  it('keeps the root and every descendant, root first', () => {
    const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 11), row(20, 1)]
    expect(selectTree(rows, 10).map(entry => entry.pid)).toEqual([10, 11, 12])
    expect(selectTree(rows, 99)).toEqual([])
  })
})

describe('TriggerState', () => {
  const policy = { cpuThresholdPercent: 200, memoryThresholdBytes: 1_000, sustainedSamples: 2, cooldownMs: 1_000 }

  it('fires after consecutive high samples, preferring CPU, then waits out the cooldown', () => {
    const state = new TriggerState(policy)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 2_000 }, 0)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 2_000 }, 10)).toBe('cpu')
    state.markCaptured(10)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0 }, 20)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0 }, 500)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 0, treeRssBytes: 2_000 }, 1_100)).toBeUndefined()
    expect(state.observe({ treeCpuPercent: 0, treeRssBytes: 2_000 }, 1_200)).toBe('memory')
  })

  it('restarts the streak after a low sample', () => {
    const state = new TriggerState(policy)
    state.observe({ treeCpuPercent: 250, treeRssBytes: 0 }, 0)
    state.observe({ treeCpuPercent: 10, treeRssBytes: 0 }, 1)
    expect(state.observe({ treeCpuPercent: 250, treeRssBytes: 0 }, 2)).toBeUndefined()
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
      cpuThresholdPercent: 200, memoryThresholdBytes: 4_096 * 1024 * 1024, sustainedSamples: 3, cooldownMs: 600_000,
    })
  })
})

describe('/perf-snapshot', () => {
  async function mount(directory: string): Promise<CommandDefinition> {
    const ctx = new Context()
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
    expect(await readdir(directory)).toHaveLength(1)
  })

  it('rejects unknown arguments', async () => {
    const result = await invoke(await mount(await tempDir()), 'everything')
    expect(result).toEqual({ kind: 'error', text: 'Usage: /perf-snapshot [heap]' })
  })
})
