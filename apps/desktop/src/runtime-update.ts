/**
 * Runtime-only Desktop updates: replace the dsh runtime tree of a compatible installed shell without reinstalling.
 *
 * A feed release may carry a `runtime` offer listing the versions whose shell is byte-identical apart from the runtime.
 * Preparation downloads only file bodies the current runtime lacks from the release's runtime pack, stages a complete
 * tree under `userData/runtime-updates/<version>`, and verifies every file against the new runtime descriptor.
 * Activation records that tree in `active.json`; the next Host start uses it until a different shell is installed.
 */

import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { gt, valid } from 'semver'
import { DESKTOP_RUNTIME_FILE, readDesktopRuntime, runtimePath, verifyDesktopRuntime, type DesktopRuntimeFile } from './runtime-tree.ts'

/** Runtime update advertised by a feed release for the installed version. */
export interface DesktopRuntimeOffer {
  readonly version: string
  /** Absolute URL, byte length, and base64 SHA-512 of the runtime pack index. */
  readonly index: { readonly url: string; readonly bytes: number; readonly sha512: string }
}

/** Runtime tree selected for the Host. */
export interface DesktopActiveRuntime {
  readonly version: string
  readonly root: string
}

/** Minimal Fetch API used for runtime downloads; Electron's `net.fetch` in the application. */
export type DesktopRuntimeFetch = (url: string, init: { headers?: Record<string, string>; signal: AbortSignal }) => Promise<Response>

interface RuntimeIndex {
  readonly version: string
  readonly descriptor: string
  readonly pack: { readonly name: string; readonly bytes: number; readonly sha512: string }
  readonly blobs: ReadonlyMap<string, readonly [number, number]>
}

interface ActiveRecord {
  readonly schemaVersion: 1
  readonly version: string
  readonly directory: string
  /** Installed shell version that staged the tree; another shell discards it. */
  readonly shellVersion: string
  /** 授予新 Host 写权限之前必须提交，避免写入后重启降级。 */
  readonly confirmed: boolean
}

const ACTIVE_FILE = 'active.json'
const SHA256 = /^[0-9a-f]{64}$/u
const SHA512 = /^[A-Za-z0-9+/]{86}==$/u
const DIRECTORY = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/u
// Coalesce member ranges separated by at most this many unneeded bytes.
const RANGE_GAP = 256 * 1024
const RANGE_LIMIT = 32 * 1024 * 1024
const COPY_CONCURRENCY = 16

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

/**
 * 优先选择独立补丁。安装包版本不随补丁变化，连续更新仍按同一个壳判断兼容性。
 * @param info - 已解析的更新源，补丁字段仍需校验。
 * @param shellVersion - 已安装的 Electron 应用版本。
 * @param feedUrl - Feed file URL that relative index URLs resolve against.
 * @returns The offer when the release lists the installed version as runtime-compatible, otherwise undefined.
 */
export function parseDesktopRuntimeOffer(info: unknown, shellVersion: string, feedUrl?: string): DesktopRuntimeOffer | undefined {
  if (!record(info) || typeof info.version !== 'string' || valid(info.version) === null) return undefined
  const patch = info.runtimePatch
  if (record(patch) && typeof patch.version === 'string' && valid(patch.version) !== null && gt(patch.version, info.version)) {
    const offer = readOffer(patch, patch.version, shellVersion, feedUrl)
    if (offer !== undefined) return offer
  }
  return record(info.runtime) ? readOffer(info.runtime, info.version, shellVersion, feedUrl) : undefined
}

/**
 * 判断完整版本本身能否只替换运行时；独立补丁不影响结果。
 * @param info - 已解析的更新源。
 * @param shellVersion - 已安装的 Electron 应用版本。
 * @returns 更新源是否把已安装的应用列为该版本的兼容壳，此时该版本不需要安装包。
 */
export function deliversDesktopRuntime(info: unknown, shellVersion: string): boolean {
  if (!record(info) || !record(info.runtime)) return false
  const { compatibleFrom } = info.runtime
  return Array.isArray(compatibleFrom) && compatibleFrom.includes(shellVersion)
}

