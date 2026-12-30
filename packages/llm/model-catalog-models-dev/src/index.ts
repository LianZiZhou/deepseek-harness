/**
 * Host model catalog derived from models.dev: a vendor, family, version, and
 * model hierarchy, route lookup, and a scheduled conditional refresh stored
 * under the DSH home.
 * @module @deepseek-ai/dsh-model-catalog-models-dev
 */

import { readFile } from 'node:fs/promises'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshCachePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ModelCatalogIndex, MODELS_DEV_DOCUMENT, trimApiDocument, type ModelsDevDocument } from './catalog.ts'
import { downloadDocument, type DownloadResult } from './download.ts'
import { ModelCatalogError } from './error.ts'
import { BUNDLED_DOCUMENT } from './snapshot.generated.ts'
import type {
  ModelCatalogFailure, ModelCatalogHierarchy, ModelCatalogListing, ModelCatalogMatch, ModelCatalogRefreshResult, ModelCatalogRoute,
  ModelCatalogSource, ModelCatalogStatus,
} from './types.ts'

export type * from './types.ts'
export { MODEL_CATALOG_ERROR_CODES, ModelCatalogError, type ModelCatalogErrorCode } from './error.ts'
export { familyPath, modelVersion, normalizedModelId } from './catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** models.dev model catalog: hierarchy, route lookup, and refresh. */
    modelCatalog: ModelCatalog
  }
}

/** Download source, schedule, and limits. */
export interface Config {
  /** Whether the service downloads at all; `false` serves the stored or bundled copy and rejects `refresh`. */
  enabled: boolean
  /** models.dev `api.json` URL. */
  url: string
  /** Time between scheduled refreshes, counted from the last confirmation or attempt; `0` turns scheduled refresh off. */
  refreshIntervalMs: number
  /** Deadline for one download, including its body. */
  fetchTimeoutMs: number
  /** Largest accepted decoded document in bytes. */
  maxBytes: number
  /** Harness home holding the stored copy; absent means `$DSH_HOME`, then `~/.dsh`. */
  dshHome?: string
}

/** Directory under the home's `cache` category, named after the package. */
const CACHE_DIRECTORY = 'model-catalog-models-dev'

/** Resolved storage location and schedule. */
interface Spec {
  readonly config: Config
  readonly file: string
}

/**
 * Resolve the stored copy's path from the configured home.
 * @param config - validated configuration.
 * @returns the configuration with the absolute stored-copy path.
 */
function resolveSpec(config: Config): Spec {
  return { config, file: dshCachePath({ dshHome: resolveDshHome(config.dshHome) }, CACHE_DIRECTORY, 'index.json') }
}

