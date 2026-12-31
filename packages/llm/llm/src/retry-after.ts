/** HTTP 重试指示与已耗尽的供应商限额窗口。 */

function decimal(value: unknown): number {
  if (typeof value === 'number') return value
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : NaN
}

function delay(ms: number): number | undefined {
  return ms > 0 && Number.isSafeInteger(Math.ceil(ms)) ? Math.ceil(ms) : undefined
}

/**
 * 解析 HTTP 错误响应的重试间隔，不判断该请求是否可以重试。
 * @param headers - 本次失败的响应头。
 * @param now - 计算 HTTP 日期间隔的当前 Unix 毫秒，默认取系统时间。
 * @returns 正毫秒数；响应未指定有效的未来时间时返回 undefined。
 */
export function httpRetryAfterMs(headers: Headers, now = Date.now()): number | undefined {
  const ms = headers.get('retry-after-ms') ?? headers.get('x-ms-retry-after-ms') ?? headers.get('llm_provider-retry-after-ms')
  return retryDelay(ms, headers.get('retry-after') ?? headers.get('llm_provider-retry-after'), now)
}

function retryDelay(milliseconds: unknown, retry: unknown, now: number): number | undefined {
  const ms = decimal(milliseconds)
  if (Number.isFinite(ms)) return delay(ms)
  const seconds = decimal(retry)
  if (Number.isFinite(seconds)) return delay(seconds * 1000)
  if (typeof retry !== 'string') return undefined
  const date = new Date(retry)
  return date.toUTCString() === retry ? delay(date.getTime() - now) : undefined
}

function unixDelay(value: unknown, now: number): number | undefined {
  const seconds = decimal(value)
  // 限定四位年份，避免把误传的毫秒时间戳解释成秒。
  return seconds < 253_402_300_800 ? delay(seconds * 1000 - now) : undefined
}

function timestampDelay(value: string | null, now: number): number | undefined {
  if (value === null) return undefined
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/iu.test(value)) return undefined
  const time = Date.parse(value)
  // Date.parse 会把不存在的日期顺延到下个月。
  if (!Number.isFinite(time) || new Date(value.slice(0, 10)).getUTCDate() !== Number(value.slice(8, 10))) return undefined
  return delay(time - now)
}

