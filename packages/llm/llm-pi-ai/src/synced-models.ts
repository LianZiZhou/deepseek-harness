/**
 * Completes the installed pi-ai catalog with the models and parameters models.dev lists.
 *
 * pi-ai is authoritative: a model it ships is never changed. models.dev adds the models its provider released after
 * the installed catalog, each built from the installed model of the same family that the route already serves, which
 * supplies the wire protocol, endpoint, and compatibility switches models.dev does not record.
 * @see [Resolve the model catalog](../README.md#resolve-the-model-catalog)
 * @module dsh-llm-pi-ai/synced-models
 */
import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from '@earendil-works/pi-ai'
import type { ModelCatalogListing, ModelCatalogMatch, ModelCatalogParameters, ModelCatalogRoute } from '@deepseek-ai/dsh-model-catalog-models-dev'

/** The parts of the models.dev catalog service that resolving a route reads. */
export interface ModelsDevSource {
  /**
   * The models of one models.dev provider that an agent can use.
   * @param provider - models.dev provider id.
   * @returns the provider's listings; empty for an unknown provider.
   */
  listings(provider: string): readonly ModelCatalogListing[]
  /**
   * The models.dev entry for a model as any provider spells it.
   * @param route - provider and model id.
   * @returns the entry, or null without a match.
   */
  lookup(route: ModelCatalogRoute): ModelCatalogMatch | null
}

/** models.dev provider of each installed route whose id differs there. */
const MODELS_DEV_PROVIDERS: Readonly<Record<string, string>> = {
  'fireworks': 'fireworks-ai',
  'kimi-coding': 'kimi-code-plan-cn',
  'qwen-token-plan': 'alibaba-token-plan',
  'qwen-token-plan-cn': 'alibaba-token-plan-cn',
  'together': 'togetherai',
  'vercel-ai-gateway': 'vercel',
  'zai': 'zai-coding-plan',
  'zai-coding-cn': 'zhipuai-coding-plan',
}

/**
 * The models.dev provider that lists an installed route's models.
 * @param provider - provider route key.
 * @returns the models.dev provider id.
 */
export function modelsDevProvider(provider: string): string {
  return MODELS_DEV_PROVIDERS[provider] ?? provider
}

/** Thinking levels whose wire spelling models.dev lists as an effort value. `off` and `minimal` keep the installed model's answer. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly ModelThinkingLevel[]

/** Levels pi-ai offers only when a model's map spells them. */
const OPT_IN_LEVELS: ReadonlySet<ModelThinkingLevel> = new Set(['xhigh', 'max'])

/**
 * Share of a route's installed models whose thinking levels must equal the models.dev effort values before those
 * values size an added model. Gateways such as Vercel AI Gateway record efforts that pi-ai does not send there.
 */
const EFFORT_AGREEMENT = 0.9

/** Models that models.dev lists for one route and the installed catalog does not. */
export interface SyncedModels {
  /** Every such model a same-family installed model can describe, by id. */
  readonly known: ReadonlyMap<string, Model<Api>>
  /** Ids of the models released no earlier than the newest installed one; the route serves them by default. */
  readonly added: readonly string[]
}

const NONE: SyncedModels = { known: new Map(), added: [] }

/** Whether pi-ai offers one thinking level on a model. */
function offers(model: Model<Api>, level: ModelThinkingLevel): boolean {
  const wire = model.thinkingLevelMap?.[level]
  return model.reasoning && wire !== null && (wire !== undefined || !OPT_IN_LEVELS.has(level))
}

/** Whether models.dev effort values equal pi-ai's levels on nearly all of a route's installed models. */
function effortsAgree(installed: readonly Model<Api>[], listings: ReadonlyMap<string, ModelCatalogListing>): boolean {
  let compared = 0
  let equal = 0
  for (const model of installed) {
    const efforts = listings.get(model.id)?.efforts
    if (efforts === undefined || !model.reasoning) continue
    compared++
    if (EFFORT_LEVELS.every(level => offers(model, level) === efforts.includes(level))) equal++
  }
  return compared > 0 && equal >= compared * EFFORT_AGREEMENT
}