function readOffer(
  entry: Record<string, unknown>, version: string, shellVersion: string, feedUrl?: string,
): DesktopRuntimeOffer | undefined {
  const { url, size, sha512, compatibleFrom } = entry
  if (typeof url !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0
    || typeof sha512 !== 'string' || !SHA512.test(sha512)
    || !Array.isArray(compatibleFrom) || !compatibleFrom.every(entry => typeof entry === 'string')) {
    throw new Error('desktop runtime update: invalid runtime offer in the update feed')
  }
  if (!compatibleFrom.includes(shellVersion)) return undefined
  const resolved = new URL(url, feedUrl)
  if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') throw new Error('desktop runtime update: unsupported index URL')
  return { version, index: { url: resolved.href, bytes: size, sha512 } }
}

function parseIndex(body: Uint8Array, offer: DesktopRuntimeOffer, target: { platform: string; arch: string }): RuntimeIndex {
  const value: unknown = JSON.parse(Buffer.from(body).toString('utf8'))
  if (!record(value) || value.schemaVersion !== 1 || value.version !== offer.version || !record(value.target)
    || value.target.platform !== target.platform || value.target.arch !== target.arch
    || typeof value.descriptor !== 'string' || !SHA256.test(value.descriptor)
    || !record(value.pack) || typeof value.pack.name !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/u.test(value.pack.name)
    || typeof value.pack.bytes !== 'number' || !Number.isSafeInteger(value.pack.bytes)
    || typeof value.pack.sha512 !== 'string' || !record(value.blobs)) {
    throw new Error('desktop runtime update: invalid runtime index')
  }
  const packBytes = value.pack.bytes
  const blobs = new Map<string, readonly [number, number]>()
  for (const [digest, range] of Object.entries(value.blobs)) {
    if (!SHA256.test(digest) || !Array.isArray(range) || range.length !== 2
      || !range.every(item => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0)
      || (range[1] as number) === 0 || (range[0] as number) + (range[1] as number) > packBytes) {
      throw new Error('desktop runtime update: invalid runtime index blob')
    }
    blobs.set(digest, [range[0] as number, range[1] as number])
  }
  return {
    version: value.version,
    descriptor: value.descriptor,
    pack: { name: value.pack.name, bytes: packBytes, sha512: value.pack.sha512 },
    blobs,
  }
}

function parseFiles(descriptor: Uint8Array): DesktopRuntimeFile[] {
  const value: unknown = JSON.parse(Buffer.from(descriptor).toString('utf8'))
  if (!record(value) || !Array.isArray(value.files)) throw new Error('desktop runtime update: invalid runtime descriptor')
  return value.files.map((entry: unknown) => {
    if (!record(entry) || typeof entry.path !== 'string' || typeof entry.bytes !== 'number'
      || typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256) || typeof entry.executable !== 'boolean') {
      throw new Error('desktop runtime update: invalid runtime descriptor file')
    }
    runtimePath('/', entry.path)
    return { path: entry.path, bytes: entry.bytes, sha256: entry.sha256, executable: entry.executable }
  })
}

/** One pack member: body SHA-256, byte offset, and byte length. */
type PackMember = readonly [string, number, number]

/** Group sorted member ranges into bounded single-range requests. */
function planRanges(members: readonly PackMember[]): { start: number; end: number; members: PackMember[] }[] {
  const sorted = [...members].sort((a, b) => a[1] - b[1])
  const ranges: { start: number; end: number; members: PackMember[] }[] = []
  for (const member of sorted) {
    const [, offset, length] = member
    const last = ranges.at(-1)
    if (last !== undefined && offset - last.end <= RANGE_GAP && offset + length - last.start <= RANGE_LIMIT) {
      last.end = offset + length
      last.members.push(member)
    } else {
      ranges.push({ start: offset, end: offset + length, members: [member] })
    }
  }
  return ranges
}

/** Downloads, stages, activates, and selects runtime trees under one state directory. */
export class DesktopRuntimeUpdates {
  /**
   * @param directory - Owned state directory, normally `userData/runtime-updates`.
   * @param shellVersion - Installed shell version (`app.getVersion()`).
   * @param fetch - Network transport for the index and pack ranges.
   * @param target - Platform and architecture that runtime indexes must name.
   */
  constructor(
    private readonly directory: string,
    private readonly shellVersion: string,
    private readonly fetch: DesktopRuntimeFetch,
    private readonly target: { readonly platform: string; readonly arch: string } = process,
  ) {}

