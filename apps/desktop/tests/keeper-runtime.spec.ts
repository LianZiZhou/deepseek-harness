/** 用私有安装目录验证快照；完整启动用随包版本的 Node 和 Desktop 原生构件。 */

import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { mountRuntime } from '../../../packages/ptc-runtime/ptc-runtime-node/tests/setup.ts'
import { DESKTOP_HOST_PACKAGE } from '../src/core-package-set.ts'
import { collectExitedKeeperRuntimes, materializeKeeperRuntime, recordKeeperNativeInputs, recordKeeperNode } from '../src/keeper-runtime.ts'
import { verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const target = `${process.platform}-${process.arch}`
const native = resolve(import.meta.dirname, '../lib/native', target)
const pty = resolve(import.meta.dirname, '../../../packages/subprocess/subprocess-local/node_modules/node-pty/prebuilds', target)
const pinned = '24.22.3'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'keeper-runtime-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const resourcesPath = join(root, 'Desktop.app/Contents/Resources')
  const userDataPath = join(root, 'data')
  const packaged = join(resourcesPath, 'app.asar/dsh')
  const runtime = join(resourcesPath, 'runtime')
  const primary = join(runtime, 'primary-runtime')
  const executable = join(primary, 'dependencies/node/bin/node')
  const pnpm = join(primary, 'dependencies/pnpm/bin/pnpm.mjs')
  const nativePath = join(resourcesPath, 'app.asar.unpacked/lib/native', target)
  for (const dir of [userDataPath, packaged, dirname(executable), dirname(pnpm), nativePath]) await mkdir(dir, { recursive: true })
  await writeFile(pnpm, '')
  await writeFile(join(primary, 'runtime.json'), JSON.stringify({ platform: process.platform, arch: process.arch, node: pinned, pnpm: '11.7.0' }))
  const options = { resourcesPath, userDataPath, runtimeRoot: packaged, version: '1.0.1' }
  const descriptor = runtimeFixture(packaged, '1.0.0', pinned)
  return { options, root, runtime, primary, packaged, executable, nativePath, descriptor, snapshots: join(userDataPath, 'keeper-runtimes') }
}

it('ignores arbitrary runtime roots without allocating a snapshot', async () => {
  const f = await fixture()
  expect(await materializeKeeperRuntime({ ...f.options, runtimeRoot: f.root })).toBeUndefined()
  expect(existsSync(f.snapshots)).toBe(false)
})

