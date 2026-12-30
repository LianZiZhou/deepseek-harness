/**
 * The trimmed models.dev document, its conversion from `api.json`, and the
 * in-memory catalog that answers hierarchy and route lookups.
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import z from 'zod'
import { ModelCatalogError } from './error.ts'
import type {
  CanonicalModelId, ModelCatalogEntry, ModelCatalogFamilyNode, ModelCatalogHierarchy, ModelCatalogListing, ModelCatalogMatch,
  ModelCatalogParameters, ModelCatalogRoute, ModelCatalogVendorNode, ModelCatalogVersionNode,
} from './types.ts'

/** Name, family, and release date of one model; `null` records an absent value. */
export type ModelRecord = readonly [name: string, family: string | null, releaseDate: string | null]

/**
 * Limits and capabilities of one model. `reasoning` lists the effort values the model takes, or is `true` when
 * models.dev lists none for a reasoning model.
 */
export type ParameterRecord = readonly [contextWindow: number, maxTokens: number, image: boolean, reasoning: boolean | readonly string[]]

/** One model as its provider lists it. */
export type ListingRecord = readonly [...ModelRecord, ...ParameterRecord]

/**
 * Trimmed models.dev document, format 2, as stored under the DSH home and
 * bundled with the package.
 *
 * `models` holds each canonical model. `providers` holds, per models.dev
 * provider, each model id that the canonical models cannot recover: a
 * canonical id when the provider spells the model differently from its
 * canonical id under {@link normalizedModelId}, or the model's own record when
 * models.dev links it to no canonical model.
 *
 * `parameters` holds the parameters of canonical models. `listings` holds, for
 * the models.dev providers a plugin asked for, every model an agent can use:
 * one that takes tools, answers in text, has both limits, and is not
 * deprecated. A provider models.dev does not know has an empty listing. Both
 * are empty in the bundled copy.
 */
export interface ModelsDevDocument {
  readonly format: 2
  /** Document URL the content was downloaded from. */
  readonly source: string
  /** ISO 8601 time of the download that produced the content. */
  readonly retrievedAt: string
  /** ISO 8601 time models.dev last confirmed or replaced the content. */
  readonly checkedAt: string
  /** Entity tag of the downloaded response, sent back as `If-None-Match`. */
  readonly etag?: string
  readonly models: Readonly<Record<string, ModelRecord>>
  readonly providers: Readonly<Record<string, Readonly<Record<string, string | ModelRecord>>>>
  readonly parameters: Readonly<Record<string, ParameterRecord>>
  readonly listings: Readonly<Record<string, Readonly<Record<string, ListingRecord>>>>
}

const RECORD = z.tuple([z.string(), z.string().nullable(), z.string().nullable()]).readonly()
const PARAMETERS = [z.int().positive(), z.int().positive(), z.boolean(), z.union([z.boolean(), z.array(z.string())])] as const

/** JSON validation of a stored or bundled {@link ModelsDevDocument}. */
export const MODELS_DEV_DOCUMENT = z.object({
  format: z.literal(2),
  source: z.string(),
  retrievedAt: z.iso.datetime(),
  checkedAt: z.iso.datetime(),
  etag: z.string().optional(),
  models: z.record(z.string().regex(/^[^/]+\/.+$/u), RECORD),
  providers: z.record(z.string(), z.record(z.string(), z.union([z.string(), RECORD]))),
  parameters: z.record(z.string(), z.tuple([...PARAMETERS])),
  listings: z.record(z.string(), z.record(z.string(), z.tuple([z.string(), z.string().nullable(), z.string().nullable(), ...PARAMETERS]))),
})

const API_MODEL = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  family: z.string().min(1).optional(),
  release_date: z.string().min(1).optional(),
  canonical_model_id: z.string().regex(/^[^/]+\/.+$/u).optional(),
})

/** The fields of a model entry that give its parameters; an entry whose values do not fit supplies none. */
const API_PARAMETERS = z.object({
  tool_call: z.literal(true),
  status: z.string().optional().refine(status => status !== 'deprecated'),
  limit: z.object({ context: z.int().positive(), output: z.int().positive() }),
  modalities: z.object({ input: z.array(z.string()), output: z.array(z.string()).refine(output => output.includes('text')) }),
  reasoning: z.boolean(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string().nullable()).optional() })).optional(),
})