  /**
   * Select the active runtime tree for startup and remove every other entry of the state directory.
   * 仅保留当前应用版本已提交的运行时。
   * @returns The active tree, or undefined to use the packaged runtime.
   */
  async resolveActive(): Promise<DesktopActiveRuntime | undefined> {
    const active = await this.readActive()
    const keep = active !== undefined && active.shellVersion === this.shellVersion && active.confirmed ? active : undefined
    let entries: string[]
    try { entries = await readdir(this.directory) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    await Promise.all(entries.filter(name => keep === undefined || (name !== ACTIVE_FILE && name !== keep.directory))
      .map(name => rm(join(this.directory, name), { recursive: true, force: true })))
    if (keep === undefined) return undefined
    const root = join(this.directory, keep.directory)
    try {
      readDesktopRuntime(root)
    } catch (error) {
      console.error('desktop runtime update: discarding unreadable active runtime', error)
      await rm(this.directory, { recursive: true, force: true })
      return undefined
    }
    return { version: keep.version, root }
  }

  /**
   * Stage a complete runtime tree for an offer, reusing bodies present in the current runtime.
   * @param offer - Offer read from the checked feed release.
   * @param currentRoot - Runtime tree the Host currently uses; packaged trees are read through ASAR.
   * @param onProgress - Receives the downloaded fraction of needed pack bytes, from 0 to 100.
   * @param signal - Aborts downloads and staging; the partial tree is removed.
   * @returns The verified staged tree, not yet active.
   */
  async prepare(
    offer: DesktopRuntimeOffer, currentRoot: string, onProgress: (percent: number) => void, signal: AbortSignal,
  ): Promise<DesktopActiveRuntime> {
    if (!DIRECTORY.test(offer.version)) throw new Error('desktop runtime update: invalid version')
    const indexBody = await this.download(offer.index.url, undefined, signal)
    if (indexBody.byteLength !== offer.index.bytes || createHash('sha512').update(indexBody).digest('base64') !== offer.index.sha512) {
      throw new Error('desktop runtime update: runtime index does not match the update feed')
    }
    const index = parseIndex(indexBody, offer, this.target)
    let packUrl = new URL(index.pack.name, offer.index.url).href
    const fetchRange = async (start: number, end: number): Promise<Uint8Array> => {
      const response = await this.request(packUrl, { range: `bytes=${start}-${end - 1}` }, signal)
      // Release storage redirects to a signed URL; later ranges reuse it instead of repeating the redirect.
      if (response.redirected && response.url !== '') packUrl = response.url
      const body = new Uint8Array(await response.arrayBuffer())
      if (response.status !== 206 || body.byteLength !== end - start) {
        throw new Error(`desktop runtime update: pack range request returned HTTP ${response.status}`)
      }
      return body
    }
    const member = (digest: string): PackMember => {
      const range = index.blobs.get(digest)
      if (range === undefined) throw new Error(`desktop runtime update: runtime pack lacks ${digest}`)
      return [digest, range[0], range[1]]
    }
    const inflate = (digest: string, body: Uint8Array): Buffer => {
      const content = gunzipSync(body)
      if (sha256(content) !== digest) throw new Error(`desktop runtime update: pack member ${digest} is corrupt`)
      return content
    }

    const [, descriptorOffset, descriptorLength] = member(index.descriptor)
    const descriptorBody = inflate(index.descriptor, await fetchRange(descriptorOffset, descriptorOffset + descriptorLength))
    const files = parseFiles(descriptorBody)
    const local = new Map(readDesktopRuntime(currentRoot).files.map(file => [file.sha256, file.path]))
    const targets = new Map<string, DesktopRuntimeFile[]>()
    for (const file of files) targets.set(file.sha256, [...targets.get(file.sha256) ?? [], file])
    const needed = [...targets.keys()].filter(digest => !local.has(digest)).map(member)

    const staging = join(this.directory, `${offer.version}.partial`)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    try {
      const place = async (file: DesktopRuntimeFile, content: Uint8Array): Promise<void> => {
        const path = runtimePath(staging, file.path)
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, content)
        if (file.executable && process.platform !== 'win32') await chmod(path, 0o755)
      }
      const total = needed.reduce((sum, [, , length]) => sum + length, 0)
      let received = 0
      onProgress(0)
      for (const range of planRanges(needed)) {
        signal.throwIfAborted()
        const body = await fetchRange(range.start, range.end)
        for (const [digest, offset, length] of range.members) {
          const content = inflate(digest, body.subarray(offset - range.start, offset - range.start + length))
          for (const file of targets.get(digest) ?? []) await place(file, content)
          received += length
        }
        onProgress(total === 0 ? 100 : Math.floor(received * 100 / total))
      }
      const copies = files.filter(file => local.has(file.sha256))
      const workers = Array.from({ length: Math.min(COPY_CONCURRENCY, copies.length) }, async () => {
        for (let file = copies.pop(); file !== undefined; file = copies.pop()) {
          signal.throwIfAborted()
          // Reads go through Electron's ASAR support, which also resolves unpacked files.
          await place(file, await readFile(runtimePath(currentRoot, local.get(file.sha256) as string)))
        }
      })
      await Promise.all(workers)
      await writeFile(join(staging, DESKTOP_RUNTIME_FILE), descriptorBody)
      const descriptor = readDesktopRuntime(staging)
      await verifyDesktopRuntime(staging, descriptor.release.version, this.target as { platform: NodeJS.Platform; arch: string })
      const final = join(this.directory, offer.version)
      await rm(final, { recursive: true, force: true })
      await rename(staging, final)
      return { version: offer.version, root: final }
    } catch (error) {
      await rm(staging, { recursive: true, force: true })
      throw error
    }
  }

