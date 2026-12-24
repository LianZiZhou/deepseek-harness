/** The long recording: disk store and retention, CPU profile segments, hot functions, timeline reduction, and the live recorder. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostProfiler } from '../src/host-profiler.ts'
import { HotspotAccumulator, type CpuProfile } from '../src/hotspots.ts'
import type { ProcessRow } from '../src/process-table.ts'
import { PerfSnapshotRecorder, type PerfSnapshotSpec } from '../src/recorder.ts'
import { RecordingStore } from '../src/recording.ts'
import { reduce, Timeline } from '../src/timeline.ts'
import type { PerfFrame, Stall, TimelinePoint, WindowReport } from '../src/types.ts'

const HOUR = 3_600_000
const temporary: string[] = []
const recorders: PerfSnapshotRecorder[] = []
afterEach(async () => {
  await Promise.all(recorders.splice(0).map(recorder => recorder.stop()))
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'perf-recording-'))
  temporary.push(path)
  return path
}

function point(at: number, more: Partial<TimelinePoint> = {}): TimelinePoint {
  return { at, spanMs: 1_000, cpuPercent: 1, rssBytes: 100, heapBytes: 10, hostBusyPercent: 2, hostDelayMs: 20, ...more }
}

function stall(at: number, durationMs = 300): Stall {
  return { id: `s-${String(at)}`, source: 'window', at, durationMs, scripts: [] }
}

function frame(functionName: string, url = '', lineNumber = -1): CpuProfile['nodes'][number]['callFrame'] {
  return { functionName, url, lineNumber }
}

/** root → outer → inner → outer (recursion), plus idle; one sample per millisecond. */
const profile: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(root)'), children: [2, 5] },
    { id: 2, callFrame: frame('outer', 'file:///a.js', 9), children: [3] },
    { id: 3, callFrame: frame('inner', 'file:///a.js', 19), children: [4] },
    { id: 4, callFrame: frame('outer', 'file:///a.js', 9) },
    { id: 5, callFrame: frame('(idle)') },
  ],
  startTime: 5_000, endTime: 11_000,
  samples: [2, 3, 3, 4, 5, 5], timeDeltas: [0, 1_000, 1_000, 1_000, 1_000, 1_000],
}

describe('hot functions', () => {
  it('sums self time, counts a recursive function once in its total, and leaves idle time out', () => {
    const merged = new HotspotAccumulator(0, 1_000)
    merged.add({ from: 100, profile })
    expect(merged.result(10)).toEqual({
      busyMs: 4, coveredMs: 6,
      functions: [
        { name: 'outer', url: 'file:///a.js', line: 10, selfMs: 2, totalMs: 4 },
        { name: 'inner', url: 'file:///a.js', line: 20, selfMs: 2, totalMs: 3 },
      ],
    })
  })

  it('counts only the samples inside the period', () => {
    const merged = new HotspotAccumulator(101, 102)
    merged.add({ from: 100, profile })
    expect(merged.result(10)).toMatchObject({ busyMs: 2, functions: [{ name: 'inner', selfMs: 2 }, { name: 'outer', selfMs: 0, totalMs: 2 }] })
  })
})

describe('timeline', () => {
  it('keeps every peak when it merges observations', () => {
    const points = Array.from({ length: 10 }, (_, index) => (
      point(index * 1_000, index === 3 ? { cpuPercent: 250, windowBusyPercent: 80 } : {})))
    const reduced = reduce(points, 5)
    expect(reduced).toHaveLength(5)
    expect(reduced[1]).toMatchObject({ at: 3_000, spanMs: 2_000, cpuPercent: 250, windowBusyPercent: 80 })
    expect(reduced[0]?.windowBusyPercent).toBeUndefined()
    expect(reduce(points, 10)).toBe(points)
  })

  it('drops entries past the retention time and returns the longest stalls in time order', () => {
    const timeline = new Timeline(10_000)
    timeline.addStall(stall(1_000))
    for (let at = 1_000; at <= 20_000; at += 1_000) timeline.add(point(at))
    expect(timeline.since()).toBeGreaterThanOrEqual(8_000)
    for (const [at, duration] of [[15_000, 900], [16_000, 100], [17_000, 500]] as const) timeline.addStall(stall(at, duration))
    expect(timeline.view({ from: 0, to: 20_000 }, 2).stalls.map(entry => entry.at)).toEqual([15_000, 17_000])
  })
})

