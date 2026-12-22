/**
 * Capture an immutable profile and Models snapshot before awaiting credentials. Lazy streams resolve
 * providers on first consumption, so mutating that collection could switch routes mid-step. Share sign-in
 * state across snapshots and give explicit credential references priority.
 * @see [Understand the implementation](../README.md#understand-the-implementation)
 * @module dsh-llm-pi-ai/adapter
 */

import type {
  Api,
  AuthContext,
  CredentialStore,
  Model,
  Models,
  ModelThinkingLevel,
  MutableModels,
  ProviderResponse,
  SimpleStreamOptions,
  ThinkingLevel,
} from '@earendil-works/pi-ai'
import { estimateTextAndImageContentTokens } from '@earendil-works/pi-ai/utils/estimate'
import {
  attributionHeaders,
  contentHasImage,
  LlmAdapter,
  LlmError,
  MAIN_ACCOUNT,
  offloadedImageText,
  ProviderAccountPool,
  requestImageHandleText,
  streamAcrossAccounts,
  textOnlyImageText,
} from '@deepseek-ai/dsh-llm'
import type {
  AccountTransport,
  GenerateOptions,
  ImageAttachmentAccess,
  LlmAccountStatus,
  LlmImageRequestPricing,
  LlmModelBadge,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ReasoningEffortId as ReasoningEffortIdType,
  ResolvedProviderAccount,
  ResolvedRetryPolicy,
  StreamChunk,
  ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { runWithFetch } from '@deepseek-ai/dsh-http-proxy'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import { requestImageTarget, toPiContext } from './context.ts'
import { resolveImageRequestBudget } from './image-policy.ts'
import { conversationUpdates, createModels, getSupportedThinkingLevels } from './models.ts'
import { toStreamChunks } from './stream.ts'
import { bindThinkingToPrefix } from './prefix-binding.ts'
import type { PrefixDigests } from './prefix-binding.ts'
import { promptCacheRequest, writeCacheLifetime } from './prompt-cache.ts'
import type { PromptCacheRequest } from './prompt-cache.ts'
import { proxyOptions } from './proxy.ts'
import { replayableBy } from './replay.ts'
import type { PiAiPayloadContext, PiAiRequestHeaderContext } from './types.ts'

/** Marks a model that models.dev lists and the installed pi-ai catalog does not; the site's name is the same in every language. */
const MODELS_DEV_BADGE: LlmModelBadge = { text: 'models.dev', tone: 'neutral' }

/**
 * Initially active declaration added to an Anthropic request whose projected
 * tools are all deferred, because Anthropic rejects a tool list without one.
 */
const ANTHROPIC_TOOL_UPDATE_PLACEHOLDER: ToolSchema = {
  name: 'DeferredToolPlaceholder',
  description: 'Reserved placeholder that keeps deferred tool loading active; never call this tool.',
  parameters: { type: 'object', properties: {} },
}

/** One resolution's frozen view: the profiles and the collection built from them. */
interface PiAiSnapshot {
  /** The resolved profiles this collection was built from, used as its identity. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Providers for exactly those profiles; never mutated once published. */
  models: Models
  /** Collections that authenticate with the sign-in of one additional account, created when a request first needs one. */
  accountModels: Map<string, Models>
}

/** Constructor options for {@link PiAiAdapter}: the two resolution hooks the plugin owns. */
export interface PiAiAdapterOptions {
  /** Current validated profiles by provider route; called once per operation. */
  profiles: () => ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /**
   * Resolve the API key of one account of an already-resolved profile; called once
   * per account a stream call tries and frozen for that attempt, and by `listModels`,
   * which offers no models while it throws `MISSING_CREDENTIAL` for every account. `undefined` defers to the route's own
   * pi-ai auth, which for an installed catalog route is its provider-native
   * ambient discovery; the plugin allows that only for a profile naming no
   * credential at all, because a named reference that misses throws `LlmError`
   * `MISSING_CREDENTIAL` rather than falling back.
   */
  resolveApiKey: (provider: string, credential: Pick<ResolvedProviderAccount, 'apiKeyEnv'>) => Promise<string | undefined>
  /**
   * How every collection this adapter builds resolves auth the request-level
   * `apiKey` override does not cover. Required rather than optional: a
   * collection built without them gets pi-ai's in-memory default store, which
   * is empty at every boot and discarded on every configuration change, so a
   * route whose only method is a login would report itself unconfigured on
   * every request no matter how often the human signed in.
   */
  auth: PiAiAuthInjection
  /** The same injectables over the sign-ins stored for one additional account; omission serves only API-key accounts. */
  accountAuth?: (account: string) => PiAiAuthInjection
  /** Open the connection of an account that names a proxy; omission sends every request with the process-wide settings. */
  accountTransport?: (account: ResolvedProviderAccount) => Promise<AccountTransport | undefined>
  /** Observe an account of a provider starting or stopping to rest. */
  onAccountsChanged?: (provider: string) => void
  /**
   * Synchronously prepare this call's headers before SDK dispatch. The input
   * contains a fresh copy of profile headers; attribution is enforced afterward.
   * Omission preserves profile headers. Throws fail the call with REQUEST_HEADERS
   * before inference I/O. Do not retain or mutate headers after returning.
   * Non-TypeError messages become public diagnostics and must exclude secrets;
   * TypeError details and non-Error values are replaced with safe guidance.
   * @param request - immutable routing metadata from the prepared call.
   * @param headers - request-owned headers initialized from the profile.
   * @returns headers to pass to pi-ai after applying Harness attribution.
   */
  prepareHeaders?: (request: PiAiRequestHeaderContext, headers: Headers) => Headers
  /**
   * Inspect or replace the provider payload pi-ai built for one inference
   * attempt, after pi-ai's own conversion and before the request is sent; pi-ai
   * awaits the result. Omission sends pi-ai's payload unchanged. A thrown
   * `LlmError` fails the call with its own code; any other failure fails it
   * with REQUEST_EXTENSION. Messages are user-visible and must exclude secrets.
   * @param request - immutable routing metadata from the prepared call, plus the model's wire API.
   * @param payload - pi-ai's request-owned payload for that wire API.
   * @returns the payload to send.
   */
  preparePayload?: (request: PiAiPayloadContext, payload: unknown) => Promise<unknown>
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments?: () => AttachmentStore | undefined
  /** Bridge one attachment reference into the current model-tool execution world. */
  resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
  /**
   * Observe one assistant history message degrading to provider-neutral
   * conversion because its stored replay state is unusable by this build.
   */
  onReplayDegrade?: (detail: { provider: string; model: string; reason: string }) => void
  /**
   * Observe one request that sent replayed assistant messages without their
   * signed Anthropic thinking because the request prefix changed or was never
   * recorded. Stale messages stay omitted, so later requests of the
   * conversation report them again.
   */
  onThinkingOmitted?: (detail: { provider: string; model: string; count: number }) => void
}

/** The two auth injectables a pi-ai collection is built with. */
export interface PiAiAuthInjection {
  /** Durable storage for credentials pi-ai itself writes: logins, and the refreshes it runs under its own lock. */
  credentials: CredentialStore
  /** Ambient lookups a provider performs while resolving its own auth. */
  authContext: AuthContext
}

/** Copy profile stream knobs into pi-ai's common option vocabulary. */
function profileOptions(
  profile: ResolvedPiAiProviderProfile,
  reasoning: ModelThinkingLevel | undefined,
  apiKey: string | undefined,
  promptCache: PromptCacheRequest,
): SimpleStreamOptions {
  const enabledReasoning: ThinkingLevel | undefined = reasoning === 'off' ? undefined : reasoning
  return {
    ...apiKey === undefined ? {} : { apiKey },
    ...enabledReasoning === undefined ? {} : { reasoning: enabledReasoning },
    ...profile.thinkingBudgets === undefined ? {} : { thinkingBudgets: profile.thinkingBudgets },
    ...promptCache.cacheRetention === undefined ? {} : { cacheRetention: promptCache.cacheRetention },
    ...profile.transport === undefined ? {} : { transport: profile.transport },
    ...profile.timeoutMs === undefined ? {} : { timeoutMs: profile.timeoutMs },
    ...profile.websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs: profile.websocketConnectTimeoutMs },
    // The agent recovery layer owns visible attempts; one adapter call is one SDK attempt.
    maxRetries: 0,
  }
}