  /**
   * Record a prepared tree as active but unconfirmed, returning a callback that restores the previous record.
   * @param runtime - Tree returned by {@link prepare}.
   * @returns Restores the prior active record (or none) when the new tree cannot start.
   */
  async activate(runtime: DesktopActiveRuntime): Promise<() => Promise<void>> {
    const previous = await this.readActive()
    await this.writeActive({
      schemaVersion: 1, version: runtime.version, directory: runtime.version, shellVersion: this.shellVersion, confirmed: false,
    })
    return async () => {
      if (previous === undefined) await rm(join(this.directory, ACTIVE_FILE), { force: true })
      else await this.writeActive(previous)
    }
  }

  /**
   * 在交付启动密钥前提交同一候选，后续启动不得退回可能与存储不兼容的旧版本。
   * @param version - 预检通过的补丁版本。
   */
  async confirm(version: string): Promise<void> {
    const active = await this.readActive()
    if (active === undefined || active.shellVersion !== this.shellVersion || active.version !== version || active.directory !== version) {
      throw new HarnessError('desktop runtime update: the active candidate changed before activation', 'DESKTOP_UPDATE_CANDIDATE_CHANGED')
    }
    if (!active.confirmed) await this.writeActive({ ...active, confirmed: true })
  }

  private async readActive(): Promise<ActiveRecord | undefined> {
    let text: string
    try { text = await readFile(join(this.directory, ACTIVE_FILE), 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let value: unknown
    try { value = JSON.parse(text) } catch (error) {
      console.error('desktop runtime update: ignoring unreadable active record', error)
      return undefined
    }
    if (!record(value) || value.schemaVersion !== 1 || typeof value.version !== 'string' || valid(value.version) === null
      || typeof value.directory !== 'string' || !DIRECTORY.test(value.directory) || value.directory.endsWith('.partial')
      || typeof value.shellVersion !== 'string' || typeof value.confirmed !== 'boolean') {
      console.error('desktop runtime update: ignoring invalid active record')
      return undefined
    }
    return {
      schemaVersion: 1, version: value.version, directory: value.directory, shellVersion: value.shellVersion, confirmed: value.confirmed,
    }
  }

  private async writeActive(active: ActiveRecord): Promise<void> {
    await writeFileAtomic(join(this.directory, ACTIVE_FILE), `${JSON.stringify(active)}\n`, { mode: 0o600 })
  }

  private async request(url: string, headers: Record<string, string> | undefined, signal: AbortSignal): Promise<Response> {
    const response = await this.fetch(url, { ...headers === undefined ? {} : { headers }, signal })
    if (response.status >= 400) {
      await response.body?.cancel()
      throw new Error(`desktop runtime update: ${new URL(url).pathname} returned HTTP ${response.status}`)
    }
    return response
  }

  private async download(url: string, headers: Record<string, string> | undefined, signal: AbortSignal): Promise<Uint8Array> {
    return new Uint8Array(await (await this.request(url, headers, signal)).arrayBuffer())
  }
}
