/** Process-table sampling with per-process CPU and resident memory for one process tree. */

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** One process of the sampled tree. */
export interface ProcessUsage {
  readonly pid: number
  readonly ppid: number
  /** CPU use since the previous sample, in percent of one core; 100 means one core fully busy. */
  readonly cpuPercent: number
  /** Resident set size in bytes. */
  readonly rssBytes: number
  /** Command line, or the executable name where the platform does not expose arguments. */
  readonly command: string
}

/** One raw process-table row before tree selection. */
export interface ProcessRow extends ProcessUsage {}

/** Reads the whole platform process table once per call. */
export interface ProcessTableReader {
  /**
   * Read every visible process.
   * @returns The rows observed now; CPU of a process first seen in this call is 0 on platforms that compute deltas.
   */
  read(): Promise<ProcessRow[]>
}

/** Linux `/proc/<pid>/stat` fields this sampler uses. */
export interface LinuxProcStat {
  readonly ppid: number
  /** utime + stime in clock ticks. */
  readonly cpuTicks: number
  /** Start time in clock ticks after boot; distinguishes a reused PID. */
  readonly startTicks: number
  /** Resident pages. */
  readonly rssPages: number
  /** Executable name from the parenthesized `comm` field. */
  readonly comm: string
}

/**
 * Parse one `/proc/<pid>/stat` line.
 * @param text - File content.
 * @returns The parsed fields, or `undefined` when the line is malformed.
 */
export function parseLinuxProcStat(text: string): LinuxProcStat | undefined {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return undefined
  // Fields after `comm` start at field 3 (state); index 0 here is field 3.
  const fields = text.slice(close + 2).trim().split(/\s+/u)
  const at = (field: number): number => Number(fields[field - 3])
  const parsed = {
    ppid: at(4),
    cpuTicks: at(14) + at(15),
    startTicks: at(22),
    rssPages: at(24),
    comm: text.slice(open + 1, close),
  }
  if (![parsed.ppid, parsed.cpuTicks, parsed.startTicks, parsed.rssPages].every(Number.isFinite)) return undefined
  return parsed
}

/**
 * Parse `ps -A -o pid=,ppid=,pcpu=,rss=,args=` output.
 * @param text - Command output.
 * @returns One row per well-formed line; `rss` is converted from KiB to bytes.
 */
export function parsePsOutput(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/u.exec(line)
    if (match === null) continue
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpuPercent: Number(match[3]),
      rssBytes: Number(match[4]) * 1024,
      command: (match[5] ?? '').trim(),
    })
  }
  return rows
}

/** Linux `sysconf` values needed to convert `/proc` counters. */
export interface LinuxUnits {
  /** `CLK_TCK`: units of the utime and stime counters per second. */
  readonly clockTicksPerSecond: number
  /** Bytes per resident page. */
  readonly pageSize: number
}

/**
 * Read `CLK_TCK` and `PAGESIZE` with `getconf`.
 * @returns The two values.
 * @throws when `getconf` is missing or prints a non-positive number.
 */
async function readLinuxUnits(): Promise<LinuxUnits> {
  const read = async (name: string): Promise<number> => {
    const value = Number((await execFileAsync('getconf', [name])).stdout.trim())
    if (!Number.isInteger(value) || value <= 0) throw new Error(`perf-snapshot: getconf ${name} printed no positive integer`)
    return value
  }
  return { clockTicksPerSecond: await read('CLK_TCK'), pageSize: await read('PAGESIZE') }
}

/** Per-PID state a Linux reader keeps between two reads. */
interface LinuxProcessState {
  readonly startTicks: number
  readonly cpuTicks: number
  readonly command: string
}

/** Linux reader: walks `/proc` and derives CPU from tick deltas between calls. */
export class LinuxProcessTableReader implements ProcessTableReader {
  #previous = new Map<number, LinuxProcessState>()
  #previousAt: bigint | undefined

  #units: Promise<LinuxUnits> | undefined

  /**
   * @param procRoot - Directory to read instead of `/proc`, for fixtures.
   * @param units - Clock tick rate and page size; omission reads them once with `getconf`.
   */
  constructor(
    private readonly procRoot = '/proc',
    units?: LinuxUnits,
  ) {
    if (units !== undefined) this.#units = Promise.resolve(units)
  }

