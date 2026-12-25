/** Which models the subagent model list shows, how it groups them, and what one selection step changes. */

import type { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { SubagentModelCandidate, SubagentModelSelectionCardState } from './subagent-model-selection-card-controller.ts'

/** Whether the list shows every model or only the selected ones. */
export type ModelListScope = 'all' | 'selected'

/** One condition of the filter menu; chosen conditions all apply. */
export type ModelListFacet = 'reasoning' | 'images' | 'changed'

/** What a group header stands for: the provider that serves the models, or their maker. */
export type ModelListGrouping = 'provider' | 'vendor'

/** What the user asked the list to show. */
export interface ModelListConditions {
  readonly query: string
  readonly scope: ModelListScope
  readonly facets: ReadonlySet<ModelListFacet>
}

/** The selections that the scope and the unsaved-changes filter compare against. */
export interface ModelListBasis {
  readonly selected: ReadonlySet<string>
  readonly saved: ReadonlySet<string>
}

/** Models under one header. */
export interface ModelListGroup {
  readonly id: string
  /** `failed` is a provider whose catalog request failed; `stale` holds stored routes no provider lists. */
  readonly kind: 'listed' | 'failed' | 'stale'
  readonly name: string
  /** The provider's own error, on a `failed` group. */
  readonly failure?: string
  readonly models: readonly SubagentModelCandidate[]
}

/** One line of the list in display order: a header, or a model of an open group. */
export interface ModelListItem {
  /** The group's id or the model's key. */
  readonly id: string
  readonly group: ModelListGroup
  readonly model?: SubagentModelCandidate
}

/** How much of a set of models is selected. */
export type SelectionState = 'none' | 'some' | 'all'

/** Listed models up to which every group starts open. */
const OPEN_UP_TO = 20
/** Models in one group above which it starts folded in a longer list. */
const FOLD_ABOVE = 8
/** Listed models above which every listed group starts folded, because many small groups fill several screens as well. */
const FOLD_ALL_ABOVE = 100

/**
 * Report whether the conditions can hide a model.
 * @param conditions - the current search, scope, and filters.
 * @returns whether any of them is set.
 */
export function isNarrowed(conditions: ModelListConditions): boolean {
  return conditions.query.trim() !== '' || conditions.scope !== 'all' || conditions.facets.size > 0
}

/**
 * Select the models that meet every condition.
 * @param index - search index over all candidates.
 * @param conditions - the current search, scope, and filters.
 * @param basis - the selections the scope and the unsaved-changes filter compare against.
 * @returns the matching models, best search match first.
 */
export function matchModels(
  index: TextSearchIndex<SubagentModelCandidate>, conditions: ModelListConditions, basis: ModelListBasis,
): readonly SubagentModelCandidate[] {
  const { query, scope, facets } = conditions
  return index.search(query).filter(({ key, reasoning, images }) => (
    (scope === 'all' || basis.selected.has(key))
    && (!facets.has('reasoning') || reasoning)
    && (!facets.has('images') || images)
    && (!facets.has('changed') || basis.selected.has(key) !== basis.saved.has(key))
  ))
}

/**
 * Put models under their headers: providers that failed first, because they need an action, then the listed groups, then
 * stored routes no provider lists.
 * @param models - the models to show, in the order each group keeps.
 * @param state - the card's candidates, whose order the provider groups follow, and the catalog's failures.
 * @param grouping - what a header stands for.
 * @param options - `narrowed` hides failed providers without a matching model; the names label groups without a name of their own.
 * @returns the groups in display order; only failed providers can be empty.
 */
export function groupModels(
  models: readonly SubagentModelCandidate[],
  state: Pick<SubagentModelSelectionCardState, 'candidates' | 'catalogFailures' | 'catalogLoaded'>,
  grouping: ModelListGrouping,
  options: { readonly narrowed: boolean; readonly unknownVendor: string; readonly stale: string },
): readonly ModelListGroup[] {
  const failures = new Map(state.catalogFailures.map(failure => [failure.id, failure]))
  const members = new Map<string, SubagentModelCandidate[]>()
  // Before the first catalog, no stored route is known to be missing.
  const listed = (model: SubagentModelCandidate): boolean => model.available || !state.catalogLoaded
  const idOf = (model: SubagentModelCandidate): string => {
    if (!listed(model)) return failures.has(model.provider) ? `failed:${model.provider}` : 'stale'
    return grouping === 'vendor' ? `vendor:${model.vendor ?? ''}` : `provider:${model.provider}`
  }
  for (const model of models) {
    const id = idOf(model)
    const group = members.get(id)
    if (group === undefined) members.set(id, [model])
    else group.push(model)
  }
  const failed = state.catalogFailures.flatMap(({ id, name, message }): ModelListGroup[] => {
    const held = members.get(`failed:${id}`) ?? []
    return held.length === 0 && options.narrowed ? [] : [{ id: `failed:${id}`, kind: 'failed', name, failure: message, models: held }]
  })
  const names = new Map<string, string>()
  for (const model of state.candidates) {
    if (listed(model)) names.set(idOf(model), grouping === 'vendor' ? model.vendor ?? options.unknownVendor : model.providerName)
  }
  // Makers sort by name with the unknown ones last; providers keep the chat model menu's order.
  const order = grouping === 'vendor'
    ? [...names].toSorted(([a, left], [b, right]) => Number(a === 'vendor:') - Number(b === 'vendor:') || left.localeCompare(right))
    : [...names]
  const stale = members.get('stale')
  return [
    ...failed,
    ...order.flatMap(([id, name]): ModelListGroup[] => {
      const held = members.get(id)
      return held === undefined ? [] : [{ id, kind: 'listed', name, models: held }]
    }),
    ...stale === undefined ? [] : [{ id: 'stale', kind: 'stale' as const, name: options.stale, models: stale }],
  ]
}

/**
 * Decide whether a group nobody folded or opened starts folded.
 * @param group - the group.
 * @param total - number of models in the whole list.
 * @returns whether its models start hidden, which keeps a long list readable as an overview.
 */
export function startsFolded(group: ModelListGroup, total: number): boolean {
  return (total > OPEN_UP_TO && group.models.length > FOLD_ABOVE) || (total > FOLD_ALL_ABOVE && group.kind === 'listed')
}

/**
 * Flatten the groups into the lines on screen.
 * @param groups - the groups in display order.
 * @param folded - whether a group's models are hidden.
 * @returns each header followed by the models of an open group.
 */
export function listItems(groups: readonly ModelListGroup[], folded: (group: ModelListGroup) => boolean): readonly ModelListItem[] {
  return groups.flatMap((group): ModelListItem[] => [
    { id: group.id, group },
    ...folded(group) ? [] : group.models.map(model => ({ id: model.key, group, model })),
  ])
}

/**
 * Collect the models between two lines, both included. A header stands for its whole group when it is one of the two
 * ends or is folded, so a range never skips models it passes over.
 * @param items - the lines on screen.
 * @param from - id of one end.
 * @param to - id of the other end.
 * @returns the models in display order; empty when an end is not on screen.
 */
export function modelsBetween(items: readonly ModelListItem[], from: string, to: string): readonly SubagentModelCandidate[] {
  const ends = [items.findIndex(item => item.id === from), items.findIndex(item => item.id === to)]
  const start = Math.min(...ends)
  if (start < 0) return []
  const range = items.slice(start, Math.max(...ends) + 1)
  const shown = new Set(items.flatMap(item => item.model === undefined ? [] : [item.group.id]))
  const models = range.flatMap(({ id, group, model }) => {
    if (model !== undefined) return [model]
    return id === from || id === to || !shown.has(group.id) ? group.models : []
  })
  return [...new Set(models)]
}

/**
 * Select or clear models. Selecting passes over routes no provider lists, unless nothing else was named, because a bulk
 * step must not authorize a route that cannot run.
 * @param selected - the current selection.
 * @param models - the models to change.
 * @param include - whether to select them.
 * @returns the new selection.
 */
export function selectModels(
  selected: ReadonlySet<string>, models: readonly SubagentModelCandidate[], include: boolean,
): ReadonlySet<string> {
  const next = new Set(selected)
  const some = models.some(model => model.available)
  for (const model of models) {
    if (!include) next.delete(model.key)
    else if (model.available || !some) next.add(model.key)
  }
  return next
}

/**
 * Swap the selection of models: selected ones are cleared, and listed ones that were not selected are added.
 * @param selected - the current selection.
 * @param models - the models to change.
 * @returns the new selection.
 */
export function invertModels(selected: ReadonlySet<string>, models: readonly SubagentModelCandidate[]): ReadonlySet<string> {
  const next = new Set(selected)
  for (const model of models) {
    if (selected.has(model.key)) next.delete(model.key)
    else if (model.available) next.add(model.key)
  }
  return next
}

/**
 * Tell how much of a set of models is selected. Routes no provider lists do not keep it from being complete, because
 * selecting everything passes over them.
 * @param models - the models of a group or of the whole result.
 * @param selected - the current selection.
 * @returns the state a three-state checkbox shows.
 */
export function selectionState(models: readonly SubagentModelCandidate[], selected: ReadonlySet<string>): SelectionState {
  if (!models.some(model => selected.has(model.key))) return 'none'
  const listed = models.filter(model => model.available)
  return (listed.length > 0 ? listed : models).every(model => selected.has(model.key)) ? 'all' : 'some'
}
