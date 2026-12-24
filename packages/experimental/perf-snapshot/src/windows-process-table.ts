/** Windows process-table reader over the Tool Help, process-times, and process-memory system calls. */

import type koffiModule from 'koffi'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'
import type { ProcessRow, ProcessTableReader } from './process-table.ts'

/** One entry of the system process list. */
export interface WindowsProcessEntry {
  readonly pid: number
  /** Recorded parent PID; Windows keeps it after the parent exits, so it can name an unrelated later process. */
  readonly ppid: number
  /** Executable file name without its directory. */
  readonly executable: string
}

/** Counters of one process that the Host may query. */
export interface WindowsProcessUsage {
  /** Creation time in 100 ns units; distinguishes a reused PID. */
  readonly createdAt: bigint
  /** Kernel plus user time in 100 ns units. */
  readonly cpuTime: bigint
  readonly workingSetBytes: number
  /** Command line, or `undefined` when it was not requested or cannot be read. */
  readonly command: string | undefined
}

/** System calls the reader needs. */
export interface WindowsProcessApi {
  /**
   * List every process.
   * @returns The entries in system order.
   * @throws when the system refuses the process snapshot.
   */
  list(): WindowsProcessEntry[]
  /**
   * Read one process's counters.
   * @param pid - Process to query.
   * @param withCommand - Decides from the creation time whether to read the command line as well.
   * @returns The counters, or `undefined` when the process exited or denies the query.
   */
  usage(pid: number, withCommand: (createdAt: bigint) => boolean): WindowsProcessUsage | undefined
}

const requireKoffi = createLazyRequire<typeof koffiModule>('koffi', import.meta.url)

const TH32CS_SNAPPROCESS = 0x2
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
/** `NtQueryInformationProcess` class that returns a `UNICODE_STRING` followed by its characters. */
const PROCESS_COMMAND_LINE_INFORMATION = 60
/** `sizeof(PROCESSENTRY32W)` and field offsets on 64-bit Windows. */
const ENTRY = { size: 568, pid: 8, ppid: 32, executable: 44 } as const
/** `sizeof(PROCESS_MEMORY_COUNTERS)` and field offset on 64-bit Windows. */
const MEMORY = { size: 72, workingSet: 16 } as const
/** Offset of the characters after a 64-bit `UNICODE_STRING`. */
const UNICODE_STRING_SIZE = 16
/** A `UNICODE_STRING` length is an unsigned 16-bit byte count. */
const COMMAND_BUFFER_SIZE = UNICODE_STRING_SIZE + 0x1_0000

/**
 * Bind the system calls.
 * @returns The process API of this Windows system.
 * @throws when a library or function cannot be loaded.
 */
