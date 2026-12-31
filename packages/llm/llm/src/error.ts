/**
 * LLM failure codes and helpers over the shared Harness error base. The base
 * class lives in `@deepseek-ai/dsh-error` and is re-exported here, so both
 * import paths name the same class.
 * @module @deepseek-ai/dsh-llm/error
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { httpRetryAfterMs, rateLimitResetMs } from './retry-after.ts'

export { HarnessError, httpRetryAfterMs }

/**
 * Every failure code the built-in providers and the LLM runtime raise. An entry
 * marked `retryChoice` is offered as a choice for a provider retry policy's
 * `retryableCodes`; being a choice does not make a code retried by default.
 */
export const LLM_FAILURE_CODES = {
  ABORTED: {},
  ACCOUNT_QUOTA: {},
  ACCOUNT_SIGN_IN_REQUIRED: {},
  ACCOUNT_TOKEN_INVALID: {},
  AUTH: {},
  CLIENT_UPGRADE_REQUIRED: {},
  CONTENT_REFUSED: {},
  CONTEXT_WINDOW_EXCEEDED: {},
  DISCOVERY_FAILED: {},
  DISCOVERY_UNSUPPORTED: {},
  DUPLICATE_ADAPTER: {},
  DUPLICATE_DIRECTORY: {},
  DUPLICATE_DISCOVERY: {},
  DUPLICATE_LOGIN_METHOD: {},
  EMPTY_CONTRIBUTED_KEY: {},
  EMPTY_RESPONSE: { retryChoice: true },
  FILES_API: {},
  IMAGE_OFFLOAD_REQUIRED: {},
  INVALID_ADAPTER: {},
  INVALID_CATALOG: {},
  INVALID_CONFIG: {},
  INVALID_CREDENTIAL: {},
  INVALID_DIRECTORY: {},
  INVALID_DISCOVERY: {},
  INVALID_MODEL_CONTEXT: {},
  INVALID_MODEL_INFO: {},
  INVALID_MODEL_MAX_TOKENS: {},
  INVALID_MODEL_REASONING: {},
  INVALID_PREPARED_CALL: {},
  INVALID_REPLAY_STATE: {},
  INVALID_REQUEST: {},
  INVALID_RESPONSE: {},
  // Completed tool-call arguments are invalid JSON or not an object. The attempt fails before
  // any tool runs; a new request samples fresh output. Protocol violations stay MALFORMED_RESPONSE.
  INVALID_TOOL_ARGUMENTS: { retryChoice: true },
  MALFORMED_RESPONSE: { retryChoice: true },
  MISSING_CREDENTIAL: {},
  MODEL_SWITCH_COMPACTION_FAILED: {},
  MODEL_UNSUPPORTED: {},
  NO_ADAPTER: {},
  NO_CREDENTIAL_STORE: {},
  NO_DISCOVERY: {},
  PI_AI_ERROR: {},
  QUOTA: { retryChoice: true },
  RATE_LIMIT: { retryChoice: true },
  REGISTRATION_DISPOSED: {},
  REQUEST_EXTENSION: {},
  REQUEST_HEADERS: {},
  SERVER: { retryChoice: true },
  STREAM_CLOSED: { retryChoice: true },
  TIMEOUT: { retryChoice: true },
  TRANSPORT: { retryChoice: true },
  UNKNOWN: {},
  UNKNOWN_MODEL: {},
  UNKNOWN_PI_AI_ROUTE: {},
  UNSTORABLE_PROVIDER_ID: {},
  UNSUPPORTED_CONTENT: {},
  UNSUPPORTED_OPTION: {},
  UNSUPPORTED_REASONING_EFFORT: {},
} as const satisfies Readonly<Record<string, { readonly retryChoice?: true }>>

/** A failure code from {@link LLM_FAILURE_CODES}, or an unclassified provider HTTP status. */
export type BuiltinLlmFailureCode = keyof typeof LLM_FAILURE_CODES | `HTTP_${number}`

/** The {@link LLM_FAILURE_CODES} entries marked as retry-policy choices, in definition order. */
export const RETRY_CODE_CHOICES: readonly BuiltinLlmFailureCode[] = Object.freeze(
  (Object.keys(LLM_FAILURE_CODES) as (keyof typeof LLM_FAILURE_CODES)[])
    .filter(code => 'retryChoice' in LLM_FAILURE_CODES[code]),
)

/** Canonical provider-neutral code for a model request rejected because its context window was exceeded. */
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED' satisfies BuiltinLlmFailureCode

/** Canonical provider-neutral code for an exhausted account quota or balance. */
export const QUOTA_EXCEEDED_CODE = 'QUOTA' satisfies BuiltinLlmFailureCode