/**
 * The profile default this exact model can actually take, for DESCRIBING it.
 * A configured level the model does not support yields none rather than
 * throwing: `resolveModel` builds the model catalog, and a catalog that fails
 * takes its whole provider out of every picker — so one mis-set profile field
 * would hide every model on the route, including the ones that support the
 * level. The request path still refuses, which is where a bad configuration
 * belongs: describing what a model can do must not fail because a deployment
 * asked it for something it cannot.
 * @param model - the resolved model descriptor.
 * @param effort - the profile's configured level.
 * @returns the level when this model supports it, otherwise undefined.
 */
function describableReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel,
): ModelThinkingLevel | undefined {
  return getSupportedThinkingLevels(model).some(level => level === effort)
    ? effort as ModelThinkingLevel
    : undefined
}

/**
 * The level a request that names no effort runs at, when the profile
 * configures none. pi-ai has no level for "the provider's own default": it
 * treats a request without an effort as `off`, and each protocol decides what
 * that sends, as the profile's `reasoningEfforts` field documents. A model
 * without `off` has no such level to report and so has no default.
 * @param model - the resolved model descriptor.
 * @returns `off` when this model supports it, otherwise undefined.
 */
function impliedReasoningLevel(model: Model<Api>): ModelThinkingLevel | undefined {
  return getSupportedThinkingLevels(model).find(level => level === 'off')
}