const API_DOCUMENT = z.record(z.string(), z.object({ models: z.record(z.string(), z.unknown()) }))

/** Result of {@link trimApiDocument}. */
export interface TrimmedApiDocument {
  readonly models: ModelsDevDocument['models']
  readonly providers: ModelsDevDocument['providers']
  readonly parameters: ModelsDevDocument['parameters']
  readonly listings: ModelsDevDocument['listings']
  /** Provider model entries without a string `id` and `name`, or with a malformed optional field; they are left out. */
  readonly skipped: number
}

/** Options of {@link trimApiDocument}. */
export interface TrimOptions {
  /** Keep models without a canonical id, and model parameters; the bundled copy leaves them out to stay small. */
  readonly complete: boolean
  /** models.dev providers whose listings to keep. */
  readonly listings: ReadonlySet<string>
}

/** The parameters of one models.dev model entry, or undefined for a model an agent cannot use. */
function parametersOf(raw: unknown): ParameterRecord | undefined {
  const parsed = API_PARAMETERS.safeParse(raw)
  if (!parsed.success) return undefined
  const { limit, modalities, reasoning, reasoning_options: options = [] } = parsed.data
  const efforts = options.find(option => option.type === 'effort')?.values?.filter(value => value !== null)
  return [limit.context, limit.output, modalities.input.includes('image'), reasoning && efforts !== undefined && efforts.length > 0 ? efforts : reasoning]
}

/**
 * The spelling-insensitive form of a model id: case folded, a leading
 * `vendor/` dropped, and `.` read as `-`. It matches `normalizedModelId` of
 * `@deepseek-ai/dsh-llm-pi-ai`, which borrows reasoning capability by the
 * same rule.
 * @param id - a model id or canonical id.
 * @returns the normalized id.
 */
export function normalizedModelId(id: string): string {
  return id.toLowerCase().replace(/^[^/]+\//u, '').replaceAll('.', '-')
}

/** Drop a reseller's `Vendor: ` prefix and trailing ` (…)` qualifiers such as ` (AWS Bedrock)`. */
function plainName(name: string): string {
  return name.replace(/^[^:]+:\s+/u, '').replace(/(?:\s*\([^()]*\))+\s*$/u, '') || name
}

/** The plain name most listings share, the earliest listing winning a tie. */
function commonName(first: string, rest: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const name of [first, ...rest]) counts.set(name, (counts.get(name) ?? 0) + 1)
  let best = first
  for (const name of rest) if ((counts.get(name) ?? 0) > (counts.get(best) ?? 0)) best = name
  return best
}

/**
 * Convert a models.dev `api.json` document to the trimmed tables.
 *
 * A canonical model takes its record from the vendor's own provider listing
 * (the provider whose id equals the canonical id's prefix) when present.
 * Otherwise the name is the one most listings share once a `Vendor: ` prefix
 * and trailing parenthesized qualifiers are removed, and the family and
 * release date come from the first listing in provider-id order; a missing
 * family is filled from the first listing that has one. Its parameters come
 * from the same listing, else from the first listing that has them.
 * @param value - parsed `api.json`.
 * @param options - which provider rows to keep.
 * @returns the trimmed tables and the number of malformed model entries left out.
 * @throws {ModelCatalogError} `MODEL_CATALOG_INVALID_DOCUMENT` when `value` is not an object of providers each with a `models` object.
 */