describe.runIf(process.platform === 'darwin')('macOS keeper', () => {
  it('never runs an executable selected by the runtime update instead of the packaged digest', async () => {
    const f = await fixture()
    await writeFile(f.executable, 'original', { mode: 0o700 })
    await recordKeeperNode(f.packaged, f.runtime)
    const update = join(f.options.userDataPath, 'runtime-updates', f.options.version)
    await cp(f.packaged, update, { recursive: true })
    const marker = join(f.root, 'executed')
    await writeFile(f.executable, `#!/bin/sh\n: > '${marker}'\n`)
    await recordKeeperNode(update, f.runtime)
    let incomplete: string[] = []
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {
      incomplete = readdirSync(f.snapshots).flatMap(name => readdirSync(join(f.snapshots, name)))
    })
    onTestFinished(() => { warning.mockRestore() })
    expect(await materializeKeeperRuntime({ ...f.options, runtimeRoot: update })).toBeUndefined()
    expect(warning.mock.calls[0]?.[1]).toMatchObject({ code: 'DESKTOP_KEEPER_NODE_MISMATCH' })
    expect(existsSync(marker)).toBe(false)
    expect(incomplete).toContain(`pid-${process.pid}`)
    expect(await readdir(f.snapshots)).toEqual([])
  })

  it('rejects redirected Node binaries and linked keeper directories', async () => {
    const f = await fixture()
    await symlink(process.execPath, f.executable)
    await recordKeeperNode(f.packaged, f.runtime)
    expect(await materializeKeeperRuntime(f.options)).toBeUndefined()
    expect(existsSync(f.snapshots)).toBe(false)
    await rm(f.executable)
    await writeFile(f.executable, 'unused')
    await symlink(f.primary, f.snapshots)
    expect(await materializeKeeperRuntime(f.options)).toBeUndefined()
    expect(await readFile(f.executable, 'utf8')).toBe('unused')
  })

  it('collects exited keepers without creating or following redirected directories', async () => {
    const f = await fixture()
    await collectExitedKeeperRuntimes(f.options.userDataPath)
    expect(existsSync(f.snapshots)).toBe(false)
    const { stdout } = await promisify(execFile)(process.execPath, ['-p', 'process.pid'], { env: {}, cwd: f.root })
    const other = join(f.root, 'other')
    const orphan = join(other, 'host-orphan')
    await mkdir(orphan, { recursive: true, mode: 0o700 })
    await writeFile(join(orphan, `pid-${stdout.trim()}`), '')
    await symlink(other, f.snapshots)
    await collectExitedKeeperRuntimes(f.options.userDataPath)
    expect(existsSync(orphan)).toBe(true)
    await rm(f.snapshots)
    await rename(other, f.snapshots)
    await chmod(f.snapshots, 0o755)
    await collectExitedKeeperRuntimes(f.options.userDataPath)
    expect(await readdir(f.snapshots)).toEqual(['host-orphan'])
    await chmod(f.snapshots, 0o700)
    await collectExitedKeeperRuntimes(f.options.userDataPath)
    expect(await readdir(f.snapshots)).toEqual([])
  })

  it('keeps a live owner and removes only a dead owner when a subsequent launch fails', async () => {
    const f = await fixture()
    const { stdout } = await promisify(execFile)(process.execPath, ['-p', 'process.pid'], { env: {}, cwd: f.root })
    for (const pid of [String(process.pid), stdout.trim()]) {
      const path = join(f.snapshots, `host-${pid}`)
      await mkdir(path, { recursive: true, mode: 0o700 })
      await writeFile(join(path, `pid-${pid}`), '')
    }
    const uncertain = join(f.snapshots, 'host-uncertain')
    await mkdir(uncertain, { mode: 0o700 })
    await writeFile(join(uncertain, 'starting'), '')
    await writeFile(join(uncertain, `pid-${stdout.trim()}`), '')
    await writeFile(f.executable, 'unavailable')
    await recordKeeperNode(f.packaged, f.runtime)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warning.mockRestore() })
    expect(await materializeKeeperRuntime(f.options)).toBeUndefined()
    expect((await readdir(f.snapshots)).sort()).toEqual([`host-${process.pid}`, 'host-uncertain'])
  })

  it.each([
    ['updated native file', 'incompatible native inputs'],
    ['corrupt update', 'corrupt native input'],
    ['corrupt installation', 'integrity verification failed'],
    ['corrupt input table', 'incompatible native inputs'],
  ])('rejects %s without starting Node', async (failure, diagnostic) => {
    const f = await fixture()
    const marker = join(f.root, 'executed')
    await writeFile(f.executable, `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o700 })
    await recordKeeperNode(f.packaged, f.runtime)
    for (const name of ['frame-forwarding.node', 'shared-texture-hop.node', 'frame-forwarding.json']) {
      await writeFile(join(f.nativePath, name), '')
    }
    const addon = join('node_modules/node-pty/prebuilds', target, 'pty.node')
    await mkdir(dirname(join(f.packaged, addon)), { recursive: true })
    await writeFile(join(f.packaged, addon), 'original')
    await writeFile(join(f.packaged, dirname(addon), 'spawn-helper'), '', { mode: 0o700 })
    const names = f.descriptor.sharedPackages.map(item => item.name)
    const inputs = writeDesktopRuntime(f.packaged, f.descriptor.release, names)
    const runtimeRoot = join(f.options.userDataPath, 'runtime-updates', f.options.version)
    await cp(f.packaged, runtimeRoot, { recursive: true })
    await recordKeeperNativeInputs(f.packaged, inputs.files)
    await writeFile(join(f.packaged, addon), 'signed')
    writeDesktopRuntime(f.packaged, f.descriptor.release, names)
    if (failure === 'updated native file') {
      await writeFile(join(runtimeRoot, addon), 'modified')
      const modified = writeDesktopRuntime(runtimeRoot, f.descriptor.release, names)
      await recordKeeperNativeInputs(runtimeRoot, modified.files)
      writeDesktopRuntime(runtimeRoot, f.descriptor.release, names)
    } else if (failure === 'corrupt update') {
      await writeFile(join(runtimeRoot, addon), 'tampered')
    } else if (failure === 'corrupt installation') {
      await writeFile(join(f.packaged, addon), 'broken')
    } else {
      await writeFile(join(f.packaged, 'keeper-native-inputs.json'), '[]')
    }
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warning.mockRestore() })
    expect(await materializeKeeperRuntime({ ...f.options, runtimeRoot })).toBeUndefined()
    expect(String(warning.mock.calls[0]?.[1])).toContain(diagnostic)
    expect(existsSync(marker)).toBe(false)
    expect(await readdir(f.snapshots)).toEqual([])
  })

  it('rejects incompatible primary metadata before copying packages', async () => {
    const f = await fixture()
    await writeFile(join(f.primary, 'runtime.json'), JSON.stringify({ platform: 'darwin', arch: process.arch, node: '22.0.0', pnpm: '11.7.0' }))
    expect(await materializeKeeperRuntime(f.options)).toBeUndefined()
    expect(existsSync(f.snapshots)).toBe(false)
  })

  it('discards snapshots when the native receiver cannot load', async () => {
    const f = await fixture()
    await copyFile(process.execPath, f.executable)
    await recordKeeperNode(f.packaged, f.runtime)
    for (const file of ['frame-forwarding.node', 'shared-texture-hop.node', 'frame-forwarding.json']) {
      await writeFile(join(f.nativePath, file), 'not a native module')
    }
    await cp(pty, join(f.packaged, 'node_modules/node-pty/prebuilds', target), { recursive: true })
    writeDesktopRuntime(f.packaged, f.descriptor.release, f.descriptor.sharedPackages.map(item => item.name))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warning.mockRestore() })
    expect(await materializeKeeperRuntime(f.options)).toBeUndefined()
    expect(String(warning.mock.calls[0]?.[1])).toContain('frame-forwarding.node')
    expect(await readdir(f.snapshots)).toEqual([])
  })

  // 完整测试需先执行 Desktop 的 build:native，并用 primary-runtime 锁定的 Node 启动 Vitest。
  it.skipIf(process.versions.node !== pinned || !existsSync(join(native, 'frame-forwarding.node')))(
    'loads the receiver, terminal and PTC after replacing the application and removing the active patch', { timeout: 90_000 }, async () => {
      const f = await fixture()
      await copyFile(process.execPath, f.executable)
      await recordKeeperNode(f.packaged, f.runtime)
      await cp(native, f.nativePath, { recursive: true })
      await cp(pty, join(f.packaged, 'node_modules/node-pty/prebuilds', target), { recursive: true })
      const entry = join('node_modules', DESKTOP_HOST_PACKAGE, 'lib/index.js')
      await copyFile(resolve(import.meta.dirname, '../../../packages/shared-texture/frame-forwarding/src/host/native.ts'),
        join(f.packaged, 'receiver.ts'))
      await writeFile(join(f.packaged, entry), [
        "import { createRequire } from 'node:module'",
        'const require = createRequire(import.meta.url)',
        'const { loadFrameForwardingBindings } = await import(process.argv[2])',
        'loadFrameForwardingBindings(process.argv[3]).createBudget(4096)',
        'const pty = require(process.argv[4])',
        'console.log(process.versions.node, typeof pty.fork)',
      ].join('\n'))
      const addon = join('node_modules/node-pty/prebuilds', target, 'pty.node')
      const names = f.descriptor.sharedPackages.map(item => item.name)
      // 签名前后的字节必须不同。只有安装包内的真实插件可以被 Node 载入。
      await writeFile(join(f.packaged, addon), 'unsigned pty')
      const inputs = writeDesktopRuntime(f.packaged, f.descriptor.release, names)
      const runtimeRoot = join(f.options.userDataPath, 'runtime-updates', f.options.version)
      await cp(f.packaged, runtimeRoot, { recursive: true })
      await writeFile(join(runtimeRoot, 'patch.js'), 'export default 1')
      writeDesktopRuntime(runtimeRoot, f.descriptor.release, names)
      await recordKeeperNativeInputs(f.packaged, inputs.files)
      await copyFile(join(pty, 'pty.node'), join(f.packaged, addon))
      writeDesktopRuntime(f.packaged, f.descriptor.release, names)
      const first = await materializeKeeperRuntime(f.options)
      expect.assert(first !== undefined)
      expect(await readdir(first.appPath)).toContain('starting')
      first.channel.attach({ pid: process.pid, connected: true, send: () => true, kill: () => true },
        { fail: (error) => { throw error }, stopping: () => false })
      expect((await readdir(first.appPath)).filter(name => name === 'starting' || name.startsWith('pid-'))).toEqual([`pid-${process.pid}`])
      const next = await materializeKeeperRuntime({ ...f.options, runtimeRoot })
      expect.assert(next !== undefined)
      expect(next.execPath).not.toBe(first.execPath)
      expect(await readFile(join(runtimeRoot, addon), 'utf8')).toBe('unsigned pty')
      expect(await readFile(join(next.runtimeRoot, 'patch.js'), 'utf8')).toBe('export default 1')
      await verifyDesktopRuntime(next.runtimeRoot, f.descriptor.release.version)
      await rename(join(f.root, 'Desktop.app'), join(f.root, 'replaced'))
      await rm(runtimeRoot, { recursive: true })
      await first.dispose()
      const { stdout } = await promisify(execFile)(next.execPath, [
        '--expose-internals', join(next.runtimeRoot, entry),
        join(next.runtimeRoot, 'receiver.ts'),
        next.frameReceiverPath, join(next.runtimeRoot, 'node_modules/node-pty/prebuilds', target, 'pty.node'),
      ], { cwd: f.root, env: {}, timeout: 15_000 })
      expect(stdout.trim()).toBe(`${pinned} function`)
      expect(existsSync(next.pnpm)).toBe(true)
      const ctx = new Context()
      const { runtime } = await mountRuntime(ctx, { launch: { kind: 'node-script', executable: next.execPath } }, { workspaceRoot: f.root })
      const result = await runtime.run(runtime.resolve({ program: 'process.versions.node', bindings: [], timeoutMs: 30_000 }))
      expect(result.error).toBeUndefined()
      expect(result.value).toBe(pinned)
      await ctx.fiber.dispose()
      await next.dispose()
      expect(await readdir(f.snapshots)).toEqual([])
    })
})