/** Account-token quota that can be replenished through the first-party billing page. */
export const ACCOUNT_QUOTA_EXCEEDED_CODE = 'ACCOUNT_QUOTA' satisfies BuiltinLlmFailureCode

/**
 * Canonical provider-neutral code for a response that completed normally but
 * carried no content blocks at all. Providers occasionally emit a degenerate
 * completion (a terminal stop with zero output); adapters classify it as this
 * failure instead of yielding an empty assistant message, because an empty
 * message silently ends the turn with nothing for the user or the loop to act
 * on. The attempt produced nothing durable, so retry policy treats it as safe
 * to repeat.
 */
export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE' satisfies BuiltinLlmFailureCode

/**
 * Canonical provider-neutral code for a credential that was supplied but
 * cannot be used — malformed rather than absent. Distinct from
 * `MISSING_CREDENTIAL` because the fix differs: correct the stored value
 * rather than supply one. Deliberately outside the default retryable set —
 * a malformed credential fails identically on every attempt.
 */
export const INVALID_CREDENTIAL_CODE = 'INVALID_CREDENTIAL' satisfies BuiltinLlmFailureCode

/** Structured codes and plain phrases that explicitly name a context bound being exceeded. */
const STRUCTURED_CONTEXT_OVERFLOW = new RegExp(
  String.raw`(?:^|[^a-z0-9])context[\s_-](?:length|window)[\s_-]`
  + String.raw`(?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)(?:$|[^a-z0-9])`,
  'i',
)

/** Request-size wording that ties "too large" directly to model context capacity. */
const TOO_LARGE_FOR_CONTEXT = new RegExp(
  String.raw`\b(?:request|prompt|input|messages?)\s+(?:is\s+|are\s+)?`
  + String.raw`too\s+(?:large|long)\s+for\s+(?:(?:this|the)\s+)?`
  + String.raw`(?:model(?:'s)?\s+)?context(?:\s+window)?\b`,
  'i',
)

/** "Exceeds" wording is safe only when its object is explicitly the model context. */
const EXCEEDS_MODEL_CONTEXT = new RegExp(
  String.raw`\b(?:input|prompt|request|messages?)\b.{0,40}`
  + String.raw`\b(?:exceed(?:s|ed)?|overflows?|is\s+larger\s+than)\b.{0,40}`
  + String.raw`\b(?:the\s+)?(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b`,
  'i',
)

/**
 * Recognize the context-overflow wording used by OpenAI-compatible providers
 * and library adapters. Adapters pass all available provider code, type, and
 * message text so both thrown and in-band delivery styles share one classifier.
 * @param detail - provider error code/type/message text joined into one string.
 * @returns true when the detail identifies a request exceeding the model context window.
 */
export function isContextWindowExceededError(detail: string): boolean {
  return STRUCTURED_CONTEXT_OVERFLOW.test(detail)
    || /\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i.test(detail)
    || TOO_LARGE_FOR_CONTEXT.test(detail)
    || /\b(?:input|prompt|request)\s+(?:is\s+)?too\s+(?:long|large)\s+for\s+(?:this|the)\s+model\b/i.test(detail)
    || EXCEEDS_MODEL_CONTEXT.test(detail)
}

/**
 * 区分账户配额与请求频率限制。配额是否自动恢复取决于供应商提供的重置证据。
 * @param detail - 供应商错误代码、类型和消息拼接的文本。
 * @returns 文本明确指向配额、余额、预算或用量上限时返回 true。
 */
export function isQuotaExceededError(detail: string): boolean {
  return isBalanceError(detail)
    || /\binsufficient[\s_-]+quota\b/i.test(detail)
    || /\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b/i.test(detail)
    || /\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b/i.test(detail)
}

function isBalanceError(detail: string): boolean {
  return /\binsufficient[\s_-]+(?:balance|credits?)\b/i.test(detail)
    || /\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b/i.test(detail)
    || /\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b/i.test(detail)
    || /\b(?:insufficient_user_quota|billing_hard_limit_reached|payment_required)\b/i.test(detail)
    || /\b(?:(?:enforced_)?spend_limit_reached|credit balance is too low)\b/i.test(detail)
}

/**
 * 归一化 HTTP 429 或供应商明确报告的用量上限。余额不足或模型不符时不提供重试期限。
 * @param headers - 失败响应头。流内错误使用空响应头。
 * @param error - 供应商的 error 对象，未提供结构化字段时为错误文本。
 * @param model - 实际请求的完整模型标识；缺失时不接受模型专属冷却时间。
 * @param now - 计算剩余时间的当前 Unix 毫秒，默认取系统时间。
 * @returns 供账号切换和重试策略使用的分类与可验证的正毫秒数。
 */
