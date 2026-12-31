/** 从已打包的 Host 读取交接格式，与本次更新文件的身份和摘要一同发布。 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { dump, load } from 'js-yaml'
import { desktopUpdateMetadataFilename, resolveDesktopUpdateChannel } from '@deepseek-ai/dsh-desktop-publisher/desktop-auto-update-environment.mjs'
import { desktopUpdatePayloadFilename } from '@deepseek-ai/dsh-desktop-publisher/desktop-publish-targets.ts'
import { desktopTargetPlatform, unpackedDesktopPaths, type DesktopBuildTarget } from './desktop-build-paths.mjs'
import { resolveDesktopPackageFeed } from './desktop-package-feed.mjs'
import { resolveDesktopAppId } from './desktop-release-environment.mjs'

/** Host 目录内由封存清单保护的格式记录；签名任务只读取它，不执行包内代码。 */
export const HANDOFF_FORMATS_RECORD = 'handoff-formats.json'

const HOST_PACKAGE = '@deepseek-ai/dsh'
const FORMATS_EXPORT = './host-handoff/formats'

/** 格式名到正整数版本的映射；字段由 Host 定义，发布端不限定名称，以便签署其他提交的构建。 */
export type HandoffFormatRecord = Readonly<Record<string, number>>

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`desktop handoff: ${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function handoffFormats(value: unknown, label: string): HandoffFormatRecord {
  const entries = Object.entries(object(value, label)).map(([name, version]): [string, number] => {
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= 0) {
      throw new Error(`desktop handoff: ${label}.${name} must be a positive integer`)
    }
    return [name, version]
  })
  if (entries.length === 0) throw new Error(`desktop handoff: ${label} must name at least one format`)
  return Object.fromEntries(entries)
}

/**
 * 从已安装的 Host 包读取 HANDOFF_FORMATS 并写入格式记录。
 * @param dsh - 封存清单前的 Host 目录，其中的包来自当前源码构建。
 * @returns 记录写入后完成；Host 缺少该导出或格式无效时拒绝。
 */
export async function writeHandoffFormats(dsh: string): Promise<void> {
  const entry = createRequire(join(dsh, 'package.json')).resolve(`${HOST_PACKAGE}/${FORMATS_EXPORT.slice(2)}`)
  const host = object(await import(pathToFileURL(entry).href), entry)
  const formats = handoffFormats(host.HANDOFF_FORMATS, 'HANDOFF_FORMATS')
  await writeFile(join(dsh, HANDOFF_FORMATS_RECORD), `${JSON.stringify(formats, undefined, 2)}\n`)
}

/**
 * 以数据方式读取已打包应用的交接格式。
 * @param resources - 包含 app.asar 的应用资源目录。
 * @param version - 本次构建发布的版本，必须与应用内的版本一致。
 * @param identity - 安装器中应有的应用标识和更新频道；macOS 单独验证签名和更新配置。
 * @returns 格式记录；Host 早于交接协议时为 undefined。Host 有格式导出却没有有效记录时拒绝。
 */
export async function readHandoffFormats(
  resources: string, version: string, identity?: { appId: string; channel: string },
): Promise<HandoffFormatRecord | undefined> {
  const archive = await readAsar(join(resources, 'app.asar'))
  const packaged = object(await archive.readJson('package.json'), 'packaged manifest')
  if (packaged.version !== version) {
    throw new Error(`desktop handoff: application version ${String(packaged.version)} does not match published version ${version}`)
  }
  if (identity && (packaged.dshDesktopAppId !== identity.appId || packaged.dshDesktopUpdateChannel !== identity.channel)) {
    throw new Error('desktop handoff: packaged application ID or update channel does not match the installer')
  }
  const host = object(await archive.readJson(join('dsh', 'node_modules', HOST_PACKAGE, 'package.json')), 'Host manifest')
  const declared = FORMATS_EXPORT in object(host.exports ?? {}, 'Host exports')
  const record = join('dsh', HANDOFF_FORMATS_RECORD)
  if (Object.hasOwn(archive.getFile('dsh').files ?? {}, HANDOFF_FORMATS_RECORD) !== declared) {
    throw new Error(`desktop handoff: ${record} does not match the packaged Host exports`)
  }
  return declared ? handoffFormats(await archive.readJson(record), record) : undefined
}

async function payloadInfo(path: string) {
  const details = await stat(path)
  if (!details.isFile() || details.size === 0) throw new Error(`desktop handoff: missing or empty artifact ${path}`)
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { url: basename(path), size: details.size, sha512: hash.digest('base64') }
}

async function writeMetadata(path: string, metadata: object, formats: HandoffFormatRecord | undefined) {
  const declaration = formats === undefined ? {} : { desktopHandoff: 1, desktopHandoffFormats: formats }
  await writeFile(path, dump({ ...metadata, ...declaration }, { lineWidth: -1, noRefs: true }))
}

/**
 * 核对更新元数据与安装包，再为支持交接的 Host 写入 desktopHandoff 和 desktopHandoffFormats。
 * @param metadataPath - electron-builder 为该安装包生成的 YAML。
 * @param archivePath - 元数据唯一允许引用的更新文件。
 * @param version - 本次构建发布的版本。
 * @param formats - 从同一应用读取的格式；为 undefined 时文件保持不变。
 * @returns 元数据通过核对并写入后完成；版本、文件、大小或摘要不符时拒绝。
 */
export async function declareDesktopHandoff(
  metadataPath: string, archivePath: string, version: string, formats: HandoffFormatRecord | undefined,
): Promise<void> {
  const label = basename(metadataPath)
  const metadata = object(load(await readFile(metadataPath, 'utf8')), label)
  if (metadata.version !== version) {
    throw new Error(`desktop handoff: ${label} version ${String(metadata.version)} does not match published version ${version}`)
  }
  if (!Array.isArray(metadata.files) || metadata.files.length !== 1) {
    throw new Error(`desktop handoff: ${label}.files must contain exactly one update file`)
  }
  const file = object(metadata.files[0], `${label}.files[0]`)
  const archive = basename(archivePath)
  if (file.url !== archive || (metadata.path !== undefined && metadata.path !== archive)) {
    throw new Error(`desktop handoff: ${label} must reference only ${archive}`)
  }
  const payload = await payloadInfo(archivePath)
  if (file.size !== payload.size || file.sha512 !== payload.sha512
    || (metadata.sha512 !== undefined && metadata.sha512 !== payload.sha512)) {
    throw new Error(`desktop handoff: ${label} does not describe the packaged ${archive}`)
  }
  if ('desktopHandoff' in metadata || 'desktopHandoffFormats' in metadata) {
    throw new Error(`desktop handoff: ${label} already declares handoff formats`)
  }
  if (formats === undefined) return
  await writeMetadata(metadataPath, metadata, formats)
}

/**
 * 对已完成打包和运行时校验的 AppImage 或 NSIS 安装包声明交接能力。
 * @param target - 本次构建的平台及架构。
 * @param output - electron-builder 的输出目录和文件名后缀。
 * @param version - 安装包版本，含指定的构建号。
 * @param environment - 本次构建的应用标识、频道和签名模式。
 * @returns 更新清单写入后完成；包内身份、交接记录或安装包不匹配时拒绝。
 */
export async function declareInstallerHandoff(
  target: DesktopBuildTarget, output: { directory: string; suffix: string }, version: string, environment: NodeJS.ProcessEnv,
): Promise<void> {
  const { platform, arch } = desktopTargetPlatform(target)
  const { resources } = unpackedDesktopPaths(output.directory, target)
  const feed = resolveDesktopPackageFeed(environment, platform, arch, environment.DSH_DESKTOP_UNSIGNED === '1')
  const channel = feed?.channel ?? resolveDesktopUpdateChannel(environment)
  const formats = await readHandoffFormats(resources, version, { appId: resolveDesktopAppId(environment), channel })
  const metadataPath = join(output.directory, desktopUpdateMetadataFilename(version, platform, channel))
  const filename = desktopUpdatePayloadFilename(version, target).replace(/(\.[^.]+)$/u, `${output.suffix}$1`)
  const installer = join(output.directory, filename)
  if (feed !== undefined) return declareDesktopHandoff(metadataPath, installer, version, formats)

  // 本地未签名应用不内置更新源，electron-builder 不生成频道清单。
  const file = await payloadInfo(installer)
  await writeMetadata(metadataPath, { version, files: [file], path: file.url, sha512: file.sha512 }, formats)
}