export function trimApiDocument(value: unknown, options: TrimOptions): TrimmedApiDocument {
  const parsed = API_DOCUMENT.safeParse(value)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw ModelCatalogError.invalidDocument(['$', ...issue?.path.map(String) ?? []].join('.'), issue?.message ?? 'invalid')
  }
  interface Listing {
    readonly provider: string
    readonly model: z.infer<typeof API_MODEL>
    readonly parameters: ParameterRecord | undefined
  }
  const byCanonical = new Map<string, [Listing, ...Listing[]]>()
  const providers: Record<string, Record<string, string | ModelRecord>> = {}
  const providerListings: Record<string, Record<string, ListingRecord>> = Object.fromEntries([...options.listings].map(id => [id, {}]))
  let skipped = 0
  for (const [provider, listing] of Object.entries(parsed.data).sort(([a], [b]) => byString(a, b))) {
    for (const raw of Object.values(listing.models)) {
      const model = API_MODEL.safeParse(raw)
      if (!model.success) {
        skipped++
        continue
      }
      const { id, name, family, release_date: releaseDate, canonical_model_id: canonical } = model.data
      const record: ModelRecord = [name, family ?? null, releaseDate ?? null]
      const parameters = options.complete ? parametersOf(raw) : undefined
      const providerListing = providerListings[provider]
      if (parameters !== undefined && providerListing !== undefined) providerListing[id] = [...record, ...parameters]
      if (canonical === undefined) {
        if (options.complete) (providers[provider] ??= {})[id] = record
        continue
      }
      const listings = byCanonical.get(canonical)
      const entry: Listing = { provider, model: model.data, parameters }
      if (listings === undefined) byCanonical.set(canonical, [entry])
      else listings.push(entry)
      if (normalizedModelId(id) !== normalizedModelId(canonical)) (providers[provider] ??= {})[id] = canonical
    }
  }
  const models: Record<string, ModelRecord> = {}
  const modelParameters: Record<string, ParameterRecord> = {}
  for (const [canonical, [first, ...others]] of [...byCanonical].sort(([a], [b]) => byString(a, b))) {
    const listings = [first, ...others]
    const vendor = canonical.slice(0, canonical.indexOf('/'))
    const own = listings.find(listing => listing.provider === vendor)
    const chosen = (own ?? first).model
    const family = chosen.family ?? listings.find(listing => listing.model.family !== undefined)?.model.family
    const name = own === undefined
      ? commonName(plainName(first.model.name), others.map(listing => plainName(listing.model.name)))
      : chosen.name
    models[canonical] = [name, family ?? null, chosen.release_date ?? null]
    const parameters = (own ?? first).parameters ?? listings.find(listing => listing.parameters !== undefined)?.parameters
    if (parameters !== undefined) modelParameters[canonical] = parameters
  }
  return { models, providers, parameters: modelParameters, listings: providerListings, skipped }
}

/** A version-like number in a model name or id, skipping parameter sizes such as `70B` and dates such as `20251001`. */
const NAME_VERSION = /(?<![\d.])(\d{1,3}(?:\.\d{1,3})?)(?![\d.]|[bmkt](?![a-z]))/giu
const ID_VERSION = /(?<![\d])(\d{1,3})(?:[-.](\d{1,2}))?(?![\d]|[bmkt](?![a-z]))/giu

/** Remove trailing `.0` parts so `5.0` and `5` group together. */
function canonicalVersion(version: string): string {
  return version.replace(/(?:\.0+)+$/u, '')
}

/**
 * The version number a model name or id carries: the first number in the name
 * outside parentheses, else the first in the id with a following one- or
 * two-digit `-` or `.` part read as its minor version. Parameter sizes such
 * as `70B` and multi-digit dates are not versions.
 * @param name - display name, such as `Claude Sonnet 5.5`.
 * @param id - model id, such as `claude-sonnet-5-5`.
 * @returns the version without trailing `.0` parts, or undefined when neither carries one.
 */
export function modelVersion(name: string, id: string): string | undefined {
  const fromName = name.replace(/\([^()]*\)/gu, ' ').matchAll(NAME_VERSION).next().value?.[1]
  if (fromName !== undefined) return canonicalVersion(fromName)
  const fromId = id.matchAll(ID_VERSION).next().value
  const major = fromId?.[1]
  if (major === undefined) return undefined
  const minor = fromId?.[2]
  return canonicalVersion(minor === undefined ? major : `${major}.${minor}`)
}

/**
 * A family and each of its `-`-separated prefixes, outermost first.
 * @param family - models.dev family, such as `claude-sonnet`.
 * @returns the path, such as `['claude', 'claude-sonnet']`.
 */
export function familyPath(family: string): readonly string[] {
  const parts = family.split('-')
  return parts.map((_, index) => parts.slice(0, index + 1).join('-'))
}

function parametersFrom([contextWindow, maxTokens, image, reasoning]: ParameterRecord): ModelCatalogParameters {
  return Object.freeze({
    contextWindow,
    maxTokens,
    image,
    reasoning: reasoning !== false,
    ...typeof reasoning === 'boolean' ? {} : { efforts: Object.freeze([...reasoning]) },
  })
}

