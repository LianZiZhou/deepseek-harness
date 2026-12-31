/** Exercise notarization overlap and artifact isolation without Apple credentials or network. */

import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { existsSync, type WriteStream } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { dump, load } from 'js-yaml'
import { describe, expect, it, vi } from 'vitest'
import {
  packageMacOSArtifacts,
  type DesktopPrepackagedArtifact,
  type MacOSArtifactOperations,
} from '../scripts/package-macos.ts'
import { desktopElectronBuilderArguments, resolveDesktopPackageTarget } from '../scripts/package-target.ts'
import { writeMacOSAppUpdateConfig } from '../scripts/macos-app-update-config.mjs'
import { writeHandoffFormats } from '../scripts/handoff-metadata.ts'

const require = createRequire(import.meta.url)
const { createPackageWithOptions } = createRequire(require.resolve('app-builder-lib/package.json'))('@electron/asar') as {
  createPackageWithOptions: (source: string, destination: string, options: object) => Promise<WriteStream>
}
const formats = { protocol: 1, keptWork: 1, parkedSessions: 1, sessionFormat: 4 }
const formatsModule = `export const HANDOFF_FORMATS = ${JSON.stringify(formats)}\n`

const environment = {
  DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
  DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
  APPLE_KEYCHAIN_PROFILE: 'fixture-profile',
  DOWNLOAD_TEST_ORIGIN: 'https://desktop-updates.example.com', DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef',
}

function barrier() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

/** 省略 host 时，包内是早于交接协议的 Host。 */
interface PackagedHost { readonly version?: string; readonly host?: string; readonly record?: string | null }

async function writeAppArchive(root: string, appPath: string, { version = '1.2.3-alpha.1', host, record }: PackagedHost): Promise<void> {
  const source = join(root, 'archive-source')
  const dsh = join(source, 'dsh')
  const cli = join(dsh, 'node_modules', '@deepseek-ai', 'dsh')
  await mkdir(join(cli, 'lib'), { recursive: true })
  await writeFile(join(source, 'package.json'), JSON.stringify({ version }))
  await writeFile(join(dsh, 'package.json'), '{}')
  await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', type: 'module',
    exports: host === undefined ? {} : { './host-handoff/formats': './lib/host-handoff-formats.js' } }))
  if (host !== undefined) {
    await writeFile(join(cli, 'lib', 'host-handoff-formats.js'), host)
    if (record === undefined) await writeHandoffFormats(dsh)
  }
  if (typeof record === 'string') await writeFile(join(dsh, 'handoff-formats.json'), record)
  await finished(await createPackageWithOptions(source, join(appPath, 'Contents', 'Resources', 'app.asar'), {}))
  await rm(source, { recursive: true })
}