/** Validate an explicit Harness/profile effort without invoking pi-ai's clamp. */
function resolveReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  const supported = getSupportedThinkingLevels(model)
  if (supported.some(level => level === effort)) return effort as ModelThinkingLevel
  throw new LlmError(
    `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/**
 * Selectable reasoning efforts for one model, or nothing at all.
 *
 * A model that carries no reasoning metadata — every hand-declared one, and
 * every catalog model pi-ai marks as non-reasoning — is reported by pi-ai as
 * supporting the single level `off`. Passing that through would offer a control
 * that cannot do what it says: `off` is translated to *omitting* the reasoning
 * option, which for such a model is byte-for-byte the same request as naming no
 * effort — so a provider whose own default is to think would keep thinking with
 * `off` selected. Omitting `reasoning` entirely is the seam's way of saying the
 * capability is unavailable, which leaves the surface offering only the
 * provider's default.
 * @param model - the resolved model descriptor.
 * @param defaultLevel - the profile's configured effort, or the level a request that names none runs at.
 * @returns the `reasoning` field, or an empty object when none can be offered.
 */
function reasoningInfo(
  model: Model<Api>,
  defaultLevel: ModelThinkingLevel | undefined,
): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  if (!model.reasoning) return {}
  const levels = getSupportedThinkingLevels(model)
  return {
    reasoning: {
      efforts: levels.map(level => ({
        id: brandString<ReasoningEffortIdType>(level),
        name: `${level.charAt(0).toUpperCase()}${level.slice(1)}`,
      })),
      ...defaultLevel === undefined ? {} : { defaultEffort: brandString<ReasoningEffortIdType>(defaultLevel) },
    },
  }
}

/** Native header TypeErrors can echo credentials; other plugin errors own their public message. */
function requestHeaderDiagnostic(error: unknown): string {
  if (error instanceof TypeError) {
    return 'TypeError during header preparation; check the contributing plugin\'s header names, values, and configuration'
  }
  return error instanceof Error
    ? error.message
    : 'the contributing plugin threw a non-Error value; throw an Error with a safe diagnostic'
}

/** Routing metadata shared by header and payload contributors. */
function requestContext(options: GenerateOptions<string>, baseURL: string): PiAiRequestHeaderContext {
  return {
    provider: options.provider,
    model: options.model,
    baseURL,
    ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
    ...options.purpose === undefined ? {} : { purpose: options.purpose },
  }
}

/** Payload contributor failure messages, with the same secret-safe substitutions as header failures. */
function requestPayloadDiagnostic(error: unknown): string {
  if (error instanceof TypeError) {
    return 'TypeError during payload preparation; check the contributing plugin\'s configuration'
  }
  return error instanceof Error
    ? error.message
    : 'the contributing plugin threw a non-Error value; throw an Error with a safe diagnostic'
}

/**
 * Bind the configured cache lifetime and the payload contributors, in that
 * order, to pi-ai's `onPayload`. pi-ai reports a throwing
 * hook as an in-stream error message, so the coded failure is kept in
 * `failure.error` for the adapter to throw in place of that error.
 */
function payloadHook(
  options: GenerateOptions<string>,
  model: Model<Api>,
  cacheLifetime: string | undefined,
  prepare: PiAiAdapterOptions['preparePayload'],
  failure: { error?: LlmError },
): Pick<SimpleStreamOptions, 'onPayload'> {
  if (prepare === undefined && cacheLifetime === undefined) return {}
  const request: PiAiPayloadContext = Object.freeze({ ...requestContext(options, model.baseUrl), api: model.api })
  return {
    onPayload: async (payload) => {
      if (cacheLifetime !== undefined) writeCacheLifetime(payload, cacheLifetime)
      if (prepare === undefined) return payload
      try {
        return await prepare(request, payload)
      } catch (error) {
        failure.error = error instanceof LlmError ? error : new LlmError(
          `pi-ai request payload preparation failed for provider "${options.provider}": ${requestPayloadDiagnostic(error)}`,
          'REQUEST_EXTENSION', { cause: error },
        )
        throw failure.error
      }
    },
  }
}

/** Prepare request-owned headers without allowing contributors to replace attribution. */
function requestHeaders(
  configured: Readonly<Record<string, string>> | undefined,
  options: GenerateOptions<string>,
  baseURL: string,
  prepare: PiAiAdapterOptions['prepareHeaders'],
): Record<string, string> {
  try {
    const initial = new Headers()
    // Profile aliases overwrite case-insensitively; the Headers constructor appends them.
    for (const [name, value] of Object.entries(configured ?? {})) initial.set(name, value)
    const request: PiAiRequestHeaderContext = Object.freeze(requestContext(options, baseURL))
    const headers = prepare === undefined ? initial : prepare(request, initial)
    for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)
    return Object.fromEntries(headers)
  } catch (error) {
    throw new LlmError(
      `pi-ai request header preparation failed for provider "${options.provider}": ${requestHeaderDiagnostic(error)}`,
      'REQUEST_HEADERS', { cause: error },
    )
  }
}

/**
 * pi-ai-backed multi-provider adapter. Each operation reads the current
 * profiles, so a configuration change reaches the next request without a
 * restart; model descriptors come from the collection those profiles built.
 */
export class PiAiAdapter extends LlmAdapter {
  private snapshot: PiAiSnapshot | undefined
  /** Which accounts are resting; it outlives snapshots so a settings change does not retry a refused account. */
  readonly accounts: ProviderAccountPool

  constructor(private readonly config: PiAiAdapterOptions) {
    super()
    this.accounts = new ProviderAccountPool(config.onAccountsChanged)
  }

  override accountStatuses(provider: string): readonly LlmAccountStatus[] {
    const profile = this.current().profiles.get(provider)
    return profile === undefined ? [] : this.accounts.statuses(provider, profile.accounts)
  }

  override imageRequestPricing(provider: string, model: string): LlmImageRequestPricing | undefined {
    const snapshot = this.current()
    const selected = snapshot.models.getModel(provider, model)
    if (selected === undefined) return undefined
    if (!selected.input.includes('image')) {
      return { priceImages: images => images.map(({ attachment }) => ({ visualTokens: 0, text: textOnlyImageText(attachment) })) }
    }
    const budget = resolveImageRequestBudget(selected, this.profileOf(snapshot, provider))
    // pi-ai counts image occurrences independently of their encoded bytes.
    const visualTokens = estimateTextAndImageContentTokens([{ type: 'image', mimeType: 'image/png', data: '' }])
    return {
      priceImages: (images) => {
        const attachments = this.config.resolveAttachments?.()
        return images.map(({ attachment, offloaded }) => {
          const access = attachments === undefined ? undefined : this.config.resolveImageAccess?.(attachments, attachment)
          if (offloaded) return { visualTokens: 0, text: offloadedImageText(attachment, access) }
          const target = requestImageTarget(attachment, budget)
          return { visualTokens, text: requestImageHandleText(attachment, target, access) }
        })
      },
    }
  }

  override imageRequestTarget(provider: string, model: string, image: ImageAttachmentRef) {
    const snapshot = this.current()
    const selected = this.modelOf(snapshot, provider, model)
    const profile = this.profileOf(snapshot, provider)
    return requestImageTarget(image, resolveImageRequestBudget(selected, profile))
  }

  /**
   * The snapshot for the current profiles. Resolution memoizes its result, so
   * an unchanged configuration is recognized by identity; a changed one gets a
   * brand-new collection, leaving any snapshot an operation already captured
   * untouched for as long as that operation holds it.
   */
  private current(): PiAiSnapshot {
    const profiles = this.config.profiles()
    if (this.snapshot?.profiles === profiles) return this.snapshot
    const models: MutableModels = createModels(this.config.auth)
    for (const profile of profiles.values()) {
      if (profile.piProvider !== undefined) models.setProvider(profile.piProvider)
    }
    this.snapshot = { profiles, models, accountModels: new Map() }
    return this.snapshot
  }

  /** The collection whose stored sign-ins belong to one account. */
  private modelsOf(snapshot: PiAiSnapshot, profile: ResolvedPiAiProviderProfile, account: ResolvedProviderAccount): Models {
    const auth = account.id === MAIN_ACCOUNT || account.apiKeyEnv !== undefined ? undefined : this.config.accountAuth?.(account.id)
    if (auth === undefined || profile.piProvider === undefined) return snapshot.models
    const key = `${profile.provider} ${account.id}`
    const existing = snapshot.accountModels.get(key)
    if (existing !== undefined) return existing
    const models = createModels(auth)
    models.setProvider(profile.piProvider)
    snapshot.accountModels.set(key, models)
    return models
  }

  /** Whether an additional account that names no API key has a stored sign-in. The provider's own account may use ambient credentials. */
  private async signedIn(provider: string, account: ResolvedProviderAccount): Promise<boolean> {
    if (account.id === MAIN_ACCOUNT || account.apiKeyEnv !== undefined) return true
    return await this.config.accountAuth?.(account.id).credentials.read(provider) !== undefined
  }

  /**
   * Check a sign-in before the request, so an account that is signed out or whose sign-in expired fails with a code
   * that lets the next account answer. A token refresh runs here, through the account's proxy. A provider with one
   * account and no proxy skips the check: pi-ai resolves the same sign-in while it sends the request.
   */
  private async checkSignIn(
    models: Models, model: Model<Api>, account: ResolvedProviderAccount, transport: AccountTransport | undefined, signal: AbortSignal,
  ): Promise<void> {
    const missing = (): LlmError => new LlmError(
      `pi-ai provider "${model.provider}" account "${account.id}" is not signed in and names no API key`, 'MISSING_CREDENTIAL',
    )
    if (!await this.signedIn(model.provider, account)) throw missing()
    const resolve = () => models.getAuth(model, { signal })
    let auth: Awaited<ReturnType<typeof resolve>>
    try {
      auth = transport === undefined ? await resolve() : await runWithFetch(transport.fetch, resolve)
    } catch (error) {
      if (signal.aborted) throw error
      throw new LlmError(
        `pi-ai provider "${model.provider}" account "${account.id}" could not use its stored sign-in; sign in again`,
        'AUTH', { cause: error },
      )
    }
    if (auth === undefined) throw missing()
  }

  /** The profile for one route within one snapshot, or the not-owned failure. */
  private profileOf(snapshot: PiAiSnapshot, provider: string): ResolvedPiAiProviderProfile {
    const profile = snapshot.profiles.get(provider)
    if (profile === undefined) {
      throw new LlmError(`pi-ai adapter does not own provider "${provider}"`, 'NO_ADAPTER')
    }
    return profile
  }

  /** The configured descriptor for one exact route/model pair within one snapshot. */
  private modelOf(snapshot: PiAiSnapshot, provider: string, model: string): Model<Api> {
    const profile = this.profileOf(snapshot, provider)
    const failure = profile.modelErrors.get(model)
      ?? (profile.piProvider === undefined ? profile.catalogError : undefined)
    if (failure !== undefined) throw new LlmError(failure, 'INVALID_CONFIG')
    const resolved = snapshot.models.getModel(provider, model)
    if (resolved === undefined) {
      throw new LlmError(`pi-ai provider "${provider}" has no configured model "${model}"`, 'UNKNOWN_MODEL')
    }
    return resolved
  }

  override providerInfo(provider: string): LlmProviderInfo {
    // The configured name, not the route key: `displayName` exists so a
    // deployment can label a route, and a label only the configuration surface
    // reads would leave every selector showing the raw key.
    return { id: provider, name: this.current().profiles.get(provider)?.displayName ?? provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return this.current().profiles.get(provider)?.retryPolicy
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve().then(async () => {
      const snapshot = this.current()
      const profile = this.profileOf(snapshot, provider)
      if (!await this.hasCredential(provider, profile)) return []
      return snapshot.models.getModels(provider).map(model => ({
        provider,
        id: model.id,
        name: model.name,
        inputModalities: [...model.input],
        ...profile.syncedModels.has(model.id) ? { badge: MODELS_DEV_BADGE } : {},
      }))
    })
  }

  /**
   * Whether an enabled account can serve a request. A route without one offers no models until a key is stored.
   * @throws LlmError of the first unusable key when no account has a usable one.
   */
  private async hasCredential(provider: string, profile: ResolvedPiAiProviderProfile): Promise<boolean> {
    let unusable: Error | undefined
    for (const account of profile.accounts.accounts) {
      if (account.disabled) continue
      try {
        await this.config.resolveApiKey(provider, account)
        if (await this.signedIn(provider, account)) return true
      } catch (error) {
        if (!(error instanceof Error)) throw error
        if (!(error instanceof LlmError && error.code === 'MISSING_CREDENTIAL')) unusable ??= error
      }
    }
    if (unusable !== undefined) throw unusable
    return false
  }

  override resolveModel(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return Promise.resolve().then(() => {
      const snapshot = this.current()
      return this.modelInfo(snapshot, provider, model)
    })
  }

  private modelInfo(snapshot: PiAiSnapshot, provider: string, model: string): LlmResolvedModelInfo {
    const profile = this.profileOf(snapshot, provider)
    const resolvedModel = this.modelOf(snapshot, provider, model)
    // A configured level this model cannot take describes as no default, so
    // the request path still refuses it instead of running at `off`.
    const defaultLevel = profile.reasoning === undefined
      ? impliedReasoningLevel(resolvedModel)
      : describableReasoningLevel(resolvedModel, profile.reasoning)
    // Only a cap the deployment configured is a request default; the
    // catalog's `maxTokens` sizes the model and stops there.
    const configuredMaxTokens = profile.configuredMaxTokens.get(model)
    return {
      provider,
      id: model,
      name: resolvedModel.name,
      inputModalities: [...resolvedModel.input],
      context: { contextWindow: resolvedModel.contextWindow },
      ...configuredMaxTokens === undefined ? {} : { defaultMaxTokens: configuredMaxTokens },
      ...reasoningInfo(resolvedModel, defaultLevel),
      ...conversationUpdates(resolvedModel),
    }
  }

  override prepareCall(provider: string, model: string, _signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const snapshot = this.current()
    return Promise.resolve({
      model: this.modelInfo(snapshot, provider, model),
      stream: options => this.streamWithSnapshot(options, snapshot),
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithSnapshot(options, this.current())
  }

  private async * streamWithSnapshot(options: GenerateOptions, snapshot: PiAiSnapshot): AsyncIterable<StreamChunk> {
    const { provider, signal, sessionId } = options
    yield* streamAcrossAccounts({
      pool: this.accounts,
      provider,
      accounts: this.profileOf(snapshot, provider).accounts,
      ...sessionId === undefined ? {} : { conversation: String(sessionId) },
      ...signal === undefined ? {} : { signal },
      attempt: account => this.streamWithAccount(options, snapshot, account),
    })
  }

  private async * streamWithAccount(
    options: GenerateOptions,
    snapshot: PiAiSnapshot,
    account: ResolvedProviderAccount,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    // One capture per stream call, taken before any await: the profile, the
    // model descriptor, and the collection all come from the same immutable
    // snapshot, and the credential freezes with them. A configuration change
    // mid-request builds a separate snapshot, so this request finishes under
    // the one it started with and the next call picks up the new one.
    const profile = this.profileOf(snapshot, options.provider)
    const model = this.modelOf(snapshot, options.provider, options.model)
    const updates = conversationUpdates(model)
    // pi-ai collapses Anthropic tool updates without an initially active declaration.
    const tools = options.tools ?? []
    const needsPlaceholder = model.api === 'anthropic-messages' && updates.toolUpdate === 'in-history'
      && tools.every(tool => tool.deferLoading === true)
      && options.messages.some(message => message.role === 'developer'
        && message.content.some(block => block.type === 'tool-addition' || block.type === 'tool-removal'))
    const messages = replayableBy(options.messages, account.id)
    const request = {
      ...options,
      messages,
      ...needsPlaceholder ? { tools: [ANTHROPIC_TOOL_UPDATE_PLACEHOLDER, ...tools] } : {},
    }
    const reasoning = resolveReasoningLevel(
      model,
      options.reasoningEffort ?? profile.reasoning,
    )
    const apiKey = await this.config.resolveApiKey(options.provider, account)
    const transport = await this.config.accountTransport?.(account)
    const models = this.modelsOf(snapshot, profile, account)

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    const streamIdleTimeoutMs = profile.streamIdleTimeoutMs
    using watchdog = idleWatchdog(upstream, streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')

    try {
      const containsImage = options.messages.some(message => contentHasImage(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`pi-ai model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      const attachments = containsImage ? this.config.resolveAttachments?.() : undefined
      if (containsImage && attachments === undefined) {
        throw new LlmError('pi-ai image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
      }
      const onReplayDegrade = (reason: string): void => {
        this.config.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
      }
      const prefixDigests: PrefixDigests = new Map()
      const converted = attachments === undefined
        ? toPiContext(request, undefined, onReplayDegrade, updates.systemPromptUpdate === 'in-history', prefixDigests)
        : await toPiContext({ ...request, signal: watchdog.signal }, {
          attachments,
          resolveImageAccess: ref => this.config.resolveImageAccess?.(attachments, ref),
          maxRequestImageBytes: profile.maxRequestImageBytes,
          maxRequestImages: profile.maxRequestImages,
          imageOffloadCountQuantum: profile.imageOffloadCountQuantum,
          requestImagePolicy: resolveImageRequestBudget(model, profile),
        }, onReplayDegrade, updates.systemPromptUpdate === 'in-history', prefixDigests)
      const manualThinking = model.reasoning && reasoning !== undefined && reasoning !== 'off'
        && (model as Model<'anthropic-messages'>).compat?.forceAdaptiveThinking !== true
      const { context, digest } = bindThinkingToPrefix(converted, model.api, prefixDigests, manualThinking, (count) => {
        this.config.onThinkingOmitted?.({ provider: options.provider, model: options.model, count })
      })
      if (apiKey === undefined && (profile.accounts.accounts.length > 1 || transport !== undefined)) {
        await this.checkSignIn(models, model, account, transport, watchdog.signal)
      }
      // The last response decides: pi-ai reports each one, and a call it
      // resends ends on the response to the request it sent last.
      let lastResponse: ProviderResponse | undefined
      const payloadFailure: { error?: LlmError } = {}
      const promptCache = promptCacheRequest(profile.cacheRetention, model)
      const events = models.streamSimple(model, context, {
        ...profileOptions(profile, reasoning, apiKey, promptCache),
        ...transport === undefined ? {} : proxyOptions(transport, model.api),
        onResponse: (response) => { lastResponse = response },
        ...options.temperature === undefined ? {} : { temperature: options.temperature },
        ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
        ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
        signal: watchdog.signal,
        headers: requestHeaders(profile.headers, options, model.baseUrl, this.config.prepareHeaders),
        ...payloadHook(options, model, promptCache.lifetime, this.config.preparePayload, payloadFailure),
      })
      const chunks = toStreamChunks(events, model.contextWindow, options.signal, model.id, digest, () => lastResponse, account.id)
      const iterator = chunks[Symbol.asyncIterator]()
      let exhausted = false
      try {
        while (true) {
          const result = await watchdog.next(iterator)
          if (result.done) {
            exhausted = true
            return
          }
          if (payloadFailure.error !== undefined && result.value.type === 'finish') throw payloadFailure.error
          yield result.value
        }
      } finally {
        if (!exhausted) {
          consumer.abort('pi-ai stream consumer stopped')
          // A demand the deadline abandoned can stay pending forever, and this
          // generator queues its return behind it; the abort above owns SDK termination.
          /* v8 ignore next -- the detached drain only rejects while unwinding an abandoned stream. */
          void iterator.return(undefined).catch(() => {})
        }
      }
    } catch (error: unknown) {
      if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        throw new LlmError(`pi-ai stream idle timeout after ${streamIdleTimeoutMs}ms`, 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        throw new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
      }
      throw error
    } finally {
      consumer.abort('pi-ai stream consumer stopped')
    }
  }
}
