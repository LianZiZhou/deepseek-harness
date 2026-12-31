/** macOS 独立 Host 快照。每次启动分配新目录，绝不从上次启动的可写副本执行程序。 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, renameSync } from 'node:fs'
import { access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { DESKTOP_HOST_PACKAGE, DESKTOP_HOST_RUNTIME_FILES } from './core-package-set.ts'
import type { DesktopHostChannel } from './host-process.ts'
import { parseDesktopRelease } from './release.ts'
import {
  DESKTOP_RUNTIME_FILE, readDesktopRuntime, runtimePath, verifyDesktopRuntime, type DesktopRuntimeDescriptor, type DesktopRuntimeFile,
} from './runtime-tree.ts'

const NODE_VERSION = '24.22.3'
const NODE_DIGEST = 'keeper-node.sha256'
const NATIVE_INPUTS = 'keeper-native-inputs.json'
const PREPARER = `pid-${process.pid}`
const STARTING = 'starting'
const NODE_PATH = 'dependencies/node/bin/node'
const run = promisify(execFile)

/** 属于单个 Host 的启动路径和占用记录。 */
export interface KeeperRuntime {
  readonly execPath: string
  readonly runtimeRoot: string
  readonly primaryRuntime: string
  readonly nodeBin: string
  readonly pnpm: string
  readonly frameReceiverPath: string
  readonly appPath: string
  /** 随 Host 注册进程号，供以后启动时识别已退出的持有者。 */
  readonly channel: DesktopHostChannel
  /** 仅在放弃启动或确认子进程退出后调用，安装交接时保留目录。 */
  dispose(): Promise<void>
}

interface RuntimeOptions {
  readonly resourcesPath: string
  readonly userDataPath: string
  readonly runtimeRoot: string
  readonly version: string
}

function sha256(body: Buffer): string {
  return createHash('sha256').update(body).digest('hex')
}

async function digest(path: string): Promise<string> {
  return sha256(await readFile(path))
}

// 独立 Node 载入的库和终端启动器必须与安装包同源。独立的 CUA 应用按整个签名包管理。
function nativeFiles(files: readonly DesktopRuntimeFile[]): DesktopRuntimeFile[] {
  return files.filter(file => /(?:\.node|\.dylib|\.so(?:\.\d+)*|\/spawn-helper)$/iu.test(file.path))
}

/**
 * 将待签名的原生文件清单封入安装包，热补丁不能提供或覆盖这份记录。
 * @param dsh - 待签名的应用依赖目录。
 * @param files - 签名前从该目录核验的文件清单。
 */
export async function recordKeeperNativeInputs(dsh: string, files: readonly DesktopRuntimeFile[]): Promise<void> {
  await writeFile(join(dsh, NATIVE_INPUTS), JSON.stringify(nativeFiles(files)), { flag: 'wx' })
}

async function signedReplacements(packaged: string, update: DesktopRuntimeDescriptor): Promise<Map<string, DesktopRuntimeFile>> {
  const installed = readDesktopRuntime(packaged)
  const inputs = await readFile(join(packaged, NATIVE_INPUTS))
  const seal = installed.files.find(file => file.path === NATIVE_INPUTS)
  const pending = nativeFiles(update.files)
  const signed = nativeFiles(installed.files)
  if (seal?.bytes !== inputs.length || seal.sha256 !== sha256(inputs) || inputs.toString() !== JSON.stringify(pending)
    || installed.platform !== update.platform || installed.arch !== update.arch
    || signed.length !== pending.length || signed.some((file, index) => file.path !== pending[index]?.path)) {
    throw new HarnessError('desktop keeper: incompatible native inputs', 'DESKTOP_KEEPER_NATIVE_MISMATCH')
  }
  return new Map(signed.map(file => [file.path, file]))
}

/**
 * 把最终 Node 二进制的摘要封入应用的 ASAR，而不是从用户目录中的更新包取摘要。
 * @param dsh - 即将生成清单的应用依赖目录。
 * @param runtime - 完成原生签名的随包运行时目录。
 */
export async function recordKeeperNode(dsh: string, runtime: string): Promise<void> {
  const hash = await digest(join(runtime, 'primary-runtime', NODE_PATH))
  await writeFile(join(dsh, NODE_DIGEST), `${hash}\n`)
}

function exited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function ownedDirectory(path: string, forbidden: number): Promise<boolean> {
  const stat = await lstat(path)
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & forbidden) === 0
}

async function owner(root: string): Promise<string | undefined> {
  const markers = (await readdir(root, { withFileTypes: true })).filter(entry => entry.name.startsWith('pid-') || entry.name === STARTING)
  const [marker] = markers
  if (markers.length !== 1 || !marker?.isFile() || !/^pid-[1-9]\d{0,8}$/u.test(marker.name)) return undefined
  return marker.name
}

async function collectExited(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('host-')) continue
    const root = join(directory, entry.name)
    if (!await ownedDirectory(root, 0o077)) continue
    const marker = await owner(root)
    // 进程退出前可能已经把目录交给子进程。确认退出后再读取一次所有者。
    if (marker !== undefined && exited(Number(marker.slice(4))) && await owner(root) === marker) {
      await rm(root, { recursive: true, force: true })
    }
  }
}