async function fixture(arch: 'arm64' | 'x64' = 'arm64', packaged: PackagedHost = { host: formatsModule }) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-parallel-notarization-'))
  const artifactsRoot = join(root, 'artifacts')
  const appPath = join(artifactsRoot, arch === 'arm64' ? 'mac-arm64' : 'mac', 'DeepSeek Harness.app')
  await mkdir(join(appPath, 'Contents', 'Resources'), { recursive: true })
  await writeFile(join(appPath, 'payload'), 'signed content')
  await writeAppArchive(root, appPath, packaged)
  await writeMacOSAppUpdateConfig(join(appPath, 'Contents', 'Resources'), {
    publicUrl: `https://desktop-updates.example.com/dsh-desk/0123456789abcdef0123456789abcdef/feeds/mac-${arch}/`,
  }, 'deepseek-harness-updater')
  const version = '1.2.3-alpha.1'
  const base = `deepseek-harness-${version}-mac-${arch}`
  const request = { arch, artifactsRoot, version, environment }
  const apple: MacOSArtifactOperations = {
    copyApp: async (source, destination) => {
      await cp(source, destination, { recursive: true, verbatimSymlinks: true })
    },
    notarize: async ({ appPath: path }) => { await writeFile(join(path, 'ticket'), 'accepted') },
    verifySignature: vi.fn(),
    verifyNotarization: vi.fn((path: string) => {
      if (!existsSync(join(path, 'ticket'))) throw new Error('missing App ticket')
    }),
  }
  const build = async (artifact: DesktopPrepackagedArtifact) => {
    await mkdir(artifact.output, { recursive: true })
    const contents = JSON.stringify({
      payload: await readFile(join(artifact.appPath, 'payload'), 'utf8'),
      appTicket: existsSync(join(artifact.appPath, 'ticket')),
    })
    await writeFile(join(artifact.output, `${base}.${artifact.format}`), contents)
    if (artifact.format === 'zip') {
      await writeFile(join(artifact.output, `${base}.zip.blockmap`), 'blockmap')
      const sha512 = createHash('sha512').update(contents).digest('base64')
      await writeFile(join(artifact.output, 'stable-mac.yml'), dump({
        version, files: [{ url: `${base}.zip`, sha512, size: Buffer.byteLength(contents), blockMapSize: 8 }],
        path: `${base}.zip`, sha512, releaseDate: '2026-12-31T00:00:00.000Z', releaseNotes: 'kept: yes',
      }))
    }
  }
  return { root, appPath, request, apple, build, base }
}

