/** 在获准的本地项目内收集索引文本，不把原始路径交给索引引擎。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import ignore from 'ignore'
import { isUtf8 } from 'node:buffer'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { ProjectAccess } from './project-access.ts'

// Darwin 的 O_NOFOLLOW_ANY 拒绝路径任一分量上的软链，Node 未导出此标志。
const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW
const flags = constants.O_RDONLY | constants.O_NONBLOCK | noFollow
type Rules = readonly { base: string; matcher: ignore.Ignore }[]

function unsafe(): never {
  throw new HarnessError('Choose a stable, regular file or folder inside the approved project.', 'CONTEXT_MODE_INDEX_PATH')
}

function overflow(): never {
  throw new HarnessError('Index a smaller file or folder, or increase executionMaxBytes.', 'CONTEXT_MODE_INDEX_LIMIT')
}

function unchanged(before: BigIntStats, after: BigIntStats): void {
  if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs) unsafe()
}

function inside(root: string, path: string): boolean {
  const part = relative(root, path)
  return part !== '..' && !part.startsWith('../') && !isAbsolute(part)
}

function ignored(rules: Rules, path: string, directory: boolean): boolean {
  for (const { base, matcher } of rules) {
    const result = matcher.test(relative(base, path) + (directory ? '/' : ''))
    if (result.ignored || result.unignored) return result.ignored
  }
  return false
}

// Linux 的 O_NOFOLLOW 只检查末段；通过已打开的父目录逐段进入项目。
async function openRoot(path: string): Promise<FileHandle> {
  if (process.platform === 'darwin' || path === '/') return open(path, flags | constants.O_DIRECTORY)
  await using parent = await openRoot(dirname(path))
  return await open(`/proc/self/fd/${parent.fd}/${basename(path)}`, flags | constants.O_DIRECTORY)
}

/**
 * 显式文件保留原文；目录只收集未忽略的 UTF-8 文本，跳过链接、子项目及非普通文件。
 * @param access 本次授权的真实文件或目录、项目根身份和排除目录。
 * @param maxBytes 读取的文件内容（含忽略规则和二进制数据）及索引标题、分隔符的总字节上限。
 * @param signal 调用取消时丢弃整次结果。
 * @returns 可作为单个来源索引的文本。路径变化、超限或无法确认访问范围时拒绝。
 */
export async function indexInput(access: ProjectAccess, maxBytes: number, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new HarnessError('Secure path indexing requires macOS or Linux. Provide text instead.', 'CONTEXT_MODE_INDEX_UNAVAILABLE')
  }
  const { root, excludedRoots } = access
  const file = access.file ?? unsafe()
  if (root === '/' || root !== resolve(root) || file !== resolve(file) || !inside(root, file)) unsafe()
  const parts: string[] = []
  let remaining = maxBytes

  async function text(location: string, expected: BigIntStats): Promise<string | undefined> {
    signal.throwIfAborted()
    if (!expected.isFile() || expected.nlink !== 1n) unsafe()
    await using handle = await open(location, flags)
    const info = await handle.stat({ bigint: true })
    unchanged(expected, info)
    if (!info.isFile() || info.nlink !== 1n) unsafe()
    if (info.size > remaining) overflow()
    remaining -= Number(info.size)
    signal.throwIfAborted()
    const data = Buffer.alloc(Number(info.size))
    for (let offset = 0; offset < data.length;) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(data, offset, data.length - offset)
      if (!bytesRead) unsafe()
      offset += bytesRead
    }
    unchanged(info, await handle.stat({ bigint: true }))
    unchanged(info, await lstat(location, { bigint: true }))
    signal.throwIfAborted()
    return isUtf8(data) && !data.includes(0) ? data.toString('utf8') : undefined
  }

  // 显式文件不读取忽略规则；目录目标确认后再从仍打开的父目录逐层读取。
  const ancestors: { path: string; pinned: string }[] = []
  async function withIgnore(path: string, pinned: string, rules: Rules): Promise<Rules> {
    signal.throwIfAborted()
    const config = join(pinned, '.gitignore')
    let info: BigIntStats
    try {
      info = await lstat(config, { bigint: true })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return rules
      throw error
    }
    if (!info.isFile()) return rules
    if (excludedRoots.some(base => inside(base, join(path, '.gitignore')))) unsafe()
    const body = await text(config, info)
    if (body === undefined) unsafe()
    return [{ base: path, matcher: ignore({ ignorecase: false }).add(body) }, ...rules]
  }

  async function visit(path: string, location: string, rules: Rules): Promise<void> {
    signal.throwIfAborted()
    const explicit = inside(path, file)
    if (excludedRoots.some(base => inside(base, path)) || ['.git', 'node_modules'].includes(basename(path).toLowerCase())) {
      if (explicit) unsafe()
      return
    }
    const info = await lstat(location, { bigint: true })
    if (path === root && (!info.isDirectory() || Number(info.dev) !== access.dev || Number(info.ino) !== access.ino)) unsafe()
    if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1n)) {
      if (explicit) unsafe()
      return
    }
    if (ignored(rules, path, info.isDirectory())) return
    if (info.isFile()) {
      if (explicit && path !== file) unsafe()
      const content = await text(location, info)
      if (content === undefined) {
        if (explicit) unsafe()
        return
      }
      const separator = parts.length ? '\n\n' : ''
      const heading = explicit ? '' : `${separator}## ${relative(file, path)}\n`
      remaining -= Buffer.byteLength(heading)
      if (remaining < 0) overflow()
      parts.push(heading, content)
      return
    }

    await using handle = path === root ? await openRoot(path) : await open(location, flags | constants.O_DIRECTORY)
    unchanged(info, await handle.stat({ bigint: true }))
    if (await realpath(path) !== path) unsafe()
    signal.throwIfAborted()
    const pinned = process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : path
    if (explicit && path !== file) {
      const [next] = relative(path, file).split('/', 1)
      if (!next) unsafe()
      ancestors.push({ path, pinned })
      await visit(join(path, next), join(pinned, next), rules)
    } else {
      if (path === file) {
        for (const parent of ancestors) {
          if (ignored(rules, parent.path, true)) return
          rules = await withIgnore(parent.path, parent.pinned, rules)
        }
        if (ignored(rules, path, true)) return
      }
      const entries = await readdir(pinned, { withFileTypes: true })
      unchanged(info, await lstat(location, { bigint: true }))
      signal.throwIfAborted()
      if (entries.some(entry => entry.name === '.gitignore' && entry.isFile())) rules = await withIgnore(path, pinned, rules)
      for (const entry of entries) {
        if (entry.name === '.gitignore' || !(entry.isDirectory() || entry.isFile())) continue
        await visit(join(path, entry.name), join(pinned, entry.name), rules)
      }
    }
    unchanged(info, await lstat(location, { bigint: true }))
  }

  try {
    await visit(root, root, [])
    signal.throwIfAborted()
    if (!parts.length) throw new HarnessError('Choose a folder containing UTF-8 text.', 'CONTEXT_MODE_INDEX_EMPTY')
    return parts.join('')
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof HarnessError) throw cause
    throw new HarnessError('Check read access and retry with a stable local path.', 'CONTEXT_MODE_INDEX_PATH', { cause })
  }
}
