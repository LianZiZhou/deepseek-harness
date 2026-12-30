/** Display names of the catalog's providers and models. */

import type { ModelCatalogModel, ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'

/** Looks names up by id; an id the catalog does not list is its own name. */
export interface ModelNames {
  /** Every listed provider in catalog order. */
  readonly providers: readonly Pick<ModelProviderGroup, 'id' | 'name'>[]
  readonly provider: (provider: string) => string
  readonly model: (provider: string, model: string) => string
  /** Find a listed model. */
  readonly find: (provider: string, model: string) => ModelCatalogModel | undefined
}

/**
 * Index the names of a catalog.
 * @param groups - catalog groups.
 * @returns the lookup.
 */
export function modelNames(groups: readonly ModelProviderGroup[]): ModelNames {
  const byProvider = new Map(groups.map(group => [group.id, group]))
  const find = (provider: string, model: string): ModelCatalogModel | undefined =>
    byProvider.get(provider)?.models.find(candidate => candidate.id === model)
  return {
    providers: groups,
    provider: provider => byProvider.get(provider)?.name ?? provider,
    model: (provider, model) => find(provider, model)?.name ?? model,
    find,
  }
}