  async read(): Promise<ProcessRow[]> {
    this.#units ??= readLinuxUnits()
    const { clockTicksPerSecond, pageSize } = await this.#units
    const now = process.hrtime.bigint()
    const elapsedSeconds = this.#previousAt === undefined ? 0 : Number(now - this.#previousAt) / 1e9
    const next = new Map<number, LinuxProcessState>()
    const rows: ProcessRow[] = []
    for (const entry of await readdir(this.procRoot)) {
      if (!/^\d+$/u.test(entry)) continue
      const pid = Number(entry)
      let text: string
      try { text = await readFile(`${this.procRoot}/${entry}/stat`, 'utf8') }
      catch (_exited) {
        // The process exited between readdir and read; it is simply absent from this sample.
        continue
      }
      const stat = parseLinuxProcStat(text)
      if (stat === undefined) continue
      const before = this.#previous.get(pid)
      const known = before !== undefined && before.startTicks === stat.startTicks ? before.command : undefined
      const command = known ?? await this.#readCommand(entry, stat.comm)
      next.set(pid, { startTicks: stat.startTicks, cpuTicks: stat.cpuTicks, command })
      const deltaTicks = before !== undefined && before.startTicks === stat.startTicks ? stat.cpuTicks - before.cpuTicks : 0
      rows.push({
        pid,
        ppid: stat.ppid,
        cpuPercent: elapsedSeconds > 0 ? (deltaTicks / clockTicksPerSecond / elapsedSeconds) * 100 : 0,
        rssBytes: stat.rssPages * pageSize,
        command,
      })
    }
    this.#previous = next
    this.#previousAt = now
    return rows
  }

  /**
   * Read a process's command line once per process lifetime.
   * @param pid - Directory name under the proc root.
   * @param comm - Executable name, used when the command line is empty (kernel threads) or unreadable.
   * @returns The space-joined command line.
   */
  async #readCommand(pid: string, comm: string): Promise<string> {
    let raw: string
    try { raw = await readFile(`${this.procRoot}/${pid}/cmdline`, 'utf8') }
    catch (_unreadable) {
      // The process exited or hides its command line; its executable name still identifies it.
      return comm
    }
    const command = raw.split('\0').filter(part => part !== '').join(' ')
    return command === '' ? comm : command
  }
}

/** macOS and other POSIX reader: one `ps` call; `%cpu` is the kernel's decayed recent average. */
export class PsProcessTableReader implements ProcessTableReader {
  async read(): Promise<ProcessRow[]> {
    const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,rss=,args='], { maxBuffer: 32 * 1024 * 1024 })
    return parsePsOutput(stdout)
  }
}

/** Windows reader: the Host process only, from `process.cpuUsage()` deltas. */
export class HostOnlyProcessTableReader implements ProcessTableReader {
  #previous: { usage: NodeJS.CpuUsage; at: bigint } | undefined

  read(): Promise<ProcessRow[]> {
    const usage = process.cpuUsage()
    const at = process.hrtime.bigint()
    const before = this.#previous
    this.#previous = { usage, at }
    const elapsedMicros = before === undefined ? 0 : Number(at - before.at) / 1000
    const usedMicros = before === undefined ? 0 : usage.user + usage.system - before.usage.user - before.usage.system
    return Promise.resolve([{
      pid: process.pid,
      ppid: process.ppid,
      cpuPercent: elapsedMicros > 0 ? (usedMicros / elapsedMicros) * 100 : 0,
      rssBytes: process.memoryUsage.rss(),
      command: process.argv.join(' '),
    }])
  }
}

/**
 * Select the reader for one platform.
 * @param platform - `process.platform` value.
 * @returns The reader that platform supports.
 */
export function createProcessTableReader(platform: NodeJS.Platform): ProcessTableReader {
  if (platform === 'linux') return new LinuxProcessTableReader()
  if (platform === 'win32') return new HostOnlyProcessTableReader()
  return new PsProcessTableReader()
}

/**
 * Keep the root and its transitive descendants.
 * @param rows - Whole process table.
 * @param rootPid - Tree root.
 * @returns The tree members, root first, then breadth-first descendants.
 */
export function selectTree(rows: readonly ProcessRow[], rootPid: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>()
  let root: ProcessRow | undefined
  for (const row of rows) {
    if (row.pid === rootPid) root = row
    else {
      const list = children.get(row.ppid)
      if (list === undefined) children.set(row.ppid, [row])
      else list.push(row)
    }
  }
  if (root === undefined) return []
  const tree = [root]
  for (const member of tree) tree.push(...children.get(member.pid) ?? [])
  return tree
}