/** The thinking levels of an added model: the sibling's, narrowed and extended to the listed effort values. */
function thinkingLevels(sibling: Model<Api>, efforts: readonly string[] | undefined): ThinkingLevelMap | undefined {
  if (efforts === undefined) return sibling.thinkingLevelMap
  const map: ThinkingLevelMap = { ...sibling.thinkingLevelMap }
  for (const level of EFFORT_LEVELS) {
    if (!efforts.includes(level)) map[level] = null
    else if (map[level] === null || (map[level] === undefined && OPT_IN_LEVELS.has(level))) map[level] = level
  }
  return map
}

/** Newest release first, then id in code-unit order. */
function byRelease(a: ModelCatalogListing, b: ModelCatalogListing): number {
  const left = a.releaseDate ?? ''
  const right = b.releaseDate ?? ''
  if (left !== right) return left < right ? 1 : -1
  return a.id < b.id ? -1 : 1
}

/**
 * The request modalities of a models.dev model.
 * @param parameters - the model's parameters.
 * @returns text, and image when the model takes images.
 */
export function modalitiesOf(parameters: Pick<ModelCatalogParameters, 'image'>): Model<Api>['input'] {
  return parameters.image ? ['text', 'image'] : ['text']
}

/**
 * What models.dev states about a model that the installed catalog does not describe, however the route spells it.
 * @param provider - provider route key.
 * @param id - model id on that route.
 * @param source - the models.dev catalog, when the deployment runs one.
 * @returns the model's parameters, or undefined when models.dev states none.
 */
export function modelsDevParameters(provider: string, id: string, source: ModelsDevSource | undefined): ModelCatalogParameters | undefined {
  return source?.lookup({ provider: modelsDevProvider(provider), model: id })?.entry.parameters
}

/**
 * The thinking levels of a model known only from its models.dev parameters.
 * @param parameters - the model's parameters.
 * @returns the levels its effort values spell, or undefined when it does not reason or lists none.
 */
export function reasoningOf(parameters: ModelCatalogParameters | undefined): { thinkingLevelMap: ThinkingLevelMap } | undefined {
  const { reasoning = false, efforts } = parameters ?? {}
  if (!reasoning || efforts === undefined || !EFFORT_LEVELS.some(level => efforts.includes(level))) return undefined
  const spelling = (level: ModelThinkingLevel): string | null => {
    const wire = level === 'off' ? 'none' : level
    return efforts.includes(wire) ? wire : null
  }
  return { thinkingLevelMap: Object.fromEntries((['off', 'minimal', ...EFFORT_LEVELS] as const).map(level => [level, spelling(level)])) }
}

/**
 * The models models.dev lists for one route beyond the installed catalog.
 *
 * A model is taken over only when the route ships a model of the same models.dev family; the newest one that is not
 * newer than it supplies every field models.dev does not record.
 * @param provider - provider route key.
 * @param installed - the route's installed models by id.
 * @param source - the models.dev catalog, when the deployment runs one.
 * @returns the missing models; empty for a route models.dev does not list.
 */
export function syncedModels(
  provider: string,
  installed: ReadonlyMap<string, Model<Api>>,
  source: ModelsDevSource | undefined,
): SyncedModels {
  const listed = installed.size === 0 ? [] : source?.listings(modelsDevProvider(provider)) ?? []
  if (listed.length === 0) return NONE
  const listings = new Map(listed.map(listing => [listing.id, listing]))
  const siblings = listed.filter(({ id, family }) => family !== undefined && installed.has(id)).sort(byRelease)
  const [newest] = siblings
  if (newest === undefined) return NONE
  const agree = effortsAgree([...installed.values()], listings)
  const known = new Map<string, Model<Api>>()
  const added: string[] = []
  for (const listing of [...listed].sort(byRelease)) {
    if (installed.has(listing.id)) continue
    const released = listing.releaseDate ?? ''
    const sibling = installed.get(siblings.find(({ family, releaseDate = '' }) =>
      family === listing.family && releaseDate <= released)?.id ?? '')
    if (sibling === undefined) continue
    const thinkingLevelMap = thinkingLevels(sibling, agree ? listing.efforts : undefined)
    known.set(listing.id, {
      ...sibling,
      id: listing.id,
      name: listing.name,
      contextWindow: listing.contextWindow,
      maxTokens: listing.maxTokens,
      input: modalitiesOf(listing),
      reasoning: listing.reasoning,
      ...thinkingLevelMap === undefined ? {} : { thinkingLevelMap },
    })
    if (released >= (newest.releaseDate ?? '')) added.push(listing.id)
  }
  return { known, added }
}