describe('Host profiler', () => {
  it('cuts consecutive segments that contain the running code', () => {
    const profiler = new HostProfiler(1_000)
    const burn = (ms: number): void => { const end = performance.now() + ms; while (performance.now() < end) Math.sqrt(end) }
    burn(60)
    const first = profiler.rotate()
    burn(60)
    const last = profiler.stop()
    for (const segment of [first, last]) {
      expect(segment?.profile.nodes.map(node => node.callFrame.functionName)).toContain('burn')
    }
    expect(last?.from).toBeGreaterThanOrEqual(first?.to ?? Number.POSITIVE_INFINITY)
  })
})

describe('recording store', () => {
  const limits = (root: string, more = {}) => ({ root, retentionMs: 24 * HOUR, maxBytes: 1e9, ...more })
  const processes: ProcessRow[] = [{ pid: 7, ppid: 1, cpuPercent: 5, rssBytes: 10, command: 'x'.repeat(5_000) }]

  it('returns what an earlier run recorded and skips a damaged last line', async () => {
    const root = await tempDir()
    const now = Date.now()
    const before = new RecordingStore(limits(root), now - 60_000, 1)
    before.appendSample(point(now - 50_000), processes)
    before.appendStall(stall(now - 49_000), now - 49_000)
    before.appendSample(point(now - 48_000), processes)
    await before.flush()
    const [run = ''] = await readdir(root)
    const [file = ''] = await readdir(join(root, run))
    await writeFile(join(root, run, file), `${await readFile(join(root, run, file), 'utf8')}{"point":{"at"`)
    const store = new RecordingStore(limits(root), now, 2)
    expect(await store.earlier()).toEqual({ points: [point(now - 50_000), point(now - 48_000)], stalls: [stall(now - 49_000)] })
    expect(await store.processesAt(now - 49_900)).toEqual([{ ...processes[0], command: 'x'.repeat(200) }])
    expect(await store.processesAt(now - 5 * HOUR)).toEqual([])
  })

  it('leaves out a run that another live Host is still writing', async () => {
    const root = await tempDir()
    const now = Date.now()
    const other = new RecordingStore(limits(root), now - 60_000, 1)
    other.appendSample(point(now - 50_000), [])
    other.appendSample(point(now + 1_000), [])
    await other.flush()
    expect(await new RecordingStore(limits(root), now, 2).earlier()).toEqual({ points: [], stalls: [] })
  })

  it('stores CPU profiles, finds them by period, and reads a damaged one as missing', async () => {
    const root = await tempDir()
    const store = new RecordingStore(limits(root), 1_000, 1)
    store.writeProfile({ from: 2_000, to: 3_000, profile: { ...profile, nodes: profile.nodes.map(node => ({ ...node, callFrame: { ...node.callFrame, scriptId: '0', columnNumber: 0 }, children: [...node.children ?? []] })), samples: [...profile.samples ?? []], timeDeltas: [...profile.timeDeltas ?? []] } })
    expect(await store.profiles({ from: 0, to: 1_999 })).toEqual([])
    const [found] = await store.profiles({ from: 2_500, to: 9_000 })
    expect(found).toMatchObject({ from: 2_000, to: 3_000, busyMs: 4 })
    if (found === undefined) return
    expect((await store.readProfile(found))?.samples).toEqual(profile.samples)
    await writeFile(found.path, 'damaged')
    expect(await store.readProfile(found)).toBeUndefined()
  })

  it('deletes data past the age limit, then the oldest beyond the size limit', async () => {
    const root = await tempDir()
    const now = Date.now()
    const old = join(root, `run-${String(now - 40 * HOUR)}-1`)
    const recent = join(root, `run-${String(now - 5 * HOUR)}-1`)
    await Promise.all([mkdir(old, { recursive: true }), mkdir(recent, { recursive: true })])
    await writeFile(join(old, `samples-${String(now - 40 * HOUR)}.jsonl`), 'x')
    const name = (hours: number): string => `host-${String(now - hours * HOUR)}-${String(now - hours * HOUR + 60_000)}-5.cpuprofile.gz`
    await writeFile(join(recent, name(5)), 'x'.repeat(600))
    await writeFile(join(recent, name(4)), 'x'.repeat(600))
    const store = new RecordingStore(limits(root, { maxBytes: 1_000 }), now, 2)
    store.appendSample(point(now), [])
    await store.flush()
    expect((await readdir(root)).sort()).toEqual([`run-${String(now - 5 * HOUR)}-1`, `run-${String(now)}-2`])
    expect(await readdir(recent)).toEqual([name(4)])
    expect(store.bytes()).toBeLessThan(1_000)
  })

  it('reports a failed write and clears the report after the next success', async () => {
    const root = join(await tempDir(), 'taken')
    await writeFile(root, '')
    const store = new RecordingStore(limits(root), 1_000, 1)
    store.appendSample(point(2_000), [])
    await store.flush()
    expect(store.error()).toMatch(/ENOTDIR|EEXIST/u)
    await rm(root)
    store.appendSample(point(3_000), [])
    await store.flush()
    expect(store.error()).toBeUndefined()
  })
})