export function providerRateLimit(headers: Headers, error: unknown, model?: string, now = Date.now()): {
  code: BuiltinLlmFailureCode
  providerRetryAfterMs?: number
} {
  const fields = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const detail = [fields.code, fields.type, fields.message, error].filter(value => typeof value === 'string').join(' ')
  if (fields.type === 'authentication_error' || fields.type === 'permission_error') return { code: 'AUTH' }
  const businessCode = typeof fields.code === 'number' ? String(fields.code) : fields.code
  if (typeof businessCode === 'string' && /^(?:1113|1309|1311|131[345])$/u.test(businessCode)) return { code: 'QUOTA' }
  if (fields.type === 'exceeded_current_quota_error') return { code: 'QUOTA' }
  const plan = typeof businessCode === 'string' && /^(?:1308|1310|131[6-9]|132[01])$/u.test(businessCode)
  if (isBalanceError(detail) && !plan) return { code: 'QUOTA' }
  if (isContextWindowExceededError(detail)) return { code: 'CONTEXT_WINDOW_EXCEEDED' }
  const code = plan || isQuotaExceededError(detail) ? 'QUOTA' : 'RATE_LIMIT'
  if (code !== 'QUOTA' && (fields.type === 'invalid_request_error' || fields.code === 'model_not_found')) return { code: 'INVALID_REQUEST' }
  const cooldown = fields.code === 'model_cooldown' || fields.type === 'model_cooldown'
  if ((cooldown || fields.model !== undefined) && (model === undefined || fields.model !== model)) return { code }
  const wait = rateLimitResetMs(headers, fields, code, model, now, plan)
  return wait === undefined ? { code } : { code, providerRetryAfterMs: wait }
}

/**
 * Render a thrown value with its full `cause` chain and AggregateError
 * members, so transport wrappers like undici's `TypeError: fetch failed`
 * surface the underlying failure instead of masking it. Plain structured
 * failures render their own data-backed `message`. Diagnostic-surface
 * rendering only (messages, notices, logs) — never parse the result; route on
 * {@link HarnessError.code}.
 * @param value - the caught value (`unknown` in catch clauses).
 * @returns the outermost message first, each cause appended with `: ` (skipped
 * when it repeats the wrapper message verbatim), and AggregateError members
 * bracketed and `; `-joined.
 */
export function errorChain(value: unknown): string {
  // Tracks the active recursion path (entries removed on exit), so only true
  // cycles are flagged and a diamond-shared cause still renders in full.
  const path = new Set<unknown>()
  const render = (current: unknown): string => {
    if (path.has(current)) return '<circular cause>'
    path.add(current)
    try {
      if (!(current instanceof Error)) {
        if (typeof current === 'object' && current !== null) {
          const descriptor = Object.getOwnPropertyDescriptor(current, 'message')
          if (descriptor !== undefined && 'value' in descriptor && typeof descriptor.value === 'string') {
            return descriptor.value
          }
        }
        return String(current)
      }
      const message = current.message === '' ? current.name : current.message
      const members = current instanceof AggregateError && current.errors.length > 0
        ? ` [${current.errors.map(render).join('; ')}]`
        : ''
      const causeText = current.cause === undefined || current.cause === null
        ? ''
        : render(current.cause)
      // Wrappers like `new HarnessError(String(value), code, { cause: value })`
      // repeat their cause verbatim; rendering it again would only add noise.
      const cause = causeText === '' || causeText === message ? '' : `: ${causeText}`
      return `${message}${members}${cause}`
    } catch {
      // Only hostile coercion or hostile accessors (a throwing toString /
      // Symbol.toPrimitive on a non-Error, or a throwing message/name/cause/
      // errors getter on an Error subclass): this renderer feeds UI notices
      // and logs, so nothing may escape. Inner frames catch their own throws,
      // so only the hostile node collapses, not the whole chain.
      return '<unrenderable value>'
    } finally {
      path.delete(current)
    }
  }
  return render(value)
}

/**
 * Narrow an arbitrary thrown value to a HarnessError (for `instanceof` at runtime boundaries).
 * @param value - the caught value (`unknown` in catch clauses).
 * @returns true only for real instances; duck-typed or cross-realm errors do not narrow.
 */
export function isHarnessError(value: unknown): value is HarnessError {
  return value instanceof HarnessError
}

/**
 * Canonical code for a request an image-capable route cannot send until more
 * of its images are offloaded. The failure's `offloadImages` names how many
 * more of the oldest retained occurrences must be offloaded;
 * `dsh-compaction-image-offload` records an `image/offload` selection before
 * the agent or summarizer retries with freshly derived input.
 */
export const IMAGE_OFFLOAD_REQUIRED_CODE = 'IMAGE_OFFLOAD_REQUIRED' satisfies BuiltinLlmFailureCode
