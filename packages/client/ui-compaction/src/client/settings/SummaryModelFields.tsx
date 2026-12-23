/** The model that writes summaries, its reasoning effort, and what happens when it fails. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Switch, useRetryMenu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelCatalogModel } from '@deepseek-ai/dsh-api-settings-controller/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { CompactionSettingsTranslate } from './locales.ts'
import type { ModelCatalogState } from './model-catalog.ts'
import type { ModelNames } from './model-names.ts'
import type { CompactionPageFace, CompactionPageState, SummaryModelChoice } from './page-controller.ts'
import { SelectMenu } from './SelectMenu.tsx'
import { SettingRow } from './SettingRow.tsx'

/** Props of {@link SummaryModelFields}. */
export interface SummaryModelFieldsProps
  extends Pick<CompactionPageFace, 'editSummaryModel' | 'editSummaryEffort' | 'editSummaryFallback' | 'retryCatalog'> {
  readonly state: Pick<CompactionPageState, 'summaryModel' | 'summaryEffort' | 'summaryFallback'>
  readonly catalog: ModelCatalogState
  readonly names: ModelNames
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
}

/** Menu row of a route; a model id can hold any separator. */
function routeKey({ provider, model }: SummaryModelChoice): string {
  return JSON.stringify([provider, model])
}

/** The searchable model menu. */
function ModelMenu({ state, catalog, names, disabled, t, editSummaryModel, retryCatalog }:
Omit<SummaryModelFieldsProps, 'editSummaryEffort' | 'editSummaryFallback'>): ReactNode {
  const [query, setQuery] = useState('')
  const chosen = state.summaryModel
  const routes = useMemo(() => new Map(catalog.groups.flatMap(group => group.models.map((model): [string, SummaryModelChoice] => {
    const route = { provider: group.id, model: model.id }
    return [routeKey(route), route]
  }))), [catalog.groups])
  const indexes = useMemo(() => catalog.groups.map(group => ({
    group,
    index: new TextSearchIndex(group.models, (model: ModelCatalogModel) => ({
      fuzzy: [model.name, model.id, group.name], substring: [model.description],
    })),
  })), [catalog.groups])
  const chosenKey = chosen === undefined ? '' : routeKey(chosen)
  const items = useMemo((): MenuEntry[] => {
    const searching = query.trim() !== ''
    const missing = chosen !== undefined && !routes.has(chosenKey) && !searching
    return [
      ...searching ? [] : [{ id: '', label: t('model.inherit') }],
      ...indexes.flatMap(({ group, index }): MenuEntry[] => {
        const models = index.search(query)
        if (models.length === 0) return []
        return [
          { type: 'label', id: `provider:${group.id}`, text: group.name },
          ...models.map(model => ({ id: routeKey({ provider: group.id, model: model.id }), label: model.name })),
        ]
      }),
      ...missing
        ? [{ type: 'label' as const, id: 'unavailable', text: t('model.unavailable') }, { id: chosenKey, label: `${chosen.provider}/${chosen.model}` }]
        : [],
    ]
  }, [chosen, chosenKey, indexes, query, routes, t])
  const select = useCallback((key: string): void => {
    if (key === chosenKey) return
    // The saved row of an unavailable model is the chosen one, so every other key is listed.
    editSummaryModel(routes.get(key))
  }, [chosenKey, editSummaryModel, routes])
  const menu = useRetryMenu(items, select, {
    failed: catalog.status === 'error',
    loading: catalog.status === 'loading' && catalog.groups.length === 0,
    message: t('model.loadFailed'),
    retryLabel: t('model.retry'),
    loadingLabel: t('model.loading'),
    onRetry: retryCatalog,
  })
  return (
    <SelectMenu
      id="compaction-summary-model"
      label={t('model.label')}
      value={chosen === undefined ? t('model.inherit') : `${names.model(chosen.provider, chosen.model)} · ${names.provider(chosen.provider)}`}
      items={menu.items}
      selected={chosenKey}
      disabled={disabled}
      describedBy="compaction-summary-model-hint"
      search={{ label: t('model.search'), value: query, emptyMessage: t('model.searchEmpty'), onChange: setQuery }}
      footer={menu.footer}
      onSelect={menu.onSelect}
      onFooter={menu.onSelect}
    />
  )
}

/** The efforts the chosen model declares, with the saved one even when the catalog no longer lists it. */
function EffortField({ model, summaryEffort, names, disabled, t, editSummaryEffort }:
Pick<SummaryModelFieldsProps, 'names' | 'disabled' | 't' | 'editSummaryEffort'> & {
  readonly model: SummaryModelChoice
  readonly summaryEffort: string
}): ReactNode {
  const reasoning = names.find(model.provider, model.model)?.reasoning
  const efforts = useMemo(() => {
    const listed = (reasoning?.efforts ?? []).map(effort => ({ id: effort.id, label: effort.name }))
    return summaryEffort === '' || listed.some(effort => effort.id === summaryEffort)
      ? listed
      : [...listed, { id: summaryEffort, label: summaryEffort }]
  }, [reasoning, summaryEffort])
  if (efforts.length === 0) return null
  const none = t('effort.default')
  return (
    <SettingRow title={t('effort.label')} hintId="compaction-summary-effort-hint" hint={t('effort.hint')}>
      <SelectMenu
        id="compaction-summary-effort"
        label={t('effort.label')}
        value={efforts.find(effort => effort.id === summaryEffort)?.label ?? none}
        items={[{ id: '', label: none }, ...efforts]}
        selected={summaryEffort}
        disabled={disabled}
        describedBy="compaction-summary-effort-hint"
        onSelect={editSummaryEffort}
      />
    </SettingRow>
  )
}

/**
 * Render the rows. Effort and fallback apply only to a model other than the conversation's own.
 * @param props - the staged choice, the catalog, and the editors.
 * @returns the rows of the model card.
 */
export function SummaryModelFields(props: SummaryModelFieldsProps): ReactNode {
  const { state, disabled, t, editSummaryFallback } = props
  const toggle = useCallback((checked: boolean): void => { editSummaryFallback(String(checked)) }, [editSummaryFallback])
  return (
    <>
      <SettingRow title={t('model.label')} hintId="compaction-summary-model-hint" hint={t('model.hint')}>
        <ModelMenu {...props} />
      </SettingRow>
      {state.summaryModel === undefined
        ? null
        : (
          <>
            <EffortField
              model={state.summaryModel}
              summaryEffort={state.summaryEffort}
              names={props.names}
              disabled={disabled}
              t={t}
              editSummaryEffort={props.editSummaryEffort}
            />
            <SettingRow title={t('fallback.label')} hintId="compaction-summary-fallback-hint" hint={t('fallback.hint')}>
              <Switch checked={state.summaryFallback.text === 'true'} label={t('fallback.label')} disabled={disabled} onChange={toggle} />
            </SettingRow>
          </>
        )}
    </>
  )
}
