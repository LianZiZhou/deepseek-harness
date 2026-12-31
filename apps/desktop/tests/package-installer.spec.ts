/** 在真实 ASAR 和临时安装包上核对交接声明，不运行安装器或访问签名服务。 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from 'js-yaml'
import { afterEach, expect, it } from 'vitest'
import { declareInstallerHandoff } from '../scripts/handoff-metadata.ts'
import { validateDesktopUploadFiles } from '../scripts/desktop-upload-plan.ts'
import { writeAppArchive } from './package-app-fixture.ts'

const version = '1.2.3-rc.1'
const appId = 'com.example.test'
const formats = { protocol: 1, keptWork: 3, parkedSessions: 2, sessionFormat: 7 }
const targets = ['linux-x64', 'win-x64', 'win-arm64'] as const
const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function fixture(
  target: typeof targets[number], mode: 'production' | 'fork' | 'local', legacy = false,
) {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-installer-'))
  directories.push(directory)
  const unsigned = mode !== 'production'
  const suffix = unsigned ? '-unsigned' : ''
  const linux = target === 'linux-x64'
  const resources = join(directory, target.replace('-x64', '') + '-unpacked', 'resources')
  await mkdir(resources, { recursive: true })
  const environment = { DSH_DESKTOP_APP_ID: appId, DSH_DESKTOP_UPDATE_CHANNEL: 'nightly',
    DSH_DESKTOP_UNSIGNED: unsigned ? '1' : '0', ...(mode === 'local' ? {} : { DSH_DESKTOP_AUTO_UPDATE_ENV: mode }) }
  const host = `export const HANDOFF_FORMATS = ${JSON.stringify(formats)}`
  await writeAppArchive(directory, resources, { version, ...legacy ? {} : { host } }, {
    dshDesktopAppId: appId, dshDesktopUpdateChannel: 'nightly',
  })
  const name = linux ? 'linux-x86_64' : target
  const extension = linux ? 'AppImage' : 'exe'
  const url = `deepseek-harness-${version}-${name}${suffix}.${extension}`
  const installer = join(directory, url)
  const bytes = Buffer.from(`installer for ${target}`)
  await writeFile(installer, bytes)
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const file = { url, size: bytes.length, sha512 }
  const metadataPath = join(directory, linux ? 'nightly-linux.yml' : 'nightly.yml')
  const metadata = { version, path: url, sha512, files: [file] }
  const builder = { ...metadata, releaseDate: '2026-01-01T00:00:00.000Z' }
  if (mode !== 'local') await writeFile(metadataPath, JSON.stringify(builder))
  const declare = () => declareInstallerHandoff(target, { directory, suffix }, version, environment)
  const read = async () => load(await readFile(metadataPath, 'utf8'))
  return { directory, environment, installer, metadataPath, metadata, builder, declare, read }
}

it.each(targets)('declares the packaged %s formats and preserves them when rewriting the release URL', async (target) => {
  const f = await fixture(target, 'production')
  await f.declare()
  const declaration = { desktopHandoff: 1, desktopHandoffFormats: formats }
  expect(await f.read()).toEqual({ ...f.builder, ...declaration })
  const origin = 'https://download.deepseek.com'
  await writeFile(join(f.directory, `${target}-release.json`), JSON.stringify({
    schemaVersion: 1, version, target, environment: 'production', channel: 'nightly', commit: 'a'.repeat(40), dirty: false,
    publicUrl: `${origin}/dsh-desk/feeds/${target}/`,
  }))
  if (target !== 'linux-x64') await writeFile(`${f.installer}.blockmap`, 'blockmap')
  const plan = await validateDesktopUploadFiles(target, {
    environment: f.environment, packagedProductVersion: version, artifactsRoot: f.directory,
  })
  const url = `${origin}/dsh-desk/bin/${target}/${f.metadata.path}`
  expect(load(plan.artifacts.at(-1)!.contents!)).toEqual({
    ...f.builder, ...declaration, path: url, files: [{ ...f.metadata.files[0], url }],
  })
})

it.each(targets)('binds fork and offline unsigned %s metadata to the suffixed installer', async (target) => {
  for (const mode of ['fork', 'local'] as const) {
    const f = await fixture(target, mode)
    await f.declare()
    expect(await f.read()).toEqual({
      ...mode === 'fork' ? f.builder : f.metadata, desktopHandoff: 1, desktopHandoffFormats: formats,
    })
  }
})

it.each(targets)('does not infer formats for a legacy %s Host', async (target) => {
  const f = await fixture(target, 'fork', true)
  await f.declare()
  expect(await f.read()).toEqual(f.builder)
})

it('rejects a stale NSIS digest rather than replacing the builder metadata with local defaults', async () => {
  const f = await fixture('win-x64', 'fork')
  const stale = { ...f.builder, sha512: 'stale' }
  await writeFile(f.metadataPath, JSON.stringify(stale))
  await expect(f.declare()).rejects.toThrow(/does not describe the packaged/u)
  expect(await f.read()).toEqual(stale)
})

it('rejects an empty local AppImage before creating a feed', async () => {
  const f = await fixture('linux-x64', 'local')
  await writeFile(f.installer, '')
  await expect(f.declare()).rejects.toThrow(/empty artifact/u)
  await expect(f.read()).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(targets)('rejects mismatched %s application identity and substituted installer bytes', async (target) => {
  const f = await fixture(target, 'production')
  f.environment.DSH_DESKTOP_APP_ID = 'com.example.other'
  await expect(f.declare()).rejects.toThrow(/application ID/u)
  f.environment.DSH_DESKTOP_APP_ID = appId
  await writeFile(f.installer, Buffer.alloc(f.metadata.files[0]!.size))
  await expect(f.declare()).rejects.toThrow(/does not describe the packaged/u)
  expect(await f.read()).toEqual(f.builder)
})
