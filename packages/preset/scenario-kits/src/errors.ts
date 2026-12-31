/** 套件服务的各个模块共用的错误。 */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/**
 * 套件文档或引用不可用。
 * @param kit - 套件 id。
 * @param reason - 原因。
 * @returns `scenario-kit/invalid` 错误。
 */
export function invalid(kit: string, reason: string): RemoteError<'scenario-kit/invalid'> {
  return new RemoteError('scenario-kit/invalid', `scenario kit "${kit}" is unusable: ${reason}`, { kit, reason })
}

/**
 * 套件不能在这里修改。
 * @param kit - 套件 id。
 * @param message - 完整的说明。
 * @param cause - 底层错误。
 * @returns `scenario-kit/read-only` 错误。
 */
export function readOnly(kit: string, message: string, cause?: unknown): RemoteError<'scenario-kit/read-only'> {
  return new RemoteError('scenario-kit/read-only', message, { kit }, cause === undefined ? undefined : { cause })
}

/**
 * 读出一个未知错误的说明。
 * @param error - 捕获到的值。
 * @returns 错误消息，或该值的文本。
 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