function listingFrom(id: string, [name, family, releaseDate, ...parameters]: ListingRecord): ModelCatalogListing {
  return Object.freeze({
    id,
    name,
    ...family === null ? {} : { family },
    ...releaseDate === null ? {} : { releaseDate },
    ...parametersFrom(parameters),
  })
}

function entryOf(
  record: ModelRecord,
  owner: { readonly canonicalId: CanonicalModelId; readonly vendor: string } | { readonly provider: string },
  id: string,
  parameters: ParameterRecord | undefined,
): ModelCatalogEntry {
  const [name, family, releaseDate] = record
  const version = modelVersion(name, id)
  return Object.freeze({
    ...owner,
    id,
    name,
    ...family === null ? {} : { family },
    familyPath: Object.freeze(family === null ? [] : familyPath(family)),
    ...version === undefined ? {} : { version },
    ...releaseDate === null ? {} : { releaseDate },
    ...parameters === undefined ? {} : { parameters: parametersFrom(parameters) },
  })
}

/** Newest release first, then id in code-unit order. */
function byRelease(a: ModelCatalogEntry, b: ModelCatalogEntry): number {
  const ar = a.releaseDate ?? ''
  const br = b.releaseDate ?? ''
  if (ar !== br) return ar < br ? 1 : -1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Numeric version order, highest first. */
function byVersionDescending(a: string, b: string): number {
  const as = a.split('.').map(Number)
  const bs = b.split('.').map(Number)
  for (let index = 0; index < Math.max(as.length, bs.length); index++) {
    const difference = (bs[index] ?? 0) - (as[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Append `value` to the list under `key`, creating the list. */
function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else list.push(value)
}

/** The value under `key`, created by `create` when absent. */
function getOrCreate<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key)
  if (existing !== undefined) return existing
  const created = create()
  map.set(key, created)
  return created
}

interface FamilyDraft {
  readonly family: string
  readonly children: Map<string, FamilyDraft>
  readonly models: ModelCatalogEntry[]
}

function freezeFamily(draft: FamilyDraft): ModelCatalogFamilyNode {
  const versions = new Map<string | undefined, ModelCatalogEntry[]>()
  for (const model of draft.models) pushTo(versions, model.version, model)
  const groups = [...versions].sort(([a], [b]) => a === undefined ? 1 : b === undefined ? -1 : byVersionDescending(a, b))
  return Object.freeze({
    family: draft.family,
    families: Object.freeze([...draft.children.values()].sort((a, b) => byString(a.family, b.family)).map(freezeFamily)),
    versions: Object.freeze(groups.map(([version, models]): ModelCatalogVersionNode => Object.freeze({
      ...version === undefined ? {} : { version },
      models: Object.freeze(models.sort(byRelease)),
    }))),
  })
}

/** Lookup rank of a normalized-id candidate: the route provider's own models, then canonical models, then id order. */
function candidateOrder(provider: string) {
  return (a: ModelCatalogEntry, b: ModelCatalogEntry): number => {
    const rank = (entry: ModelCatalogEntry): number => entry.vendor === provider ? 0 : entry.canonicalId !== undefined ? 1 : 2
    return rank(a) - rank(b)
      || byString(a.canonicalId ?? `${a.provider ?? ''}:${a.id}`, b.canonicalId ?? `${b.provider ?? ''}:${b.id}`)
  }
}

/** The parameters of a model that only one provider lists. */
function providerOnlyParameters(document: ModelsDevDocument, provider: string, id: string): ParameterRecord | undefined {
  const listing = document.listings[provider]?.[id]
  if (listing === undefined) return undefined
  const [_name, _family, _releaseDate, ...parameters] = listing
  return parameters
}

/** Immutable catalog built from one {@link ModelsDevDocument}. */
export class ModelCatalogIndex {
  /** Canonical models in canonical-id order. */
  readonly entries: readonly ModelCatalogEntry[]
  /** Canonical models grouped vendor, family, version, model. */
  readonly hierarchy: ModelCatalogHierarchy
  private readonly canonical = new Map<string, ModelCatalogEntry>()
  private readonly providerModels = new Map<string, Map<string, ModelCatalogEntry>>()
  private readonly normalized = new Map<string, ModelCatalogEntry[]>()

  /**
   * @param document - validated trimmed document; provider rows naming an absent canonical id are left out.
   */
  constructor(readonly document: ModelsDevDocument) {
    for (const [canonicalId, record] of Object.entries(document.models).sort(([a], [b]) => byString(a, b))) {
      const slash = canonicalId.indexOf('/')
      const entry = entryOf(record, {
        canonicalId: brandString<CanonicalModelId>(canonicalId), vendor: canonicalId.slice(0, slash),
      }, canonicalId.slice(slash + 1), document.parameters[canonicalId])
      this.canonical.set(canonicalId, entry)
      this.addNormalized(canonicalId, entry)
    }
    for (const [provider, rows] of Object.entries(document.providers)) {
      const models = new Map<string, ModelCatalogEntry>()
      for (const [id, row] of Object.entries(rows)) {
        const entry = typeof row === 'string' ? this.canonical.get(row) : entryOf(row, { provider }, id, providerOnlyParameters(document, provider, id))
        if (entry === undefined) continue
        models.set(id, entry)
        this.addNormalized(id, entry)
      }
      this.providerModels.set(provider, models)
    }
    this.entries = Object.freeze([...this.canonical.values()])
    this.hierarchy = Object.freeze({ vendors: this.buildVendors(), retrievedAt: document.retrievedAt })
  }

  /**
   * Resolve a route to a catalog entry: the provider's exact listing, then a
   * canonical id (the model id itself or `<provider>/<model>`), then the
   * normalized model id. Among normalized candidates the route provider's
   * own canonical model wins, then any canonical model, then a provider-only
   * model, each tie broken by id in code-unit order.
   * @param route - provider and model id of a Session's model selection.
   * @returns the entry and how it was found, or undefined when nothing matches.
   */
  lookup(route: ModelCatalogRoute): ModelCatalogMatch | undefined {
    const listed = this.providerModels.get(route.provider)?.get(route.model)
    if (listed !== undefined) return Object.freeze({ entry: listed, matchedBy: 'provider-model' })
    const canonical = this.canonical.get(route.model) ?? this.canonical.get(`${route.provider}/${route.model}`)
    if (canonical !== undefined) return Object.freeze({ entry: canonical, matchedBy: 'canonical-id' })
    const [best] = [...this.normalized.get(normalizedModelId(route.model)) ?? []].sort(candidateOrder(route.provider))
    return best === undefined ? undefined : Object.freeze({ entry: best, matchedBy: 'normalized-id' })
  }

  /**
   * The models of one provider that an agent can use.
   * @param provider - models.dev provider id.
   * @returns the listings in models.dev order; empty for a provider without any.
   */
  listings(provider: string): readonly ModelCatalogListing[] {
    return Object.entries(this.document.listings[provider] ?? {}).map(([id, record]) => listingFrom(id, record))
  }

  private addNormalized(id: string, entry: ModelCatalogEntry): void {
    const key = normalizedModelId(id)
    if (this.normalized.get(key)?.includes(entry) !== true) pushTo(this.normalized, key, entry)
  }

  private buildVendors(): readonly ModelCatalogVendorNode[] {
    const vendors = new Map<string, { roots: Map<string, FamilyDraft>; models: ModelCatalogEntry[] }>()
    for (const entry of this.entries) {
      const vendor = getOrCreate(vendors, entry.vendor ?? '', () => ({ roots: new Map(), models: [] }))
      let level = vendor.roots
      let models = vendor.models
      for (const family of entry.familyPath) {
        const draft = getOrCreate(level, family, () => ({ family, children: new Map(), models: [] }))
        level = draft.children
        models = draft.models
      }
      models.push(entry)
    }
    return Object.freeze([...vendors].sort(([a], [b]) => byString(a, b)).map(([vendor, { roots, models }]): ModelCatalogVendorNode => {
      return Object.freeze({
        vendor,
        families: Object.freeze([...roots.values()].sort((a, b) => byString(a.family, b.family)).map(freezeFamily)),
        models: Object.freeze(models.sort(byRelease)),
      })
    }))
  }
}
