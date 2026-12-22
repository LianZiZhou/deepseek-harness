/** JSON-safe records, Remote failures, and events of the models.dev model catalog. */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** A models.dev canonical model id, `<vendor>/<model>`, such as `anthropic/claude-sonnet-5-5`. */
export type CanonicalModelId = Branded<'ModelsDevCanonicalModelId'>

/**
 * One model of the catalog. A canonical model carries `canonicalId` and
 * `vendor`; a provider listing that models.dev links to no canonical model
 * carries `provider` instead and appears in no vendor of the hierarchy.
 */
export interface ModelCatalogEntry {
  /** models.dev canonical id; absent for a provider-only model. */
  readonly canonicalId?: CanonicalModelId
  /** Model maker: the canonical id before its `/`; absent for a provider-only model. */
  readonly vendor?: string
  /** models.dev provider whose listing supplied a provider-only model; absent for a canonical model. */
  readonly provider?: string
  /** The canonical id after its `/`, or the provider's own model id for a provider-only model. */
  readonly id: string
  /** Display name, such as `Claude Sonnet 5.5`. */
  readonly name: string
  /** models.dev family, such as `claude-sonnet`; absent when models.dev records none. */
  readonly family?: string
  /** `family` and each of its `-`-separated prefixes, outermost first, such as `['claude', 'claude-sonnet']`; empty without one. */
  readonly familyPath: readonly string[]
  /**
   * Version number read from the name, else from the id, such as `5` or `5.5`,
   * without trailing `.0` parts; absent when neither carries one.
   */
  readonly version?: string
  /** Release date as models.dev records it, normally `YYYY-MM-DD`. */
  readonly releaseDate?: string
  /** Limits and capabilities; absent in the bundled copy and for a model an agent cannot use. */
  readonly parameters?: ModelCatalogParameters
}

/** Limits and capabilities of one model as models.dev records them. */
export interface ModelCatalogParameters {
  /** Context window in tokens. */
  readonly contextWindow: number
  /** Largest output in tokens. */
  readonly maxTokens: number
  /** Whether the model takes images; every model takes text. */
  readonly image: boolean
  readonly reasoning: boolean
  /** Reasoning effort values the model takes, such as `low` or `none`; absent when models.dev lists none. */
  readonly efforts?: readonly string[]
}

/** One model as its provider lists it: it takes tools, answers in text, and is not deprecated. */
export interface ModelCatalogListing extends ModelCatalogParameters {
  /** The provider's own model id. */
  readonly id: string
  readonly name: string
  /** models.dev family, such as `claude-sonnet`; absent when models.dev records none. */
  readonly family?: string
  /** Release date as models.dev records it, normally `YYYY-MM-DD`. */
  readonly releaseDate?: string
}

/** A provider route and model, as a Session's model selection names them. */
export interface ModelCatalogRoute {
  /** Route provider id, such as `anthropic` or a configured gateway name. */
  readonly provider: string
  /** Provider-owned model id. */
  readonly model: string
}

/**
 * How {@link ModelCatalogMatch} found its entry, in lookup order:
 * - `provider-model`: the route's provider lists the exact model id at models.dev.
 * - `canonical-id`: the model id, or `<provider>/<model>`, is a canonical id.
 * - `normalized-id`: the case-folded model id without a leading `<vendor>/` and with `.` read as `-`
 *   equals an indexed id read the same way.
 */
export type ModelCatalogMatchKind = 'provider-model' | 'canonical-id' | 'normalized-id'

/** The catalog entry a route resolves to. */
export interface ModelCatalogMatch {
  readonly entry: ModelCatalogEntry
  readonly matchedBy: ModelCatalogMatchKind
}

/** Models of one family that share one version; `version` is absent for the family's unversioned models. */
export interface ModelCatalogVersionNode {
  readonly version?: string
  /** Newest release first, then by id. */
  readonly models: readonly ModelCatalogEntry[]
}

/** One family of a vendor, with the families that extend its name and the versions of its own models. */
export interface ModelCatalogFamilyNode {
  /** Full family name, such as `claude-haiku`. */
  readonly family: string
  /** Families one `-` segment longer, by name. */
  readonly families: readonly ModelCatalogFamilyNode[]
  /** Highest version first; the unversioned group, when present, last. */
  readonly versions: readonly ModelCatalogVersionNode[]
}

/** One vendor and its canonical models. */
export interface ModelCatalogVendorNode {
  readonly vendor: string
  /** Outermost families by name. */
  readonly families: readonly ModelCatalogFamilyNode[]
  /** Models without a family, newest release first. */
  readonly models: readonly ModelCatalogEntry[]
}

/** Canonical models grouped vendor, family, version, model; vendors by name. */
export interface ModelCatalogHierarchy {
  readonly vendors: readonly ModelCatalogVendorNode[]
  /** When the catalog content was downloaded from models.dev, as an ISO 8601 time. */
  readonly retrievedAt: string
}

/** Where the catalog currently served came from: the copy bundled with the package, or the downloaded copy under the DSH home. */
export type ModelCatalogSource = 'bundled' | 'downloaded'

/** The last failed download attempt. */
export interface ModelCatalogFailure {
  /** ISO 8601 time of the attempt. */
  readonly at: string
  readonly message: string
}

/** Freshness and refresh state of the catalog. */
export interface ModelCatalogStatus {
  readonly source: ModelCatalogSource
  /** Configured models.dev document URL. */
  readonly url: string
  /** When the served content was downloaded, as an ISO 8601 time. */
  readonly retrievedAt: string
  /** When models.dev last confirmed or replaced the served content, as an ISO 8601 time; equals `retrievedAt` for the bundled copy. */
  readonly checkedAt: string
  /** Number of canonical models. */
  readonly modelCount: number
  /** Whether network refresh is enabled (`enabled`). */
  readonly networkEnabled: boolean
  /** Whether a download is in progress. */
  readonly refreshing: boolean
  /** When the next scheduled refresh starts, as an ISO 8601 time; absent when scheduled refresh is off. */
  readonly nextRefreshAt?: string
  /** The last failed attempt, cleared by the next success. */
  readonly lastFailure?: ModelCatalogFailure
}

/** Result of one completed refresh: `updated` replaced the content, `not-modified` confirmed it. */
export interface ModelCatalogRefreshResult {
  readonly outcome: 'updated' | 'not-modified'
  readonly status: ModelCatalogStatus
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Network refresh is disabled by `enabled: false`. */
    'model-catalog/refresh-disabled': Record<string, never>
    /** models.dev could not be reached, answered with an unexpected status, timed out, or sent more than `maxBytes`. */
    'model-catalog/fetch-failed': { readonly url: string; readonly reason: string }
    /** The downloaded document is not models.dev provider JSON; `path` names the offending value. */
    'model-catalog/invalid-document': { readonly url: string; readonly path: string; readonly reason: string }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The catalog content was replaced by a download, or by a newer download another process stored.
     * @mode emit
     * @param status - the catalog status after the replacement.
     */
    'model-catalog/updated'(status: ModelCatalogStatus): void
  }
}