function duration(value: string | null): number | undefined {
  if (value === null) return undefined
  const parts = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/u.exec(value)
  if (!parts) return undefined
  const [, days = 0, hours = 0, minutes = 0, seconds = 0, ms = 0] = parts
  return delay((((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(ms))
}

function codexWindow(headers: Headers, now: number): number | undefined {
  const active = headers.get('x-codex-active-limit')?.trim().toLowerCase().replaceAll('_', '-') || 'codex'
  if (!/^[a-z0-9-]+$/u.test(active)) return undefined
  let wait = 0
  for (const window of ['primary', 'secondary', '5h', 'weekly']) {
    const name = `x-${active}-${window}`
    if (decimal(headers.get(`${name}-used-percent`)) !== 100) continue
    const reset = unixDelay(headers.get(`${name}-reset-at`), now) ?? delay(decimal(headers.get(`${name}-reset-after-seconds`)) * 1000)
    wait = Math.max(wait, reset ?? 0)
  }
  return delay(wait)
}

function epochDelay(value: unknown, now: number): number {
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string') return 0
  if (/^\d{10}$/u.test(text)) return delay(Number(text) * 1000 - now) ?? 0
  if (/^\d{13}$/u.test(text)) return delay(Number(text) - now) ?? 0
  return 0
}

function exhaustedWindow(headers: Headers, now: number): number | undefined {
  const remaining = headers.get('x-ratelimit-remaining')
  let wait = remaining === null || decimal(remaining) === 0 ? epochDelay(headers.get('x-ratelimit-reset'), now) : 0
  for (const unit of ['requests', 'tokens']) {
    if (decimal(headers.get(`x-ratelimit-remaining-${unit}`)) !== 0) continue
    wait = Math.max(wait, duration(headers.get(`x-ratelimit-reset-${unit}`)) ?? 0)
  }
  for (const unit of ['requests', 'tokens', 'input-tokens', 'output-tokens']) {
    const name = `anthropic-ratelimit-${unit}`
    if (decimal(headers.get(`${name}-remaining`)) !== 0) continue
    wait = Math.max(wait, timestampDelay(headers.get(`${name}-reset`), now) ?? 0)
  }
  return delay(wait)
}

function forwardedRetry(headers: unknown, now: number) {
  if (typeof headers !== 'object' || headers === null) return {}
  let ms: unknown
  let retry: unknown
  let reset: unknown
  let remaining: unknown
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'x-should-retry' && (value === false || (typeof value === 'string' && value.toLowerCase() === 'false'))) return { refused: true }
    if (key.toLowerCase() === 'retry-after-ms') ms = value
    if (key.toLowerCase() === 'retry-after') retry = value
    if (key.toLowerCase() === 'x-ratelimit-reset') reset = value
    if (key.toLowerCase() === 'x-ratelimit-remaining') remaining = value
  }
  return { wait: retryDelay(ms, retry, now), reset: decimal(remaining) === 0 ? delay(epochDelay(reset, now)) : undefined }
}

/**
 * 读取明确的限速证据。普通配额拒绝需要重置时间，不能仅凭通用退避间隔判断会自动恢复。
 * @param headers - 本次响应头。
 * @param error - 已解包的供应商错误字段。
 * @param code - 限速或配额分类。
 * @param model - 完整模型标识，缺失时忽略模型专属重置。
 * @param now - 解析绝对时间用的当前 Unix 毫秒。
 * @param plan - 是否为智谱套餐用量上限，不能使用付费超额部分时仍可等套餐刷新。
 * @returns 距重置的正毫秒数；没有有效证据时返回 undefined。
 */
export function rateLimitResetMs(
  headers: Headers, error: Record<string, unknown>, code: 'RATE_LIMIT' | 'QUOTA', model: string | undefined, now: number, plan: boolean,
): number | undefined {
  const magpie = unixDelay(headers.get('x-magpie-resets-at'), now) ?? timestampDelay(headers.get('x-magpie-limit-reset'), now)
  if (magpie !== undefined) return magpie
  const usage = error.code === 'usage_limit_reached' || error.type === 'usage_limit_reached'
  const forwarded = forwardedRetry(error.headers, now)
  if (!usage && (headers.get('x-should-retry')?.toLowerCase() === 'false' || forwarded.refused)) return undefined
  if (error.code === 'model_cooldown' || error.type === 'model_cooldown') {
    return delay(decimal(error.reset_seconds) * 1000) ?? httpRetryAfterMs(headers, now)
  }
  if (plan) {
    const message = typeof error.message === 'string' ? error.message : ''
    const date = /(?:限额将在|(?:will reset|resets) at)\s*`?([^`\s]+?)`?\s*(?:重置)?[.。]?$/iu.exec(message)?.[1]
    return timestampDelay(date ?? null, now) ?? httpRetryAfterMs(headers, now)
  }
  if (error.type === 'rate_limit_reached_error') {
    const reset = error.reset_time ?? error.resetTime ?? error.reset_at ?? error.resetAt
    if (typeof reset === 'string') return httpRetryAfterMs(headers, now) ?? timestampDelay(reset, now)
  }
  if (typeof error.metadata === 'object' && error.metadata !== null) {
    const metadata = error.metadata as Record<string, unknown>
    const nested = forwardedRetry(metadata.headers, now)
    if (nested.refused || (metadata.model !== undefined && metadata.model !== model)) return undefined
    if (metadata.limit_source === 'openrouter_guardrail_rate_limit') {
      if (metadata.retry_after_seconds === null) return undefined
      return httpRetryAfterMs(headers, now) ?? delay(decimal(metadata.retry_after_seconds) * 1000) ?? nested.wait
    }
    if (code === 'RATE_LIMIT' && (nested.wait !== undefined || nested.reset !== undefined)) {
      return httpRetryAfterMs(headers, now) ?? forwarded.wait ?? nested.wait ?? nested.reset
    }
  }
  if (usage) {
    const body = unixDelay(error.resets_at, now) ?? delay(decimal(error.resets_in_seconds) * 1000)
    if (body !== undefined) return body
  }
  if (usage || code === 'RATE_LIMIT') {
    const retry = httpRetryAfterMs(headers, now) ?? forwarded.wait
    if (retry !== undefined) return retry
  }
  return codexWindow(headers, now) ?? exhaustedWindow(headers, now)
}
