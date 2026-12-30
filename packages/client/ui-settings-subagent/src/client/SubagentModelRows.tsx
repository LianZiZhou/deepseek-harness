/** What the subagent model list writes on its lines: a provider or vendor, and a model. */

import { memo, useId, type ReactNode } from 'react'
import {
  Button, SelectionListHeader, SelectionListMark, SelectionListNote, SelectionListRow, Tag,
  type SelectionLineState, type SelectionState,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelListGroup } from './model-list.ts'
import type { SubagentModelCandidate } from './subagent-model-selection-card-controller.ts'

/** Props every line shares. */
type LineProps = PropsLocale<'settings.subagent'> & SelectionLineState

/** Props of {@link GroupHeader}. */
export interface GroupHeaderProps extends LineProps {
  readonly group: ModelListGroup
  readonly folded: boolean
  readonly state: SelectionState
  readonly selected: number
  /** Names of the selected models a folded group hides. */
  readonly summary: string
  readonly retrying: boolean
  readonly onRetry: () => void
}

/**
 * Render a group's header.
 * @param props - the group, its selection and fold state, and the retry of a failed provider.
 * @returns the header as a level-one tree item.
 */
export const GroupHeader = memo(function GroupHeader({
  group, folded, state, selected, summary, retrying, onRetry, t, ...line
}: GroupHeaderProps): ReactNode {
  const failureId = useId()
  const total = group.items.length
  const filled = total === 0 ? {} : { state, folded, count: selected === 0 || selected === total ? String(total) : `${selected} / ${total}` }
  return (
    <SelectionListHeader {...line} {...filled} id={group.id} name={group.name}
      label={t('subagentModelListGroup', { name: group.name, selected: String(selected), total: String(total) })}
      describedBy={group.failure === undefined ? undefined : failureId}
    >
      {group.failure === undefined ? null : (
        <>
          <SelectionListNote kind="failure" id={failureId}>{t('subagentModelListFailed', { reason: group.failure })}</SelectionListNote>
          <Button variant="outline" size="sm" disabled={retrying} aria-label={t('subagentModelListRetry', { name: group.name })} onClick={onRetry}>
            {t('subagentModelSelectionRetry')}
          </Button>
        </>
      )}
      {group.kind === 'stale' ? <SelectionListNote kind="explain">{t('subagentModelListStaleHint')}</SelectionListNote> : null}
      {group.kind === 'listed' && folded && summary !== '' ? <SelectionListNote kind="summary">{summary}</SelectionListNote> : null}
    </SelectionListHeader>
  )
})

/** Props of {@link ModelRow}. */
export interface ModelRowProps extends LineProps {
  readonly model: SubagentModelCandidate
  readonly checked: boolean
  /** Whether subagents use this model when none is named. */
  readonly isDefault: boolean
  /** What the header leaves open: the maker under a provider that serves several, or the provider under a maker. */
  readonly owner: string | undefined
  /** Show the provider in place of the id, for a route no provider lists. */
  readonly stale: boolean
}

/**
 * Render one model.
 * @param props - the model, its selection, and what its group leaves open.
 * @returns the row as a level-two tree item.
 */
export const ModelRow = memo(function ModelRow({ model, checked, isDefault, owner, stale, t, ...line }: ModelRowProps): ReactNode {
  const detail = stale ? model.providerName : model.model === model.modelName ? '' : model.model
  const label = [
    model.modelName, isDefault ? t('subagentModelListDefault') : '', model.badge?.text, detail, owner,
    model.images ? t('subagentModelListImagesTag') : '', model.reasoning ? t('subagentModelListReasoningTag') : '',
  ].filter(Boolean).join(', ')
  return (
    <SelectionListRow {...line} id={model.key} name={model.modelName} label={label} checked={checked} detail={detail} owner={owner}
      tags={[
        ...isDefault ? [<Tag key="default" tone="neutral">{t('subagentModelListDefault')}</Tag>] : [],
        ...model.badge === undefined ? [] : [<Tag key="badge" tone={model.badge.tone}>{model.badge.text}</Tag>],
      ]}
    >
      <SelectionListMark hidden={!model.images}>{t('subagentModelListImagesTag')}</SelectionListMark>
      <SelectionListMark hidden={!model.reasoning}>{t('subagentModelListReasoningTag')}</SelectionListMark>
    </SelectionListRow>
  )
})
