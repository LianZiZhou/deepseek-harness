/** The models agents may choose, as a selection list: how they are matched, grouped, and drawn, and its copy. */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import {
  ChoiceMenu, EVERY_ITEM, FailureNotice, isNarrowed, PageRowsSkeleton, SelectionList, useRetryNotice,
  type MenuEntry, type SelectionLineState, type SelectionListCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { GroupHeader, ModelRow } from './SubagentModelRows.tsx'
import {
  groupModels, matchModels, MODEL_LIST_RULES, selectionState, startsFolded,
  type ModelListBasis, type ModelListConditions, type ModelListGroup, type ModelListGrouping,
} from './model-list.ts'
import type {
  SubagentModelCandidate, SubagentModelSelectionCardFace, SubagentModelSelectionCardState,
} from './subagent-model-selection-card-controller.ts'
import css from './SubagentModelSelectionFields.module.css'

/** Plain state and actions supplied by the model-selection fields. */
export type SubagentModelListProps = PropsLocale<'settings.subagent'>
  & Pick<SubagentModelSelectionCardFace, 'selectModels' | 'retryCatalog'>
  & { readonly state: SubagentModelSelectionCardState }

/** Models up to which the list shows no search, filters, or grouping. */
const PLAIN_UP_TO = 4
const SKELETON_ROWS = 4
const GROUPINGS: readonly ModelListGrouping[] = ['provider', 'vendor']

function withDefault(keys: ReadonlySet<string>, defaultKey: string | undefined): ReadonlySet<string> {
  return defaultKey === undefined || keys.has(defaultKey) ? keys : new Set([...keys, defaultKey])
}

/** The list's copy in the page's language. */
function listCopy(t: SubagentModelListProps['t']): SelectionListCopy {
  return {
    search: t('subagentModelListSearch'), filter: t('subagentModelListFilter'),
    scope: t('subagentModelListScope'), scopeAll: t('subagentModelListScopeAll'), scopeSelected: t('subagentModelListScopeSelected'),
    openAll: t('subagentModelListOpenAll'), foldAll: t('subagentModelListFoldAll'), selectAll: t('subagentModelListSelectAll'),
    selectResults: count => t('subagentModelListSelectResults', { count: String(count) }),
    selectedCount: count => t('subagentModelListSelectedCount', { count: String(count) }),
    invert: t('subagentModelListInvert'), clear: t('subagentModelListClear'), rangeHint: t('subagentModelListRangeHint'),
    noMatch: t('subagentModelListNoMatch'), clearConditions: t('subagentModelListClearConditions'),
    noneSelected: t('subagentModelListNoneSelected'), showAll: t('subagentModelListShowAll'),
    keys: t('subagentModelListKeys'), keyClick: t('subagentModelListKeyClick'), keySpace: t('subagentModelListKeySpace'),
    keyRange: t('subagentModelListKeyRange'), keyRangeRow: t('subagentModelListKeyRangeRow'), keyToggle: t('subagentModelListKeyToggle'),
    keyAll: t('subagentModelListKeyAll'), keyUndo: t('subagentModelListKeyUndo'), keyMove: t('subagentModelListKeyMove'),
    keyFold: t('subagentModelListKeyFold'), keySearch: t('subagentModelListKeySearch'),
  }
}

/**
 * Render the models agents may choose.
 * @param props - the card state, its locale, and the actions that stage a selection and reload the catalog.
 * @returns the list, or the state that stands in for it.
 */
export function SubagentModelList({ state, t, selectModels: stage, retryCatalog }: SubagentModelListProps): ReactNode {
  const { candidates, defaultKey, draftGeneration } = state
  // The default is always authorized: it shows as selected and saved, and the controller leaves its own grant alone.
  const selectedKeys = useMemo(() => withDefault(state.selectedKeys, defaultKey), [state.selectedKeys, defaultKey])
  const savedKeys = useMemo(() => withDefault(state.savedKeys, defaultKey), [state.savedKeys, defaultKey])
  const [conditions, setConditions] = useState<ModelListConditions>(EVERY_ITEM)
  const [grouping, setGrouping] = useState<ModelListGrouping>('provider')
  const [basis, setBasis] = useState<ModelListBasis & { readonly generation: number }>(
    { selected: selectedKeys, saved: savedKeys, generation: draftGeneration },
  )
  if (basis.generation !== draftGeneration) setBasis({ selected: selectedKeys, saved: savedKeys, generation: draftGeneration })

  const copy = useMemo(() => listCopy(t), [t])
  const index = useMemo(() => new TextSearchIndex(candidates, model => ({
    fuzzy: [model.modelName, model.model, model.providerName, model.vendor], substring: [model.description],
  })), [candidates])
  const narrowed = isNarrowed(conditions)
  // Ticking a model leaves the result alone: a row cleared under "selected" stays until the conditions change.
  const result = useMemo(() => matchModels(index, conditions, basis), [index, conditions, basis])
  const { catalogFailures, catalogLoaded } = state
  const groups = useMemo(
    () => groupModels(result, { candidates, catalogFailures, catalogLoaded }, grouping, {
      narrowed, unknownVendor: t('subagentModelListUnknownVendor'), stale: t('subagentModelSelectionUnavailableGroup'),
    }),
    [result, candidates, catalogFailures, catalogLoaded, grouping, narrowed, t],
  )
  const starts = useCallback((group: ModelListGroup) => startsFolded(group, candidates.length), [candidates.length])
  const narrow = useCallback((next: Partial<ModelListConditions>): void => {
    setConditions(previous => ({ ...previous, ...next }))
    setBasis({ selected: selectedKeys, saved: savedKeys, generation: draftGeneration })
  }, [selectedKeys, savedKeys, draftGeneration])
  const arrange = useCallback((chosen: string): void => {
    // The groups of the other arrangement start without folds or a range of their own.
    narrow({})
    setGrouping(chosen === 'vendor' ? 'vendor' : 'provider')
  }, [narrow])

  const { catalogStatus } = state
  const header = useCallback((group: ModelListGroup, line: SelectionLineState & { readonly folded: boolean }): ReactNode => {
    const chosen = group.items.filter(model => selectedKeys.has(model.key))
    return (
      <GroupHeader {...line} group={group} state={selectionState(group.items, selectedKeys)} selected={chosen.length}
        summary={line.folded ? chosen.map(model => model.modelName).join(', ') : ''} retrying={catalogStatus === 'loading'}
        onRetry={retryCatalog} t={t} />
    )
  }, [selectedKeys, catalogStatus, retryCatalog, t])
  const severalMakers = useMemo(
    () => new Set(groups.filter(group => new Set(group.items.flatMap(model => model.vendor ?? [])).size > 1)), [groups],
  )
  const row = useCallback((model: SubagentModelCandidate, group: ModelListGroup, line: SelectionLineState): ReactNode => (
    <ModelRow key={model.key} {...line} model={model} checked={selectedKeys.has(model.key)} isDefault={model.key === defaultKey}
      stale={group.kind === 'stale'} owner={group.kind !== 'listed' ? undefined
        : grouping === 'vendor' ? model.providerName : severalMakers.has(group) ? model.vendor ?? '' : undefined} t={t} />
  ), [selectedKeys, defaultKey, grouping, severalMakers, t])

  const notice = useRetryNotice(
    state.catalogStatus === 'error' ? t('subagentModelSelectionLoadFailed') : undefined, state.catalogStatus === 'loading', retryCatalog,
  )
  const { message, ...retry } = notice
  const failure = message === undefined ? null
    : <FailureNotice message={message} retryLabel={t('subagentModelSelectionRetry')} role="status" {...retry} />
  if (!catalogLoaded && state.catalogStatus !== 'error' && message === undefined) {
    return <PageRowsSkeleton label={t('subagentModelSelectionLoading')} rows={SKELETON_ROWS} />
  }
  if (candidates.length === 0 && catalogFailures.length === 0) {
    return failure ?? <p className={css.notice}>{t('subagentModelSelectionEmpty')}</p>
  }
  const filters: readonly MenuEntry[] = [
    { type: 'label', id: 'capabilities', text: t('subagentModelListCapabilities') },
    { id: 'reasoning', label: t('subagentModelListReasoning') },
    { id: 'images', label: t('subagentModelListImages') },
    { type: 'separator', id: 'draft' },
    { id: 'changed', label: t('subagentModelListChanged') },
  ]
  return (
    <SelectionList label={t('subagentModelSelectionAllowed')} copy={copy} groups={groups} rules={MODEL_LIST_RULES}
      selected={selectedKeys} onSelect={stage} generation={draftGeneration} locked={!state.writable || state.saving}
      conditions={conditions} onNarrow={narrow} startsFolded={starts}
      result={{ total: result.length, selected: result.filter(model => selectedKeys.has(model.key)).length }}
      toolbar={candidates.length > PLAIN_UP_TO || narrowed ? {
        total: candidates.length, selected: selectedKeys.size, filters,
        order: (
          <ChoiceMenu bare label={t('subagentModelListGrouping')} value={t(`subagentModelListBy.${grouping}`)} selected={grouping}
            items={GROUPINGS.map(value => ({ id: value, label: t(`subagentModelListBy.${value}`) }))} onSelect={arrange} />
        ),
      } : undefined}
      renderHeader={header} renderRow={row}
    >
      {failure}
    </SelectionList>
  )
}