describe('parallel macOS artifacts', () => {
  it.each(['arm64', 'x64'] as const)('overlaps notarization on isolated %s copies and promotes only completed payloads', async (arch) => {
    const f = await fixture(arch)
    const appStarted = barrier()
    const appAccepted = barrier()
    const dmgCompleted = barrier()
    const zipCompleted = barrier()
    const starts: string[] = []
    const copies: string[] = []
    const operation = packageMacOSArtifacts(f.request, async (artifact) => {
      starts.push(artifact.format)
      if (artifact.format === 'dmg') await dmgCompleted.promise
      await f.build(artifact)
      if (artifact.format === 'zip') zipCompleted.release()
    }, {
      ...f.apple,
      copyApp: async (source, destination) => {
        copies.push(destination)
        await f.apple.copyApp(source, destination)
      },
      notarize: async (options) => {
        starts.push('app')
        appStarted.release()
        await appAccepted.promise
        await f.apple.notarize(options)
      },
    })
    try {
      await appStarted.promise
      await vi.waitFor(() => { expect([...starts]).toEqual(expect.arrayContaining(['app', 'dmg'])) })
      expect(new Set(copies).size).toBe(2)
      expect(copies.every(path => path !== f.appPath)).toBe(true)
      appAccepted.release()
      await zipCompleted.promise
      expect(existsSync(join(f.appPath, 'ticket'))).toBe(false)
      expect(existsSync(join(f.request.artifactsRoot, `${f.base}.zip`))).toBe(false)
      dmgCompleted.release()
      await operation
      expect(JSON.parse(await readFile(join(f.request.artifactsRoot, `${f.base}.zip`), 'utf8')))
        .toEqual({ payload: 'signed content', appTicket: true })
      expect(JSON.parse(await readFile(join(f.request.artifactsRoot, `${f.base}.dmg`), 'utf8')))
        .toEqual({ payload: 'signed content', appTicket: false })
      expect(await readFile(join(f.appPath, 'ticket'), 'utf8')).toBe('accepted')
      expect(await readFile(join(f.appPath, 'Contents', 'Resources', 'app-update.yml'), 'utf8'))
        .toContain(`/dsh-desk/0123456789abcdef0123456789abcdef/feeds/mac-${arch}/`)
      expect((await readdir(f.root)).sort()).toEqual(['artifacts'])
      expect(f.apple.verifySignature).toHaveBeenCalledTimes(4)
      expect(f.apple.verifyNotarization).toHaveBeenCalledTimes(1)
    } finally {
      appAccepted.release()
      dmgCompleted.release()
      await Promise.allSettled([operation])
      await rm(f.root, { recursive: true, force: true })
    }
  })

  it('collects both failures after both lanes release their copies and publishes neither payload', async () => {
    const f = await fixture()
    const appStarted = barrier()
    const failApp = barrier()
    const failDmg = barrier()
    const appError = new Error('App rejected')
    const dmgError = new Error('DMG rejected')
    const released: string[] = []
    const outcome = packageMacOSArtifacts(f.request, async (artifact) => {
      expect(artifact.format).toBe('dmg')
      await failDmg.promise
      expect(await readFile(join(artifact.appPath, 'payload'), 'utf8')).toBe('signed content')
      released.push('dmg')
      throw dmgError
    }, {
      ...f.apple,
      notarize: async () => {
        appStarted.release()
        await failApp.promise
        released.push('app')
        throw appError
      },
    }).catch((error: unknown) => error)
    try {
      await appStarted.promise
      failApp.release()
      failDmg.release()
      const error = await outcome
      expect(error).toBeInstanceOf(AggregateError)
      expect((error as AggregateError).errors).toEqual([appError, dmgError])
      expect(released.sort()).toEqual(['app', 'dmg'])
      expect(await readdir(f.root)).toEqual(['artifacts'])
      expect(await readdir(f.request.artifactsRoot)).toEqual(['mac-arm64'])
      expect(existsSync(join(f.appPath, 'ticket'))).toBe(false)
    } finally {
      failApp.release()
      failDmg.release()
      await outcome
      await rm(f.root, { recursive: true, force: true })
    }
  })

  it.each(['copy', 'signature', 'post-signature', 'ticket', 'metadata', 'update-config', 'post-update-config'] as const)('rejects incomplete %s qualification without promoting artifacts', async (failure) => {
    const f = await fixture()
    try {
      if (failure === 'update-config') {
        await writeFile(join(f.appPath, 'Contents', 'Resources', 'app-update.yml'), 'provider: generic\nurl: https://wrong.example.com/\nchannel: nightly\nupdaterCacheDirName: fixture\n')
      }
      let signatureChecks = 0
      const apple: MacOSArtifactOperations = {
        ...f.apple,
        ...(failure === 'copy' ? { copyApp: async () => { throw new Error('copy failed') } } : {}),
        ...(failure === 'signature' || failure === 'post-signature' ? {
          verifySignature: () => {
            signatureChecks += 1
            if (failure === 'signature' || signatureChecks > 2) throw new Error('signature failed')
          },
        } : {}),
        ...(failure === 'ticket' ? { verifyNotarization: () => { throw new Error('ticket failed') } } : {}),
      }
      await expect(packageMacOSArtifacts(f.request, async (artifact) => {
        await f.build(artifact)
        if (failure === 'metadata' && artifact.format === 'zip') {
          await writeFile(join(artifact.output, 'stable-mac.yml'), '')
        }
        if (failure === 'post-update-config' && artifact.format === 'zip') {
          await writeFile(join(artifact.appPath, 'Contents', 'Resources', 'app-update.yml'), '{}')
        }
      }, apple)).rejects.toThrow()
      expect(await readdir(f.root)).toEqual(['artifacts'])
      expect(await readdir(f.request.artifactsRoot)).toEqual(['mac-arm64'])
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it('declares the formats recorded by the packaged Host and keeps every electron-builder field', async () => {
    const f = await fixture()
    try {
      let generated: unknown
      await packageMacOSArtifacts(f.request, async (artifact) => {
        await f.build(artifact)
        if (artifact.format === 'zip') generated = load(await readFile(join(artifact.output, 'stable-mac.yml'), 'utf8'))
      }, f.apple)
      expect(load(await readFile(join(f.request.artifactsRoot, 'stable-mac.yml'), 'utf8')))
        .toEqual({ ...generated as object, desktopHandoff: 1, desktopHandoffFormats: formats })
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it('leaves the metadata of a Host without the handoff protocol unchanged', async () => {
    const f = await fixture('arm64', {})
    try {
      let generated = ''
      await packageMacOSArtifacts(f.request, async (artifact) => {
        await f.build(artifact)
        if (artifact.format === 'zip') generated = await readFile(join(artifact.output, 'stable-mac.yml'), 'utf8')
      }, f.apple)
      expect(generated).not.toBe('')
      expect(await readFile(join(f.request.artifactsRoot, 'stable-mac.yml'), 'utf8')).toBe(generated)
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it.each<[string, PackagedHost, RegExp]>([
    ['another application version', { host: formatsModule, version: '1.2.2' }, /application version 1\.2\.2/u],
    ['formats without a record', { host: formatsModule, record: null }, /does not match the packaged Host exports/u],
    ['a record without formats', { record: JSON.stringify(formats) }, /does not match the packaged Host exports/u],
    ['an empty record', { host: formatsModule, record: '{}' }, /at least one format/u],
    ['a non-integer format', { host: formatsModule, record: '{"protocol":"1"}' }, /protocol must be a positive integer/u],
  ])('rejects %s without promoting artifacts', async (_label, packaged, message) => {
    const f = await fixture('arm64', packaged)
    try {
      await expect(packageMacOSArtifacts(f.request, f.build, f.apple)).rejects.toThrow(message)
      expect(await readdir(f.request.artifactsRoot)).toEqual(['mac-arm64'])
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it.each<[string, (metadata: Record<string, unknown>, file: Record<string, unknown>) => object, RegExp]>([
    ['version', metadata => ({ ...metadata, version: '1.2.2' }), /version 1\.2\.2/u],
    ['file count', (metadata, file) => ({ ...metadata, files: [file, file] }), /exactly one update file/u],
    ['target file', (metadata, file) => ({ ...metadata, files: [{ ...file, url: 'deepseek-harness-1.2.3-alpha.1-mac-x64.zip' }] }), /must reference only/u],
    ['legacy path', metadata => ({ ...metadata, path: 'other.zip' }), /must reference only/u],
    ['size', (metadata, file) => ({ ...metadata, files: [{ ...file, size: 1 }] }), /does not describe the packaged/u],
    ['digest', (metadata, file) => ({ ...metadata, files: [{ ...file, sha512: 'AAAA' }] }), /does not describe the packaged/u],
    ['existing declaration', metadata => ({ ...metadata, desktopHandoff: 1 }), /already declares/u],
  ])('rejects update metadata with a mismatched %s', async (_label, change, message) => {
    const f = await fixture()
    try {
      await expect(packageMacOSArtifacts(f.request, async (artifact) => {
        await f.build(artifact)
        if (artifact.format !== 'zip') return
        const path = join(artifact.output, 'stable-mac.yml')
        const metadata = load(await readFile(path, 'utf8')) as Record<string, unknown> & { files: [Record<string, unknown>] }
        await writeFile(path, dump(change(metadata, metadata.files[0]), { noRefs: true }))
      }, f.apple)).rejects.toThrow(message)
      expect(await readdir(f.request.artifactsRoot)).toEqual(['mac-arm64'])
    } finally { await rm(f.root, { recursive: true, force: true }) }
  })

  it('passes the actual App and isolated output directory to each single-target builder', () => {
    const target = resolveDesktopPackageTarget('mac-arm64', 'darwin', 'arm64')
    for (const format of ['zip', 'dmg'] as const) {
      const appPath = join('private build', format, 'DeepSeek Harness.app')
      const output = join(dirname(appPath), 'artifacts')
      expect(desktopElectronBuilderArguments(target, false, { format, appPath, output })).toEqual([
        'exec', 'electron-builder', '--config', 'electron-builder.config.mjs',
        '--mac', format, '--arm64', '--publish', 'never',
        '--config.mac.notarize=false',
        '--prepackaged', appPath, '--config.directories.output', output,
      ])
    }
  })
})
