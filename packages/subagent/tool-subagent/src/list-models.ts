/** Model-facing discovery of LLM routes available to child Agents. */

import type { Context } from '@deepseek-ai/cordis'
import type LlmRuntime from '@deepseek-ai/dsh-llm'
import type { LlmProviderInfo } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { parentAgentOptionsForDelegation, SubagentError } from '@deepseek-ai/dsh-subagent'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ModelSelectionPolicy } from './model-selection.ts'
import type {} from './model-selection-settings.ts'
import { hasText } from './model-selection.ts'

interface ListSubagentModelsRequest {
  readonly provider?: string
  readonly model?: string
  readonly query?: string
  readonly allProviders?: boolean
}

/** One model entry together with the provider it came from. */
interface ProviderModel {
  readonly provider: string
  readonly model: { id: string; name: string; description?: string }
}

/** Resolve one registered provider with a model-correctable diagnostic. */
function registeredProvider(
  llm: LlmRuntime,
  policy: ModelSelectionPolicy,
  providerId: string,
): LlmProviderInfo {
  const providers = llm.listProviders()
  const provider = providers.find(candidate => candidate.id === providerId)
  if (provider !== undefined) return provider
  const available = providers
    .filter(candidate => policy.routes.some(route => route.provider === candidate.id))
    .map(candidate => candidate.id)
    .join(', ') || '(none)'
  throw new SubagentError(`LLM provider "${providerId}" is not registered; available providers: ${available}`, 'LLM_PROVIDER_NOT_FOUND')
}

/** Render one advertised or resolved model. */
function modelLine(provider: string, model: { id: string; name: string; description?: string }): string {
  return `${provider}/${model.id} — ${model.name}${model.description === undefined ? '' : `: ${model.description}`}`
}