/**
 * 只回收当前用户私有目录中已确认退出的 macOS 快照；目录不存在或所有权不明时保留原状。
 * @param userDataPath - Electron 的用户数据目录；其他清理失败仅记录警告。
 */
export async function collectExitedKeeperRuntimes(userDataPath: string): Promise<void> {
  if (process.platform !== 'darwin' || !isAbsolute(userDataPath)) return
  try {
    if (!await ownedDirectory(userDataPath, 0o022)) return
    const directory = join(await realpath(userDataPath), 'keeper-runtimes')
    if (await ownedDirectory(directory, 0o077)) await collectExited(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop keeper: old runtime cleanup failed', error)
  }
}

async function copyPackages(
  source: string, destination: string, descriptor: DesktopRuntimeDescriptor, packaged: string,
): Promise<void> {
  const replacements = source === packaged ? undefined : await signedReplacements(packaged, descriptor)
  // Electron 的 readFile 同时处理 ASAR 内的脚本和解包的原生文件。
  const files = descriptor.files.values()
  const workers = Array.from({ length: 16 }, async () => {
    for (const file of files) {
      const output = runtimePath(destination, file.path)
      await mkdir(dirname(output), { recursive: true })
      const signed = replacements?.get(file.path)
      let body = await readFile(runtimePath(source, file.path))
      if (signed !== undefined) {
        if (body.length !== file.bytes || sha256(body) !== file.sha256) {
          throw new HarnessError(`desktop keeper: corrupt native input ${file.path}`, 'DESKTOP_KEEPER_NATIVE_MISMATCH')
        }
        body = await readFile(runtimePath(packaged, signed.path))
      }
      await writeFile(output, body, { flag: 'wx', mode: (signed ?? file).executable ? 0o500 : 0o400 })
    }
  })
  for (const result of await Promise.allSettled(workers)) if (result.status === 'rejected') throw result.reason
  // 副本按安装包中的签后清单复验，不能用刚读到的原生文件自证完整。
  const snapshot = { ...descriptor, files: descriptor.files.map(file => replacements?.get(file.path) ?? file) }
  await writeFile(join(destination, DESKTOP_RUNTIME_FILE), JSON.stringify(snapshot), { flag: 'wx', mode: 0o400 })
  await verifyDesktopRuntime(destination, descriptor.release.version)
  for (const file of DESKTOP_HOST_RUNTIME_FILES) await access(join(destination, 'node_modules', DESKTOP_HOST_PACKAGE, file))
}

async function copyPrimary(source: string, destination: string): Promise<void> {
  // macOS 的 clonefile 支持独立写时复制；不使用硬链接或指向应用目录的绝对链接。
  await run('/bin/cp', ['-cR', source, destination], { env: {}, timeout: 120_000 })
  for (const entry of await readdir(destination, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory() || entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    if (entry.isSymbolicLink() && entry.parentPath === join(destination, 'dependencies/python/bin')) {
      const target = await readlink(path)
      if (/^python3\.\d+$/u.test(target) && (await lstat(join(entry.parentPath, target))).isFile()) continue
    }
    throw new HarnessError(`desktop keeper: unsupported primary runtime entry ${path}`, 'DESKTOP_KEEPER_INVALID_ENTRY')
  }
}

async function prepare(
  options: RuntimeOptions, root: string, descriptor: DesktopRuntimeDescriptor, expectedHash: string,
): Promise<KeeperRuntime> {
  const resources = await realpath(options.resourcesPath)
  const primaryRuntime = join(root, 'primary-runtime')
  const runtimeRoot = join(root, 'dsh')
  const execPath = join(primaryRuntime, NODE_PATH)
  const pnpm = join(primaryRuntime, 'dependencies/pnpm/bin/pnpm.mjs')
  const native = join('lib', 'native', `${process.platform}-${process.arch}`)
  const frameReceiverPath = join(root, native, 'frame-forwarding.node')
  const hop = join(root, native, 'shared-texture-hop.node')
  await copyPrimary(join(resources, 'runtime/primary-runtime'), primaryRuntime)
  await access(pnpm)
  if (await digest(execPath) !== expectedHash) {
    throw new HarnessError('desktop keeper: bundled Node digest mismatch', 'DESKTOP_KEEPER_NODE_MISMATCH')
  }
  await mkdir(dirname(frameReceiverPath), { recursive: true })
  for (const path of [frameReceiverPath, join(root, native, 'frame-forwarding.json'), hop]) {
    const source = join(resources, 'app.asar.unpacked', native, basename(path))
    if (await realpath(source) !== source || !(await lstat(source)).isFile()) {
      throw new HarnessError(`desktop keeper: invalid addon ${source}`, 'DESKTOP_KEEPER_INVALID_ENTRY')
    }
    await copyFile(source, path, constants.COPYFILE_EXCL)
  }
  await copyPackages(options.runtimeRoot, runtimeRoot, descriptor, join(options.resourcesPath, 'app.asar/dsh'))
  const pty = join(runtimeRoot, 'node_modules/node-pty/prebuilds', `${process.platform}-${process.arch}`)
  const addon = join(pty, 'pty.node')
  const helper = join(pty, 'spawn-helper')
  if (!(await lstat(addon)).isFile() || !(await lstat(helper)).isFile()) {
    throw new HarnessError('desktop keeper: invalid terminal binaries', 'DESKTOP_KEEPER_INVALID_ENTRY')
  }
  await access(helper, constants.X_OK)
  const { stdout } = await run(execPath, ['--expose-internals', '-e',
    'for (const path of process.argv.slice(1)) require(path);' +
    "process.stdout.write([process.versions.node, process.versions.modules, process.versions.napi, process.platform, process.arch].join(' '))",
    frameReceiverPath, hop, addon,
  ], { env: {}, cwd: root, timeout: 15_000 })
  if (stdout !== `${NODE_VERSION} 137 10 darwin ${process.arch}`) {
    throw new HarnessError('desktop keeper: incompatible Node runtime', 'DESKTOP_KEEPER_INCOMPATIBLE_NODE')
  }
  // 从允许启动到登记子进程期间，准备者退出也不能证明目录闲置。无法登记时保留目录。
  await rename(join(root, PREPARER), join(root, STARTING))
  return {
    execPath, nodeBin: dirname(execPath), runtimeRoot, primaryRuntime, pnpm, frameReceiverPath, appPath: root,
    channel: {
      attach(child) {
        if (child.pid !== undefined) {
          try {
            renameSync(join(root, STARTING), join(root, `pid-${child.pid}`))
          } catch (error) {
            console.warn('desktop keeper: retaining untracked runtime', error)
          }
        }
        return () => false
      },
    },
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

/**
 * 只为打包的 macOS arm64、x64 应用准备一次性快照。失败时不改变应用或活动更新目录。
 * @param options - Electron 的 resourcesPath、userData、已选定的运行目录和更新版本。
 * @returns 已验证的独立路径；返回 undefined 时必须使用原启动方式，禁止跨安装保活。
 */
export async function materializeKeeperRuntime(options: RuntimeOptions): Promise<KeeperRuntime | undefined> {
  if (process.platform !== 'darwin' || (process.arch !== 'arm64' && process.arch !== 'x64')) return undefined
  const { resourcesPath, userDataPath, runtimeRoot, version } = options
  if (![resourcesPath, userDataPath, runtimeRoot].every(isAbsolute) || !/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/u.test(version)) return undefined
  const packaged = join(resourcesPath, 'app.asar/dsh')
  if (runtimeRoot !== packaged && runtimeRoot !== join(userDataPath, 'runtime-updates', version)) return undefined
  let root: string | undefined
  try {
    const descriptor = readDesktopRuntime(runtimeRoot)
    const release = parseDesktopRelease(descriptor.release)
    if (descriptor.platform !== process.platform || descriptor.arch !== process.arch) return undefined
    if (release.nodeVersion !== NODE_VERSION) return undefined
    const primary = join(resourcesPath, 'runtime/primary-runtime')
    const metadata: unknown = JSON.parse(await readFile(join(primary, 'runtime.json'), 'utf8'))
    if (typeof metadata !== 'object' || metadata === null || !('node' in metadata) || metadata.node !== NODE_VERSION
      || !('platform' in metadata) || metadata.platform !== process.platform || !('arch' in metadata) || metadata.arch !== process.arch
      || !('pnpm' in metadata) || metadata.pnpm !== release.pnpmVersion) return undefined
    const hash = (await readFile(join(packaged, NODE_DIGEST), 'utf8')).trim()
    if (!/^[a-f0-9]{64}$/u.test(hash)) return undefined
    const resources = await realpath(resourcesPath)
    const bundle = dirname(dirname(resources))
    if (!await ownedDirectory(userDataPath, 0o022)) return undefined
    const data = await realpath(userDataPath)
    if (data === bundle || data.startsWith(bundle + sep)) return undefined
    if (runtimeRoot !== packaged && await realpath(runtimeRoot) !== join(data, 'runtime-updates', version)) return undefined
    if (await realpath(join(primary, NODE_PATH)) !== join(resources, 'runtime/primary-runtime', NODE_PATH)) return undefined
    const directory = join(data, 'keeper-runtimes')
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!await ownedDirectory(directory, 0o077)) return undefined
    await collectExitedKeeperRuntimes(userDataPath)
    root = await mkdtemp(join(directory, `host-${version}-`))
    await writeFile(join(root, PREPARER), '', { flag: 'wx', mode: 0o600 })
    return await prepare(options, root, descriptor, hash)
  } catch (error) {
    console.warn('desktop keeper: using the installed runtime', error)
    if (root !== undefined) await rm(root, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      console.warn('desktop keeper: partial runtime cleanup failed', cleanupError)
    })
    return undefined
  }
}
