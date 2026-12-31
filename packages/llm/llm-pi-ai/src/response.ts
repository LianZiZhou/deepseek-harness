/** pi-ai 的 HTTP 响应与流内用量错误，只保留本次调用的重试依据。 */

import { httpRetryAfterMs, providerRateLimit } from '@deepseek-ai/dsh-llm'
import { readQuotaJson } from './quota-json.ts'
import { tokenHarborWait, isTokenHarborFree } from './token-harbor.ts'
import type { Api, ProviderResponse, SimpleStreamOptions } from '@earendil-works/pi-ai'

/** WebSocket 错误没有 HTTP 状态；Codex 将结构化用量错误改写为取整后的分钟数。 */
export interface PiResponse {
  status?: number
  headers: ProviderResponse['headers']
  limit?: ReturnType<typeof providerRateLimit>
}

function unpack(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  if ('error' in value) return value.error
  if ('response' in value && typeof value.response === 'object' && value.response !== null && 'error' in value.response) return value.response.error
  return value
}

/**
 * 只读取 SDK 返回的完整 429 JSON 对象，不在说明文字中查找时间或嵌套的上游错误。
 * @param message - 已确认 HTTP 429 的 pi-ai 错误。
 * @returns 解包的错误对象；没有完整 JSON 时只保留原有文字分类。
 */
export function piLimitError(message: string): unknown {
  const body = message.replace(/^[^\r\n]+ API error \(429\):\s*/u, '').replace(/^429:?\s+/u, '')
  if (!body.startsWith('{')) return message
  try {
    return unpack(JSON.parse(body))
  } catch (_invalidJson) {
    return message
  }
}

/**
 * 为一次模型请求记录最后一次响应。Codex 的 HTTP 钩子只有状态和响应头，正文须在 SDK 改写前解析。
 * @param route - 实际模型的协议、标识和服务地址。
 * @param signal - 本次模型请求的取消信号。
 * @param queryTimeoutMs - 核对直连免费额度时使用的毫秒上限。
 * @param request - 账号选定的请求实现，未指定时与 SDK 一样使用全局 fetch。
 * @returns 本次调用的 SDK 选项及最终响应读取器。
 */
export function observeResponses(
  route: { api: Api; id: string; baseUrl: string }, signal: AbortSignal, queryTimeoutMs: number, request = globalThis.fetch,
): {
  options: Pick<SimpleStreamOptions, 'onResponse' | 'onProviderStreamEvent' | 'fetch'>
  lastResponse: () => PiResponse | undefined
} {
  const { api, id: model } = route
  let last: PiResponse | undefined
  let pending: PiResponse['limit']
  const options: Pick<SimpleStreamOptions, 'onResponse' | 'onProviderStreamEvent' | 'fetch'> = {
    onResponse(response) {
      last = pending === undefined ? response : { ...response, limit: pending }
      pending = undefined
    },
  }
  const codex = api === 'openai-codex-responses'
  const free = isTokenHarborFree(route.baseUrl, model) && (api === 'openai-completions' || api === 'openai-responses')
  if (codex || free) {
    options.fetch = async (input, init) => {
      pending = undefined
      const response = await request(input, init)
      if (codex && response.status === 429) {
        pending = providerRateLimit(response.headers, unpack(await readQuotaJson(response.clone())), model)
      } else if (free && (response.status === 402 || response.status === 429)
        && response.headers.get('x-should-retry')?.toLowerCase() !== 'false' && httpRetryAfterMs(response.headers) === undefined) {
        const error = unpack(await readQuotaJson(response.clone()))
        if (typeof error !== 'object' || error === null) return response
        const fields = error as Record<string, unknown>
        if (fields.model !== undefined && fields.model !== model) return response
        const kind = fields.code ?? fields.type
        if (kind !== 'insufficient_quota' && kind !== 'free_tier_exhausted' && kind !== 'quota_exceeded'
          && !(response.status === 429 && (kind === 'rate_limit_error' || kind === 'rate_limit_exceeded'))) return response
        const lookup = AbortSignal.any([signal, AbortSignal.timeout(queryTimeoutMs)])
        const wait = await tokenHarborWait(model, input, init, request, lookup)
        if (wait !== undefined) pending = { code: 'QUOTA', providerRetryAfterMs: wait }
      }
      return response
    }
  }
  if (codex) {
    options.onProviderStreamEvent = (event) => {
      if (typeof event !== 'object' || event === null || !('type' in event)) return
      if (event.type !== 'error' && event.type !== 'response.failed') return
      const error = unpack(event.type === 'response.failed' && 'response' in event ? event.response : event)
      if (typeof error !== 'object' || error === null) return
      if (!('code' in error && error.code === 'usage_limit_reached') && !('type' in error && error.type === 'usage_limit_reached')) return
      last = { headers: {}, ...last, limit: providerRateLimit(new Headers(), error, model) }
    }
  }
  return { options, lastResponse: () => last }
}
