/** 仅为 Token Harbor 直连的免费模型核对本次请求所属账号的免费额度。 */
import { readQuotaJson } from './quota-json.ts'

const API = 'https://tokenharbor.ai/v1'

/**
 * 只识别供应商公布的直连地址，不按用户自定义的供应商名称判断。
 * @param baseUrl - 解析模型路由后的实际地址。
 * @param model - 包含后缀的请求模型。
 * @returns 是否直连 Token Harbor 的免费模型。
 */
export function isTokenHarborFree(baseUrl: string, model: string): boolean {
  return model.endsWith(':free') && (baseUrl === API || baseUrl === `${API}/`)
}

/**
 * 只有免费模型列在同一账号已耗尽、可恢复的免费池里时，才采用该池的重置时间。
 * @param value - 免费额度接口的 JSON 响应。
 * @param model - 本次请求的完整模型 ID。
 * @returns 未来的重置时刻（Unix 毫秒）；停用、未激活或无法确认时为空。
 */
function freeReset(value: unknown, model: string): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const data = value as Record<string, unknown>
  if (data.activated !== true || data.models_enabled !== true || data.exhausted !== true
    || (data.free_unavailable !== undefined && data.free_unavailable !== false)
    || !Array.isArray(data.models) || !data.models.includes(model)) return undefined
  const time = data.reset_at
  if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(time)) return undefined
  if (new Date(time.slice(0, 10)).getUTCDate() !== Number(time.slice(8, 10))) return undefined
  const reset = Date.parse(time)
  return reset > Date.now() ? reset : undefined
}

/**
 * 直连模型的免费额度查询沿用失败请求的授权与网络路径，拒绝重定向。
 * @param model - 直连模型的原始 ID，包含免费后缀。
 * @param input - 原请求地址或请求对象。
 * @param init - SDK 为该请求指定的参数。
 * @param send - 当前账号的传输实现。
 * @param signal - 请求取消或查询超时信号。
 * @returns 已核实的等待毫秒数；查询失败时保留原错误。
 */
export async function tokenHarborWait(
  model: string, input: Parameters<typeof fetch>[0], init: RequestInit | undefined, send: typeof fetch, signal: AbortSignal,
): Promise<number | undefined> {
  const address = input instanceof Request ? input.url : String(input)
  if (!model.endsWith(':free') || !address.startsWith(`${API}/`) || signal.aborted) return undefined
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const authorization = headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return undefined
  try {
    const response = await send('https://tokenharbor.ai/api/cli/free-tier', {
      headers: { authorization }, redirect: 'error', signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      return undefined
    }
    const reset = freeReset(await readQuotaJson(response), model)
    signal.throwIfAborted()
    if (reset === undefined) return undefined
    const wait = reset - Date.now()
    return wait > 0 ? wait : undefined
  } catch (_lookupFailed) {
    // 附加查询不能掩盖模型请求失败，也不能把鉴权诊断写入会话。
    return undefined
  }
}
