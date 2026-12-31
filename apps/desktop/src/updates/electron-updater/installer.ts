/** electron-updater 6.x 实际使用的缓存、安装入口和重试标记。 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import type { DownloadedUpdateHelper } from 'electron-updater/out/DownloadedUpdateHelper.js'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { DesktopInstallerHandoff } from '../../host-handoff.ts'

interface InstallerState {
  downloadedUpdateHelper: DownloadedUpdateHelper | null
  readonly installerPath?: string | null
  quitAndInstallCalled?: boolean
}

function invalidInstaller(): never {
  throw new HarnessError('desktop update: downloaded installer no longer matches the release', 'DESKTOP_UPDATE_INVALID_INSTALLER')
}

/**
 * @param updater - 由协调器独占的更新器。
 * @param target - 与本次检查相符的下载事件，路径仅用于核对更新器的实际目标。
 * @returns 仅当单文件安装包的内容与元数据相符时完成；失败后下次下载须重新验证磁盘缓存。
 */
export async function verifyDesktopInstaller(
  updater: AppUpdater, target: DesktopInstallerHandoff & { readonly downloadedFile: string },
): Promise<void> {
  const state = updater as object as InstallerState
  const helper = state.downloadedUpdateHelper
  try {
    // Squirrel 代理读取下载事件中的 ZIP；NSIS 与 AppImage 读取 BaseUpdater.installerPath。
    const file = process.platform === 'darwin' ? target.downloadedFile : state.installerPath
    if (!file || helper == null || !isAbsolute(file) || file !== target.downloadedFile || file !== helper.file
      || helper.packageFile !== null || dirname(file) !== helper.cacheDirForPendingUpdate
      || basename(file) !== helper.downloadedFileInfo?.fileName || helper.downloadedFileInfo.sha512 !== target.sha512
      || !file.toLowerCase().endsWith(target.extension.toLowerCase())) invalidInstaller()
    if (!(await lstat(helper.cacheDirForPendingUpdate)).isDirectory()) invalidInstaller()
    const before = await lstat(file)
    if (!before.isFile()) invalidInstaller()
    const hash = createHash('sha512')
    const chunks: AsyncIterable<Uint8Array> = createReadStream(file)
    for await (const chunk of chunks) hash.update(chunk)
    const after = await lstat(file)
    if (hash.digest('base64') !== target.sha512 || !after.isFile() || before.dev !== after.dev || before.ino !== after.ino
      || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== after.mtimeMs || before.size !== after.size
      || state.downloadedUpdateHelper !== helper || helper.file !== file) invalidInstaller()
  } catch (error) {
    // 同一 helper 对已下载文件只检查存在性；重新创建时才会核对磁盘摘要。保留已检查的下载源。
    if (state.downloadedUpdateHelper === helper) state.downloadedUpdateHelper = null
    throw error
  }
}

/**
 * BaseUpdater 仅在同步失败时自行清除安装标记，异步启动失败后也须允许下一次明确重试。
 * @param updater - 已发出安装错误的更新器；MacUpdater 没有该标记。
 */
export function releaseFailedInstaller(updater: AppUpdater): void {
  const state = updater as object as InstallerState
  if (state.quitAndInstallCalled === true) state.quitAndInstallCalled = false
}
