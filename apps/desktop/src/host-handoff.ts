/** Desktop 在授权下一代 Host 前校验的工作格式和安装包身份。 */

import { z } from 'zod'
import { incompatibleHandoff, type HandoffFormats } from '@deepseek-ai/dsh/host-handoff/formats'

const formats = z.strictObject({
  protocol: z.int().positive(), keptWork: z.int().positive(), parkedSessions: z.int().positive(), sessionFormat: z.int().positive(),
})

/** Host 的启动公告和已核验的安装包共同声明的工作格式。 */
export type DesktopHandoffFormats = HandoffFormats

/**
 * @param value - 安装记录或启动公告中的格式声明。
 * @returns 校验后的格式；旧版本或未知字段不授予交接能力。
 */
export function desktopHandoffFormats(value: unknown): DesktopHandoffFormats | undefined {
  return formats.safeParse(value).data
}

/**
 * @param current - 持有工作的 Host 声明的格式。
 * @param next - 候选安装包或候选进程的格式。
 * @returns 双方明确支持相同的全部工作格式时为真。
 */
export function compatibleDesktopHandoff(current?: DesktopHandoffFormats, next?: DesktopHandoffFormats): boolean {
  return current !== undefined && incompatibleHandoff(next, current) === undefined
}

const installer = z.object({
  version: z.string(), desktopHandoff: z.literal(1), desktopHandoffFormats: formats,
  files: z.tuple([z.object({ url: z.string(), sha512: z.string().regex(/^[A-Za-z0-9+/]{86}==$/u) })]),
})

/** 检查与下载事件中可相互核对的唯一安装包。 */
export interface DesktopInstallerHandoff {
  readonly version: string
  readonly formats: DesktopHandoffFormats
  readonly sha512: string
  readonly extension: string
}

/** 各平台的 electron-updater 实际安装的文件类型。 */
const INSTALLER_EXTENSIONS: Partial<Record<NodeJS.Platform, string>> = { darwin: '.zip', win32: '.exe', linux: '.AppImage' }

/**
 * @param info - 检查或下载完成时 electron-updater 返回的更新信息。
 * @param platform - 运行应用的平台，决定可接受的安装包类型。
 * @returns 只有当前平台的唯一安装包可据其摘要核对两次事件是否指向同一文件。
 */
export function desktopInstallerHandoff(
  info: unknown, platform: NodeJS.Platform,
): DesktopInstallerHandoff | undefined {
  const extension = INSTALLER_EXTENSIONS[platform]
  const parsed = installer.safeParse(info).data
  if (extension === undefined || parsed === undefined) return undefined
  const [file] = parsed.files
  if (!file.url.toLowerCase().endsWith(extension.toLowerCase())) return undefined
  return { version: parsed.version, formats: parsed.desktopHandoffFormats, sha512: file.sha512, extension }
}
