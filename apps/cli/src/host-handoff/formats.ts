/**
 * 换代双方必须一致的格式号。本模块没有运行时依赖，供父进程、Electron Main 和打包脚本单独读取。
 * @module @deepseek-ai/dsh/host-handoff/formats
 */

import type { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session/types'

/** 一个 Host 版本读写的全部交接格式；每项都是正整数，任何一项不同都不能交接工作。 */
export interface HandoffFormats {
  /** 更新控制动作和 keeper 中继消息的版本。 */
  readonly protocol: number
  /** 保留进程与后续 Host 之间的消息版本。 */
  readonly keptWork: number
  /** 暂存 Session 记录的版本。 */
  readonly parkedSessions: number
  /** 暂存记录里消息所属的 Session 格式。 */
  readonly sessionFormat: number
}

/** 本版本的交接格式；字段是纯 JSON 数据，可直接写入 IPC 消息和发布元数据。 */
export const HANDOFF_FORMATS = {
  protocol: 1,
  keptWork: 1,
  parkedSessions: 1,
  sessionFormat: 4 satisfies typeof SESSION_FORMAT_VERSION,
} as const satisfies HandoffFormats

/**
 * 比较另一版本报告的格式。缺少字段、未知字段和不同的值都视为不兼容。
 * @param candidate - 未校验的 {@link HandoffFormats}，例如来自 IPC 或发布元数据。
 * @param expected - 当前持有工作的版本使用的格式；默认是本版本。
 * @returns 不兼容的原因；兼容时为 undefined。
 */
export function incompatibleHandoff(candidate: unknown, expected: HandoffFormats = HANDOFF_FORMATS): string | undefined {
  if (typeof candidate !== 'object' || candidate === null) return 'handoff formats are missing'
  const reported = new Map<string, unknown>(Object.entries(candidate))
  for (const [name, version] of Object.entries(expected)) {
    if (reported.get(name) !== version) return `handoff format "${name}" is ${String(reported.get(name))}, expected ${String(version)}`
    reported.delete(name)
  }
  const [unknown] = reported.keys()
  return unknown === undefined ? undefined : `handoff format "${unknown}" is unknown`
}