export function loadWindowsProcessApi(): WindowsProcessApi {
  const koffi = requireKoffi()
  const kernel = koffi.load('kernel32.dll')
  const ntdll = koffi.load('ntdll.dll')
  // Handles are declared as integers because the reader only passes them back to the system.
  const createSnapshot = kernel.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)')
  const first = kernel.func('int __stdcall Process32FirstW(intptr_t snapshot, void *entry)')
  const next = kernel.func('int __stdcall Process32NextW(intptr_t snapshot, void *entry)')
  const open = kernel.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)')
  const close = kernel.func('int __stdcall CloseHandle(intptr_t handle)')
  const times = kernel.func('int __stdcall GetProcessTimes(intptr_t process, void *creation, void *exit, void *kernel, void *user)')
  const memory = kernel.func('int __stdcall K32GetProcessMemoryInfo(intptr_t process, void *counters, uint32_t size)')
  const query = ntdll.func('int32_t __stdcall NtQueryInformationProcess(intptr_t process, int cls, void *info, uint32_t size, void *needed)')
  const entry = Buffer.alloc(ENTRY.size)
  const [creation, exit, kernelTime, userTime] = [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)]
  const counters = Buffer.alloc(MEMORY.size)
  const commandLine = Buffer.alloc(COMMAND_BUFFER_SIZE)
  const readCommand = (handle: number): string | undefined => {
    if ((query(handle, PROCESS_COMMAND_LINE_INFORMATION, commandLine, commandLine.length, null) as number) < 0) return undefined
    const text = commandLine.toString('utf16le', UNICODE_STRING_SIZE, UNICODE_STRING_SIZE + commandLine.readUInt16LE(0)).trim()
    return text === '' ? undefined : text
  }
  return {
    list() {
      const snapshot = createSnapshot(TH32CS_SNAPPROCESS, 0) as number
      if (snapshot === -1) throw new Error('perf-snapshot: Windows refused the process list')
      try {
        const entries: WindowsProcessEntry[] = []
        entry.writeUInt32LE(ENTRY.size, 0)
        for (let more = first(snapshot, entry) as number; more !== 0; more = next(snapshot, entry) as number) {
          const name = entry.toString('utf16le', ENTRY.executable)
          const end = name.indexOf('\0')
          entries.push({
            pid: entry.readUInt32LE(ENTRY.pid),
            ppid: entry.readUInt32LE(ENTRY.ppid),
            executable: end < 0 ? name : name.slice(0, end),
          })
        }
        return entries
      }
      finally { close(snapshot) }
    },
    usage(pid, withCommand) {
      const handle = open(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) as number
      if (handle === 0) return undefined
      try {
        if (times(handle, creation, exit, kernelTime, userTime) === 0) return undefined
        if (memory(handle, counters, MEMORY.size) === 0) return undefined
        const createdAt = creation.readBigUInt64LE(0)
        return {
          createdAt,
          cpuTime: kernelTime.readBigUInt64LE(0) + userTime.readBigUInt64LE(0),
          workingSetBytes: Number(counters.readBigUInt64LE(MEMORY.workingSet)),
          command: withCommand(createdAt) ? readCommand(handle) : undefined,
        }
      }
      finally { close(handle) }
    },
  }
}

/** Per-PID state kept between two reads. */
interface WindowsProcessState {
  readonly createdAt: bigint
  readonly cpuTime: bigint
  readonly command: string
}

/** Windows reader: lists every process and derives CPU from process-time deltas between calls. */
export class WindowsProcessTableReader implements ProcessTableReader {
  #previous = new Map<number, WindowsProcessState>()
  #previousAt: bigint | undefined
  #api: WindowsProcessApi | undefined

  /**
   * @param api - System calls; omission binds them on the first read.
   * @param now - Monotonic clock in nanoseconds.
   */
  constructor(api?: WindowsProcessApi, private readonly now: () => bigint = () => process.hrtime.bigint()) {
    this.#api = api
  }

  /**
   * Read every process. A process that denies the query keeps its row with zero CPU and memory, so its children stay
   * connected to the tree.
   * @returns The rows; `ppid` is 0 when the recorded parent started after the process, because that PID was reused.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- a failed system call rejects like the other readers
  async read(): Promise<ProcessRow[]> {
    const api = this.#api ??= loadWindowsProcessApi()
    const at = this.now()
    const elapsed = this.#previousAt === undefined ? 0 : Number(at - this.#previousAt) / 100
    const current = new Map<number, WindowsProcessState>()
    const rows: Array<ProcessRow> = []
    const entries = api.list()
    for (const { pid, ppid, executable } of entries) {
      const before = this.#previous.get(pid)
      const usage = api.usage(pid, createdAt => before?.createdAt !== createdAt)
      const same = usage !== undefined && before?.createdAt === usage.createdAt ? before : undefined
      const command = same?.command ?? usage?.command ?? executable
      if (usage !== undefined) current.set(pid, { createdAt: usage.createdAt, cpuTime: usage.cpuTime, command })
      rows.push({
        pid,
        ppid,
        cpuPercent: same !== undefined && usage !== undefined && elapsed > 0 ? Number(usage.cpuTime - same.cpuTime) / elapsed * 100 : 0,
        rssBytes: usage?.workingSetBytes ?? 0,
        command,
      })
    }
    this.#previous = current
    this.#previousAt = at
    return rows.map((row) => {
      const child = current.get(row.pid)
      const parent = current.get(row.ppid)
      return child !== undefined && parent !== undefined && parent.createdAt > child.createdAt ? { ...row, ppid: 0 } : row
    })
  }
}
