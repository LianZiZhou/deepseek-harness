/** 只读核对独立分区中的上游索引；不从旧版共用库推断项目归属。 */
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { projectRoot } from './protocol.ts'

const BLOCKED = 'CONTEXT_MODE_UNVERIFIED_STORE'
const countsSchema = z.object({ sources: z.number(), chunks: z.number(), foreignRows: z.number() })

function blocked(): never {
  throw new HarnessError('Cannot verify the working directory and its private context-mode index. Check the directory and storage location.', BLOCKED)
}

function fileId(path: string): string {
  const stat = statSync(path, { bigint: true })
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

function existingDirectory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) blocked()
  return true
}

/** 经核实的目录和索引文件身份。项目首次使用前还没有数据库。 */
export interface ProjectStore {
  readonly identity: string
  readonly root: string
  readonly worktree: string
  readonly database?: string | undefined
  readonly databaseId?: string | undefined
}

/**
 * 绑定真实目录和工作树身份。目录消失时禁止向上寻找替代目录。
 * @param storageDir - 插件存储目录。
 * @param directory - 工作目录。
 * @returns 当前工作树、文件系统身份和独立索引目录。
 */
export function projectStore(storageDir: string, directory: string): ProjectStore {
  if (!isAbsolute(directory) || !statSync(directory).isDirectory()) blocked()
  const real = realpathSync.native(directory)
  let worktree = real
  let marker = ''
  for (let path = real; ; path = dirname(path)) {
    const git = join(path, '.git')
    const stat = lstatSync(git, { throwIfNoEntry: false })
    if (stat) {
      worktree = path
      marker = stat.isFile() ? `${fileId(git)}:${stat.mtimeMs}` : fileId(git)
      break
    }
    if (dirname(path) === path) break
  }
  const root = projectRoot(storageDir, directory)
  existingDirectory(dirname(root))
  existingDirectory(root)
  const projects = join(root, 'projects')
  const entries = existingDirectory(projects) ? readdirSync(projects) : []
  if (entries.length > 1) blocked()
  const key = entries[0]
  const identity = JSON.stringify([real, fileId(real), worktree, marker])
  if (!key) return { identity, root, worktree }
  if (!/^[0-9a-f]{16}$/u.test(key) || !existingDirectory(join(projects, key))) blocked()
  const database = join(projects, key, 'context.db')
  const file = lstatSync(database, { throwIfNoEntry: false })
  if (file && (!file.isFile() || file.nlink !== 1)) blocked()
  return { identity, root, worktree, database: file ? database : undefined, databaseId: file ? fileId(database) : undefined }
}

const identitySchema = z.tuple([z.string(), z.string(), z.string(), z.string()])

/**
 * macOS 重新挂载后设备号可能改变；目录、Git 标记和已绑定数据库必须保持一一对应的设备映射。
 * @param store - 当前文件系统快照。
 * @param identity - 统计库中登记的目录身份。
 * @param databaseId - 已登记的数据库文件身份。
 * @returns 是否只有设备号变化且所有文件都有有效的 inode 和纳秒出生时间。
 */
export function deviceRenumbered(store: ProjectStore, identity: string, databaseId: string): boolean {
  if (process.platform !== 'darwin' || !store.databaseId) return false
  let previous: unknown
  try {
    previous = JSON.parse(identity)
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
  const parsed = identitySchema.safeParse(previous)
  if (!parsed.success || JSON.stringify(parsed.data) !== identity) return false
  const [real, directory, worktree, marker] = parsed.data
  const [currentReal, currentDirectory, currentWorktree, currentMarker] = identitySchema.parse(JSON.parse(store.identity))
  if (real !== currentReal || worktree !== currentWorktree) return false
  const devices = new Map<string, string>()
  function matches(before: string, after: string): boolean {
    const oldDevice = /^([1-9]\d*):[1-9]\d*:[1-9]\d*(?::.+)?$/u.exec(before)?.[1]
    const newDevice = after.split(':')[0]
    if (!oldDevice || !newDevice || before.slice(oldDevice.length) !== after.slice(newDevice.length)) return false
    if (devices.has(oldDevice)) return devices.get(oldDevice) === newDevice
    devices.set(oldDevice, newDevice)
    return true
  }
  return matches(directory, currentDirectory)
    && (marker === '' && currentMarker === '' || matches(marker, currentMarker))
    && matches(databaseId, store.databaseId)
    && new Set(devices.values()).size === devices.size
}

/**
 * 以只读方式统计当前索引；任一其他工作树的来源或日志都会使清理失效。
 * @param project - 已与持久化绑定匹配的目录。
 * @returns 上游来源和分块数。
 */
export function indexCounts(project: ProjectStore): { sources: number; chunks: number } {
  if (!project.database) blocked()
  const db = new DatabaseSync(project.database, { readOnly: true })
  try {
    const row = db.prepare(`SELECT count(*) AS sources, coalesce(sum(chunk_count), 0) AS chunks,
      EXISTS (SELECT 1 FROM events WHERE worktree IS NOT ?) OR EXISTS (SELECT 1 FROM sources WHERE worktree IS NOT ?) AS foreignRows
      FROM sources`).get(project.worktree, project.worktree)
    const { sources, chunks, foreignRows } = countsSchema.parse(row)
    if (foreignRows) blocked()
    return { sources, chunks }
  } finally {
    db.close()
  }
}

/**
 * 上游允许用标签或句柄指向来源，两者可以重名。只按实际消失的句柄清除辅助检索行。
 * @param project - 已核对归属的独立项目。
 * @returns 当前索引中的来源句柄集合。
 */
export function sourceHandles(project: ProjectStore): Set<string> {
  if (!project.database) blocked()
  const db = new DatabaseSync(project.database, { readOnly: true })
  try {
    const handles = new Set<string>()
    for (const row of db.prepare('SELECT id FROM sources').iterate()) {
      handles.add(`s${z.number().int().positive().parse(row.id).toString(36)}`)
    }
    return handles
  } finally {
    db.close()
  }
}