/** Serves the models.dev model catalog and refreshes it on a schedule with conditional requests. */
export default class ModelCatalog extends TypertRemoteService {
  static Config: z<Config> = z.object({
    enabled: z.boolean().default(true),
    url: z.string().pattern(/^https?:\/\/\S+$/u).default('https://models.dev/api.json'),
    refreshIntervalMs: z.natural().max(MAX_TIMER_DELAY_MS).default(86_400_000),
    fetchTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60_000),
    maxBytes: z.natural().min(1).default(64 * 1024 * 1024),
    dshHome: z.string(),
  })

  /** Absolute path of the stored copy. */
  readonly file: string
  private readonly config: Config
  private readonly lifetime = new AbortController()
  private document: ModelsDevDocument = BUNDLED_DOCUMENT
  private index: ModelCatalogIndex
  private source: ModelCatalogSource = 'bundled'
  private pending: Promise<ModelCatalogRefreshResult> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private nextRefreshAt: number | undefined
  private lastAttemptAt = 0
  private lastFailure: ModelCatalogFailure | undefined
  /** Providers whose listings each registration keeps. */
  private readonly kept = new Map<symbol, readonly string[]>()

  /**
   * @param ctx - Host context.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'modelCatalog')
    const spec = resolveSpec(config)
    this.config = spec.config
    this.file = spec.file
    this.index = new ModelCatalogIndex(BUNDLED_DOCUMENT)
    ctx.effect(() => async () => {
      this.lifetime.abort(/* plain-error: An abort reason that only unblocks the owner's own pending download. */ new Error('model catalog disposed'))
      clearTimeout(this.timer)
      await this.pending?.catch(() => undefined)
    }, 'model-catalog.lifetime')
  }

  protected async [Service.init](): Promise<void> {
    const stored = await this.readStored()
    if (stored !== undefined && stored.retrievedAt >= BUNDLED_DOCUMENT.retrievedAt) this.adopt(stored)
    this.schedule()
  }

  /**
   * Freshness and refresh state.
   * @returns the current status.
   */
  @Remote
  status(): ModelCatalogStatus {
    const document = this.document
    return Object.freeze({
      source: this.source,
      url: this.config.url,
      retrievedAt: document.retrievedAt,
      checkedAt: document.checkedAt,
      modelCount: this.index.entries.length,
      networkEnabled: this.config.enabled,
      refreshing: this.pending !== undefined,
      ...this.nextRefreshAt === undefined ? {} : { nextRefreshAt: new Date(this.nextRefreshAt).toISOString() },
      ...this.lastFailure === undefined ? {} : { lastFailure: this.lastFailure },
    })
  }

  /**
   * Canonical models grouped vendor, family, version, model.
   * @returns the immutable hierarchy of the content currently served.
   */
  @Remote
  hierarchy(): ModelCatalogHierarchy {
    return this.index.hierarchy
  }

  /**
   * Resolve a route to a catalog entry: the provider's exact models.dev
   * listing, then a canonical id (`model` itself or `<provider>/<model>`),
   * then the normalized model id (case folded, leading `vendor/` dropped,
   * `.` read as `-`).
   * @param route - provider and model id of a model selection.
   * @returns the entry and how it was found, or null when nothing matches.
   */
  @Remote
  lookup(route: ModelCatalogRoute): ModelCatalogMatch | null {
    return this.index.lookup(route) ?? null
  }

  /**
   * Keep the listings of some models.dev providers in the stored copy while the calling plugin runs. A provider whose
   * listing is not stored yet starts a download; without network refresh it stays empty.
   * @param providers - models.dev provider ids, such as `anthropic`.
   * @returns the function that withdraws the request; the next download then drops listings nobody keeps.
   */
  keepListings(providers: readonly string[]): () => void {
    const key = Symbol('listings')
    const dispose = this.ctx.effect(() => {
      this.kept.set(key, providers)
      if (this.config.enabled && this.lacksListing()) this.refreshInBackground('download of provider listings')
      return () => { this.kept.delete(key) }
    }, 'modelCatalog.keepListings()')
    return () => { void dispose() }
  }

  /**
   * The models of one models.dev provider that an agent can use: each takes tools, answers in text, has both limits,
   * and is not deprecated.
   * @param provider - models.dev provider id, such as `anthropic`.
   * @returns the provider's listings; empty for an unknown provider, one no plugin keeps, and before its first download.
   */
  listings(provider: string): readonly ModelCatalogListing[] {
    return this.index.listings(provider)
  }

  /**
   * Download the document now, conditionally on the stored entity tag unless a kept listing is not stored. A call
   * while a refresh runs joins it. Any failure leaves the served content unchanged.
   * @returns whether the content was replaced or confirmed, and the status after it.
   * @throws {RemoteError} `model-catalog/refresh-disabled`, `model-catalog/fetch-failed`, or `model-catalog/invalid-document`.
   */
  @Remote
  async refresh(): Promise<ModelCatalogRefreshResult> {
    try {
      return await this.refreshShared()
    } catch (error) {
      throw error instanceof ModelCatalogError ? error.toRemote(this.config.url) : error
    }
  }

  private refreshShared(): Promise<ModelCatalogRefreshResult> {
    if (!this.config.enabled) {
      return Promise.reject(new ModelCatalogError(
        'models.dev refresh is disabled by the model catalog `enabled: false` setting',
        'MODEL_CATALOG_REFRESH_DISABLED', 'refresh is disabled',
      ))
    }
    if (this.pending !== undefined) return this.pending
    const pending = this.download().finally(() => {
      this.pending = undefined
      this.schedule()
      // A listing requested while the finished download was being stored joined it and is still missing.
      if (this.lastFailure === undefined && this.lacksListing() && !this.isDisposed()) this.refreshInBackground('download of provider listings')
    })
    this.pending = pending
    return pending
  }

  /** Whether a provider that a plugin keeps has no listing in the served copy. */
  private lacksListing(): boolean {
    return [...this.kept.values()].flat().some(provider => this.document.listings[provider] === undefined)
  }

  private requestDocument(): Promise<DownloadResult> {
    const conditional = this.source === 'downloaded' && this.document.etag !== undefined && !this.lacksListing()
    return downloadDocument({
      url: this.config.url,
      ...conditional ? { etag: this.document.etag } : {},
      timeoutMs: this.config.fetchTimeoutMs,
      maxBytes: this.config.maxBytes,
      signal: this.lifetime.signal,
      fetch: (input, init) => fetch(input, init),
    })
  }

  private async download(): Promise<ModelCatalogRefreshResult> {
    this.lastAttemptAt = Date.now()
    const { url } = this.config
    try {
      let result = await this.requestDocument()
      // A listing requested while the conditional request ran is not in the confirmed copy.
      if (result.status === 'not-modified' && this.lacksListing()) result = await this.requestDocument()
      const now = new Date().toISOString()
      if (result.status === 'not-modified') {
        this.document = { ...this.document, checkedAt: now }
        this.lastFailure = undefined
        await this.store(this.document)
        return { outcome: 'not-modified', status: this.status() }
      }
      const trimmed = trimApiDocument(result.body, { complete: true, listings: new Set([...this.kept.values()].flat()) })
      if (Object.keys(trimmed.models).length === 0) throw ModelCatalogError.invalidDocument('$', 'no model has a canonical_model_id')
      if (trimmed.skipped > 0) this.ctx.logger.warn(`model-catalog: ${String(trimmed.skipped)} malformed models.dev model entries were left out`)
      const document: ModelsDevDocument = {
        format: 2, source: url, retrievedAt: now, checkedAt: now,
        ...result.etag === undefined ? {} : { etag: result.etag },
        models: trimmed.models, providers: trimmed.providers, parameters: trimmed.parameters, listings: trimmed.listings,
      }
      this.lastFailure = undefined
      this.adopt(document)
      await this.store(document)
      this.ctx.emit('model-catalog/updated', this.status())
      return { outcome: 'updated', status: this.status() }
    } catch (error) {
      if (error instanceof ModelCatalogError) this.lastFailure = Object.freeze({ at: new Date().toISOString(), message: error.message })
      throw error
    }
  }

  private isDisposed(): boolean {
    return this.lifetime.signal.aborted
  }

  private adopt(document: ModelsDevDocument): void {
    this.index = new ModelCatalogIndex(document)
    this.document = document
    this.source = 'downloaded'
  }

  /** Persist the served content; a failed write leaves this process serving it and the next start reading the previous copy. */
  private async store(document: ModelsDevDocument): Promise<void> {
    if (this.lifetime.signal.aborted) return
    try {
      await writeFileAtomic(this.file, `${JSON.stringify(document)}\n`, { mode: 0o600, dirMode: 0o700 })
    } catch (error) {
      this.ctx.logger.warn(`model-catalog: could not store ${this.file}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The stored copy, or undefined when it is missing, unreadable, invalid, or downloaded from another URL. */
  private async readStored(): Promise<ModelsDevDocument | undefined> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.ctx.logger.warn(`model-catalog: could not read ${this.file}: ${error instanceof Error ? error.message : String(error)}`)
      }
      return undefined
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch (error) {
      this.ctx.logger.warn(`model-catalog: ignoring ${this.file}, which is not JSON: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
    const parsed = MODELS_DEV_DOCUMENT.safeParse(json)
    if (!parsed.success) {
      this.ctx.logger.warn(`model-catalog: ignoring ${this.file}, which is not a format-2 catalog: ${parsed.error.issues[0]?.message ?? 'invalid'}`)
      return undefined
    }
    const { etag, ...document } = parsed.data
    if (document.source !== this.config.url) return undefined
    return etag === undefined ? document : { ...document, etag }
  }

  /** Arm the next scheduled refresh one interval after the later of the last confirmation and the last attempt. */
  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.nextRefreshAt = undefined
    const interval = this.config.refreshIntervalMs
    if (!this.config.enabled || interval === 0 || this.lifetime.signal.aborted || this.pending !== undefined) return
    const due = Math.max(Date.parse(this.document.checkedAt), this.lastAttemptAt) + interval
    const delay = Math.min(Math.max(0, due - Date.now()), MAX_TIMER_DELAY_MS)
    this.nextRefreshAt = Date.now() + delay
    this.timer = setTimeout(() => { void this.scheduledRefresh() }, delay)
  }

  /** Adopt a newer copy another process stored, then download when the content is still due. */
  private async scheduledRefresh(): Promise<void> {
    this.timer = undefined
    const stored = await this.readStored()
    if (this.lifetime.signal.aborted) return
    if (stored !== undefined && stored.checkedAt > this.document.checkedAt) {
      const replaced = stored.retrievedAt !== this.document.retrievedAt
      this.adopt(stored)
      if (replaced) this.ctx.emit('model-catalog/updated', this.status())
    }
    if (Date.parse(this.document.checkedAt) + this.config.refreshIntervalMs > Date.now() && !this.lacksListing()) {
      this.schedule()
      return
    }
    this.refreshInBackground('scheduled refresh')
  }

  private refreshInBackground(purpose: string): void {
    this.refreshShared().catch((error: unknown) => {
      if (this.isDisposed()) return
      this.ctx.logger.warn(`model-catalog: ${purpose} failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
}