/** Lowercase letters and digits only, so `GPT 5`, `gpt-5`, and `gpt_5` compare equal. */
function searchKey(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Whether every whitespace-separated query term occurs in the provider or model identity.
 * @param terms - normalized query terms; empty matches every entry.
 */
function matchesQuery(terms: readonly string[], provider: LlmProviderInfo, entry: ProviderModel): boolean {
  const haystack = searchKey(`${provider.id} ${provider.name} ${entry.model.id} ${entry.model.name}`)
  return terms.every(term => haystack.includes(term))
}

/** Normalized non-empty query terms. */
function queryTerms(query: string | undefined): string[] {
  return (query ?? '').split(/\s+/u).map(searchKey).filter(term => term.length > 0)
}

/** Read the authorized models of one registered provider. */
async function authorizedModels(
  llm: LlmRuntime,
  provider: LlmProviderInfo,
  allowedRoutes: ModelSelectionPolicy['routes'],
  selectionEnabled: boolean,
  signal: AbortSignal,
): Promise<ProviderModel[]> {
  // Without an enabled setting, the only allowed route is the parent route, which the catalog may omit.
  const models = selectionEnabled
    ? (await llm.listModels(provider.id)).filter(model => allowedRoutes.some(route => route.model === model.id))
    : await Promise.all(allowedRoutes.map(route => llm.resolveModelInfo(provider.id, route.model, signal)))
  signal.throwIfAborted()
  return models.map(model => ({ provider: provider.id, model }))
}

/**
 * Search every authorized registered provider. One provider's catalog failure
 * is reported in the result instead of hiding the other providers' matches.
 */
async function searchAllProviders(
  llm: LlmRuntime,
  policy: ModelSelectionPolicy,
  selectionEnabled: boolean,
  query: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  const providers = llm.listProviders()
    .filter(provider => policy.routes.some(route => route.provider === provider.id))
  if (providers.length === 0) return '(no LLM providers)'
  const terms = queryTerms(query)
  const results = await Promise.all(providers.map(async (provider) => {
    const routes = policy.routes.filter(route => route.provider === provider.id)
    try {
      return { provider, models: await authorizedModels(llm, provider, routes, selectionEnabled, signal) }
    } catch (error) {
      return { provider, error }
    }
  }))
  signal.throwIfAborted()
  const lines: string[] = []
  const failures: string[] = []
  for (const result of results) {
    if ('error' in result) {
      const { error } = result
      failures.push(`(${result.provider.id}: model listing failed: ${error instanceof Error ? error.message : String(error)})`)
      continue
    }
    for (const entry of result.models) {
      if (matchesQuery(terms, result.provider, entry)) lines.push(modelLine(entry.provider, entry.model))
    }
  }
  const searched = `Searched providers: ${providers.map(provider => provider.id).join(', ')}`
  const body = lines.length > 0
    ? lines.join('\n')
    : query === undefined ? '(no advertised models)' : `(no authorized models match "${query}")`
  return [body, ...failures, searched].join('\n')
}

/** Read the requested provider, allowed models, or exact-model efforts. */
async function listSubagentModels(
  ctx: Context,
  request: ListSubagentModelsRequest,
  exec: ToolRunContext,
): Promise<string> {
  if (exec.agent === undefined) throw new ToolContextUnavailableError('list_subagent_models requires a calling agent')
  const routes = ctx.get('subagentModelSelection')?.allowedRoutes()
  let policy = routes === undefined ? undefined : { routes }
  const selectionEnabled = policy !== undefined
  if (policy === undefined) {
    const { provider, model } = parentAgentOptionsForDelegation(exec.agent)
    if (provider === undefined || model === undefined) {
      throw new ToolContextUnavailableError('cannot discover child LLM routes without a parent provider and model')
    }
    policy = { routes: [{ provider, model }] }
  }
  const { signal } = exec
  const llm = ctx.get('llm')
  if (llm === undefined) {
    throw new ToolContextUnavailableError('cannot discover child LLM routes because the `llm` service is unavailable')
  }
  if (request.model !== undefined && request.provider === undefined) {
    throw new ToolArgsError(['`model` requires `provider`'])
  }
  if (request.model !== undefined && request.query !== undefined) {
    throw new ToolArgsError(['`query` cannot be combined with an exact `model`'])
  }
  if (request.allProviders === true && request.provider !== undefined) {
    throw new ToolArgsError(['`all_providers` cannot be combined with `provider`; omit `provider` to search every provider'])
  }
  if (request.provider === undefined && (request.allProviders === true || request.query !== undefined)) {
    return searchAllProviders(llm, policy, selectionEnabled, request.query, signal)
  }
  if (request.provider === undefined) {
    const providers = llm.listProviders()
      .filter(provider => policy.routes.some(route => route.provider === provider.id))
    return providers.length === 0
      ? '(no LLM providers)'
      : providers.map(provider => `${provider.id} — ${provider.name}`).join('\n')
  }
  const allowedRoutes = policy.routes.filter(route => route.provider === request.provider)
  if (allowedRoutes.length === 0) {
    throw new SubagentError(`LLM provider "${request.provider}" is not allowed by the current subagent model selection setting`, 'MODEL_ROUTE_NOT_ALLOWED')
  }
  const provider = registeredProvider(llm, policy, request.provider)
  if (request.model === undefined) {
    const terms = queryTerms(request.query)
    const models = (await authorizedModels(llm, provider, allowedRoutes, selectionEnabled, signal))
      .filter(entry => matchesQuery(terms, provider, entry))
    if (models.length > 0) return models.map(entry => modelLine(entry.provider, entry.model)).join('\n')
    return request.query === undefined
      ? `(no advertised models for ${provider.id})`
      : `(no authorized models for ${provider.id} match "${request.query}"; omit \`provider\` to search every provider)`
  }
  if (!allowedRoutes.some(route => route.model === request.model)) {
    throw new SubagentError(`child LLM route "${provider.id}/${request.model}" is not allowed by the current subagent model selection setting`, 'MODEL_ROUTE_NOT_ALLOWED')
  }
  const model = await llm.resolveModelInfo(provider.id, request.model, signal)
  const efforts = model.reasoning?.efforts.map(effort => (
    `${effort.id}${model.reasoning?.defaultEffort === effort.id ? ' (default)' : ''} — ${effort.name}`
    + (effort.description === undefined ? '' : `: ${effort.description}`)
  )).join('\n') || '(no advertised reasoning efforts)'
  return `${modelLine(provider.id, model)}\nReasoning efforts:\n${efforts}`
}

/**
 * Register discovery of the child models the Host setting authorizes.
 * @param ctx - Context carrying the tool registry, LLM service, and optional Host model-selection setting.
 */
export function registerListSubagentModels(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'list_subagent_models',
    environment: 'independent',
    description:
      'Inspect the routes available for explicit subagent model selection. Each model line is `provider/model — name`. '
      + 'To find a model when you do not know its provider, pass `query` without `provider`: it searches every authorized provider. '
      + 'No arguments: authorized providers. `all_providers: true`: every authorized model of every provider. '
      + '`provider`: that provider\'s authorized models. `provider` + `model`: that model and its reasoning efforts.',
    parameters: {
      query: {
        type: 'string',
        description: 'Words matched against provider and model ids and names, ignoring case, spaces, and punctuation; '
          + 'every word must match. Searches all providers unless `provider` is set.',
      },
      all_providers: {
        type: 'boolean',
        description: 'List or search models of every authorized provider; cannot be combined with `provider`.',
      },
      provider: {
        type: 'string',
        description: 'Provider id from the no-argument listing; limits the listing or `query` to that provider.',
      },
      model: {
        type: 'string',
        description: 'Exact model id; requires provider.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, result) => [{ type: 'text', text: result }],
    },
    // Route and model metadata reads do not mutate parent-agent state.
    isConcurrencySafe: () => true,
    execute(args, exec) {
      return listSubagentModels(ctx, {
        ...hasText(args.provider) ? { provider: args.provider } : {},
        ...hasText(args.model) ? { model: args.model } : {},
        ...hasText(args.query) && queryTerms(args.query).length > 0 ? { query: args.query.trim() } : {},
        ...args.all_providers === true ? { allProviders: true } : {},
      }, exec)
    },
  }))
}