describe('recorder', () => {
  async function recorder(more: Partial<PerfSnapshotSpec> = {}, load = { cpu: 5 }) {
    const root = await tempDir()
    const read = vi.fn(async (): Promise<ProcessRow[]> => [{ pid: process.pid, ppid: 1, cpuPercent: load.cpu, rssBytes: 2_048, command: 'node host' }])
    const log = { info: vi.fn(), warn: vi.fn() }
    const made = new PerfSnapshotRecorder({
      rootPid: process.pid, root, sampleIntervalMs: 60_000, liveIntervalMs: 20, historySamples: 10, trigger: undefined, cpuProfileMs: 0,
      autoHeapSnapshot: false, maxSnapshots: 5, stallThresholdMs: 200,
      recording: { enabled: true, retentionMs: HOUR, maxBytes: 1e9, profileMs: 60_000, profileIntervalUs: 1_000 },
      ...more,
    }, { read }, log)
    recorders.push(made)
    return { made, read, root, log }
  }
  const report = (more: Partial<WindowReport> = {}): WindowReport => ({ spanMs: 1_000, blockedMs: 0, inputDelayMs: 0, stalls: [], ...more })
  const script = { invoker: 'BUTTON.onclick', url: 'http://h/client.js', functionName: 'f', durationMs: 400 }

  async function collect(
    made: PerfSnapshotRecorder, until: (frames: readonly PerfFrame[]) => boolean, onOpen = (): void => {},
  ): Promise<PerfFrame[]> {
    const abort = new AbortController()
    const frames: PerfFrame[] = []
    for await (const frame of made.watch(abort.signal)) {
      if (frames.push(frame) === 1) onOpen()
      if (until(frames)) abort.abort()
    }
    return frames
  }

  it('samples at the live interval only while a page watches', async () => {
    const { made, read } = await recorder()
    made.start()
    await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
    const frames = await collect(made, seen => seen.filter(frame => frame.type === 'sample').length >= 3)
    expect(frames[0]).toMatchObject({ type: 'opening', hostPid: process.pid, status: { recording: true } })
    const calls = read.mock.calls.length
    await new Promise(resolve => setTimeout(resolve, 100))
    // One sample can already be scheduled when the watch ends; the next waits for the long interval.
    expect(read.mock.calls.length).toBeLessThanOrEqual(calls + 1)
  })

  it('shows an idle Host as idle while its CPU profile runs', async () => {
    const { made } = await recorder({ liveIntervalMs: 300 })
    made.start()
    const points = (await collect(made, seen => seen.filter(frame => frame.type === 'sample').length >= 3))
      .flatMap(frame => frame.type === 'sample' ? [frame.point.hostBusyPercent] : [])
    expect(Math.min(...points)).toBeLessThan(25)
  })

  it('puts window reports into the timeline and lists their scripts for the period', async () => {
    const { made } = await recorder()
    made.start()
    const frames = await collect(made, seen => seen.some(frame => frame.type === 'sample' && frame.point.windowBusyPercent !== undefined), () => {
      expect(made.report(report({
        blockedMs: 450, inputDelayMs: 90,
        stalls: [{ agoMs: 500, durationMs: 420, scripts: [script] }, { agoMs: 900, durationMs: 60, scripts: [] }],
      }))).toEqual({ intervalMs: 20, stallThresholdMs: 200 })
    })
    expect(frames.findLast(frame => frame.type === 'sample')).toMatchObject({ point: { windowBusyPercent: 45, inputDelayMs: 90 } })
    expect(frames.filter(frame => frame.type === 'stall')).toMatchObject([{ stall: { source: 'window', durationMs: 420 } }])
    const now = Date.now()
    const view = await made.hotspots({ from: now - 5_000, to: now }, new AbortController().signal)
    expect(view.window).toEqual([script])
    expect(view.profiledMs).toBeGreaterThan(0)
  })

  it('records a blocked Host as a stall that an exported period explains', async () => {
    const { made } = await recorder()
    made.start()
    const from = Date.now()
    const blockHost = (): void => { const end = performance.now() + 400; while (performance.now() < end) Math.sqrt(end) }
    const frames = await collect(made, seen => seen.some(frame => frame.type === 'stall'), () => { setTimeout(blockHost, 60) })
    const found = frames.find(frame => frame.type === 'stall')
    expect(found?.stall.source).toBe('host')
    expect(found?.stall.durationMs).toBeGreaterThanOrEqual(300)
    const range = { from, to: Date.now() }
    const { host } = await made.hotspots(range, new AbortController().signal)
    expect(host.find(entry => entry.name === 'blockHost')?.totalMs).toBeGreaterThan(200)
    const saved = await made.captureRange(range)
    expect(saved?.errors).toEqual([])
    expect(saved?.files).toEqual(expect.arrayContaining(['recording/timeline.json', expect.stringMatching(/^recording\/host-.*\.cpuprofile\.gz$/u)]))
    expect(await made.snapshots()).toMatchObject([{ directory: saved?.directory, reason: 'range' }])
  })

  it('stops writing while the recording is off and keeps the live timeline', async () => {
    const { made, root } = await recorder({
      recording: { enabled: false, retentionMs: HOUR, maxBytes: 1e9, profileMs: 60_000, profileIntervalUs: 1_000 },
    })
    made.start()
    const frames = await collect(made, seen => seen.length >= 3)
    expect(frames.at(-1)).toMatchObject({ type: 'sample', status: { recording: false } })
    await made.stop()
    expect(await readdir(root)).toEqual([])
  })

  it('writes an automatic snapshot when a window stays busy although the CPU is below its threshold', async () => {
    const { made, root } = await recorder({
      sampleIntervalMs: 20,
      trigger: { cpuThresholdPercent: 200, memoryThresholdBytes: 1e12, busyThresholdPercent: 70, sustainedSamples: 3, cooldownMs: 60_000 },
    })
    made.start()
    made.report(report({ blockedMs: 950 }))
    await vi.waitFor(async () => { expect((await readdir(root)).filter(name => name.endsWith('-busy'))).toHaveLength(1) }, { timeout: 5_000 })
    await vi.waitFor(async () => { expect(await made.snapshots()).toMatchObject([{ reason: 'busy' }]) })
  })
})
