/**
 * Durable filesystem store for background session metadata and output logs
 * under `$DSH_HOME/bg-sessions/`.
 *
 * @module @deepseek-ai/dsh-bg-supervisor/store
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { BgSessionState } from './types.ts'

/** Maximum safe Unix domain socket path length across macOS (104) and Linux (108). */
const MAX_UNIX_SOCKET_PATH_BYTES = 96

/**
 * 定位后台会话目录，不创建目录。
 * @param dshHome - 覆盖默认的 `$DSH_HOME` 目录。
 * @returns 指定主目录下的 `bg-sessions` 路径。
 */
export function bgSessionsRoot(dshHome?: string): string {
  return join(dshHome ?? resolveDshHome(), 'bg-sessions')
}

/**
 * 按会话根目录确定守护进程的 IPC 地址。Unix 套接字路径过长时改用临时目录下的固定短路径。
 * @param dshHome - 覆盖默认的 `$DSH_HOME` 目录。
 * @returns Windows 命名管道名或 Unix 套接字路径。
 */
export function supervisorSocketPath(dshHome?: string): string {
  const root = bgSessionsRoot(dshHome)
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 12)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\dsh-bg-supervisor-${hash}`
  }
  const preferred = join(root, 'supervisor.sock')
  if (Buffer.byteLength(preferred, 'utf8') <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return preferred
  }
  return join(tmpdir(), `dsh-bg-${hash}.sock`)
}

/**
 * 检查进程是否存在，不向进程发送实际信号。
 * @param pid - 要探测的操作系统进程 ID。
 * @returns 探测成功或权限不足时为真；ID 无效或发生其他错误时为假。
 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    // EPERM means the process exists even though we cannot signal it.
    return code === 'EPERM'
  }
}

/** Filesystem-backed store for `$DSH_HOME/bg-sessions/<id>/`. */
export class BgSessionStore {
  /** 存放所有后台会话子目录的根路径。 */
  readonly root: string
  /** 与此根目录对应的守护进程 IPC 地址。 */
  readonly socketPath: string

  constructor(dshHome?: string) {
    this.root = bgSessionsRoot(dshHome)
    this.socketPath = supervisorSocketPath(dshHome)
  }

  /** 递归创建缺失的会话根目录，已有目录保持不变。 */
  ensureRoot(): void {
    mkdirSync(this.root, { recursive: true })
  }

  /**
   * 定位单个会话的存储目录，不创建目录。
   * @param id - 完整的后台会话 ID。
   * @returns 该会话的目录路径。
   */
  sessionDir(id: string): string {
    return join(this.root, id)
  }

  /**
   * 定位会话元数据文件，不读取内容。
   * @param id - 完整的后台会话 ID。
   * @returns 会话目录下的 `state.json` 路径。
   */
  statePath(id: string): string {
    return join(this.sessionDir(id), 'state.json')
  }

  /**
   * 定位会话的输出日志，不读取内容。
   * @param id - 完整的后台会话 ID。
   * @returns 会话目录下的 `output.log` 路径。
   */
  logPath(id: string): string {
    return join(this.sessionDir(id), 'output.log')
  }

  /**
   * 生成候选会话 ID，不预留对应目录。
   * @returns 通常为 8 位小写十六进制字符；连续冲突 32 次后返回未经查重的 12 位随机值。
   */
  generateShortId(): string {
    this.ensureRoot()
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = randomBytes(4).toString('hex')
      if (!existsSync(this.sessionDir(candidate))) return candidate
    }
    return randomBytes(6).toString('hex')
  }

  /**
   * 创建缺失的会话目录，通过重命名临时文件原子替换状态。
   * @param state - 要持久化的完整状态，按其 ID 确定目标路径。
   */
  writeState(state: BgSessionState): void {
    const dir = this.sessionDir(state.id)
    mkdirSync(dir, { recursive: true })
    const target = this.statePath(state.id)
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
  }

  /**
   * 按完整 ID 读取状态，不核对进程是否存活。
   * @param id - 完整的后台会话 ID。
   * @returns 解析出的记录；文件不可读、JSON 无效或缺少字符串 ID 时返回 `undefined`。
   */
  readState(id: string): BgSessionState | undefined {
    const file = this.statePath(id)
    if (!existsSync(file)) return undefined
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || typeof (parsed as { id?: unknown }).id !== 'string') {
        return undefined
      }
      return parsed as BgSessionState
    } catch {
      return undefined
    }
  }

  /**
   * 核对已保存的进程 ID。启动中或运行中的会话若没有存活进程，则写回已退出状态。
   * @param state - 已保存的会话状态。
   * @returns 核对后的记录；无需修正时返回原对象。
   */
  reconcileState(state: BgSessionState): BgSessionState {
    if (state.status !== 'running' && state.status !== 'starting') return state
    if (state.pid !== undefined && isPidAlive(state.pid)) return state
    const updated: BgSessionState = {
      ...state,
      status: 'exited',
      updatedAt: Date.now(),
      exitedAt: state.exitedAt ?? Date.now(),
    }
    this.writeState(updated)
    return updated
  }

  /**
   * 读取所有可解析的会话记录，跳过无法读取的条目。
   * @param reconcile - 是否核对进程并写回已退出状态，默认开启。
   * @returns 按创建时间从新到旧排列的状态列表，根目录不存在时为空。
   */
  listStates(reconcile = true): BgSessionState[] {
    if (!existsSync(this.root)) return []
    const entries = readdirSync(this.root, { withFileTypes: true })
    const states: BgSessionState[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const state = this.readState(entry.name)
      if (state === undefined) continue
      states.push(reconcile ? this.reconcileState(state) : state)
    }
    states.sort((a, b) => b.createdAt - a.createdAt)
    return states
  }

  /**
   * 优先按完整 ID 查找会话，找不到时再匹配唯一前缀。
   * @param idOrPrefix - 完整的后台会话 ID 或能唯一确定会话的前缀。
   * @returns 匹配的磁盘记录，不检查进程是否存活。
   * @throws 输入为空、无匹配或前缀有歧义时抛出。
   */
  resolveId(idOrPrefix: string): BgSessionState {
    const trimmed = idOrPrefix.trim()
    if (trimmed.length === 0) {
      throw new Error('session id is required')
    }
    const exact = this.readState(trimmed)
    if (exact !== undefined) return exact
    const matches = this.listStates(false).filter(state => state.id.startsWith(trimmed))
    if (matches.length === 0) {
      throw new Error(`background session "${trimmed}" not found`)
    }
    if (matches.length > 1) {
      const ids = matches.map(m => m.id).join(', ')
      throw new Error(`ambiguous session id prefix "${trimmed}" matches: ${ids}`)
    }
    const [only] = matches
    if (only === undefined) {
      throw new Error(`background session "${trimmed}" not found`)
    }
    return only
  }

  /**
   * 读取会话日志末尾，保留原文件末尾的换行符。
   * @param id - 完整的后台会话 ID。
   * @param maxLines - 末尾行数上限，非正数表示读取全部。
   * @returns 日志文本；文件不存在时返回空字符串。
   */
  readLogTail(id: string, maxLines = 200): string {
    const file = this.logPath(id)
    if (!existsSync(file)) return ''
    const raw = readFileSync(file, 'utf8')
    if (maxLines <= 0) return raw
    const hasTrailingNewline = raw.endsWith('\n')
    const body = hasTrailingNewline ? raw.slice(0, -1) : raw
    if (body.length === 0) return raw
    const lines = body.split('\n')
    if (lines.length <= maxLines) return raw
    const sliced = lines.slice(-maxLines).join('\n')
    return hasTrailingNewline ? `${sliced}\n` : sliced
  }

  /**
   * 递归删除会话目录及日志，不检查进程或工作树状态。
   * @param id - 调用方已确认可删除的完整会话 ID。
   */
  deleteSessionDir(id: string): void {
    rmSync(this.sessionDir(id), { recursive: true, force: true })
  }
}
