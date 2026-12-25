/** Lines of the subagent model list: a three-state group header and a model. The list handles their clicks and keys. */

import { memo, useId, type ReactNode } from 'react'
import {
  Button, CheckboxMark, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelListGroup, SelectionState } from './model-list.ts'
import type { SubagentModelCandidate } from './subagent-model-selection-card-controller.ts'
import css from './SubagentModelList.module.css'

const CHECKED = { none: false, some: 'mixed', all: true } as const

/** Props every line shares. */
interface LineProps extends PropsLocale<'settings.subagent'> {
  /** Whether the line is the list's one tab stop. */
  readonly tabbable: boolean
  /** Whether a Shift+click here and now would reach the line. */
  readonly ranged: boolean
}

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
  group, folded, state, selected, summary, retrying, onRetry, tabbable, ranged, t,
}: GroupHeaderProps): ReactNode {
  const failureId = useId()
  const total = group.models.length
  const Chevron = folded ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
  return (
    <div role="treeitem" className={css.head} data-item={group.id} data-ranged={ranged || undefined}
      aria-level={1} aria-selected={false} {...total === 0 ? {} : { 'aria-checked': CHECKED[state], 'aria-expanded': !folded }} tabIndex={tabbable ? 0 : -1}
      aria-label={t('subagentModelListGroup', { name: group.name, selected: String(selected), total: String(total) })}
      aria-describedby={group.failure === undefined ? undefined : failureId}
    >
      <span className={css.check} data-check="">{total === 0 ? null : <CheckboxMark checked={CHECKED[state]} />}</span>
      <span className={css.title}>
        <span className={css.groupName}>{group.name}</span>
        {total === 0 ? null : (
          <>
            <span className={css.count}>{selected === 0 || selected === total ? total : `${selected} / ${total}`}</span>
            <Chevron size={14} className={css.chevron} aria-hidden="true" />
          </>
        )}
      </span>
      {group.failure === undefined ? null : (
        <>
          <span id={failureId} className={css.failure}>{t('subagentModelListFailed', { reason: group.failure })}</span>
          <Button variant="outline" size="sm" disabled={retrying} aria-label={t('subagentModelListRetry', { name: group.name })} onClick={onRetry}>
            {t('subagentModelSelectionRetry')}
          </Button>
        </>
      )}
      {group.kind === 'stale' ? <span className={css.explain}>{t('subagentModelListStaleHint')}</span> : null}
      {group.kind === 'listed' && folded && summary !== '' ? <span className={css.summary}>{summary}</span> : null}
    </div>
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
export const ModelRow = memo(function ModelRow({
  model, checked, isDefault, owner, stale, tabbable, ranged, t,
}: ModelRowProps): ReactNode {
  const detail = stale ? model.providerName : model.model === model.modelName ? '' : model.model
  const label = [
    model.modelName, isDefault ? t('subagentModelListDefault') : '', model.badge?.text, detail, owner,
    model.images ? t('subagentModelListImagesTag') : '', model.reasoning ? t('subagentModelListReasoningTag') : '',
  ].filter(Boolean).join(', ')
  return (
    <div role="treeitem" className={css.row} data-item={model.key} data-ranged={ranged || undefined}
      aria-level={2} aria-checked={checked} aria-selected={false} aria-label={label} tabIndex={tabbable ? 0 : -1}
    >
      <span className={css.check}><CheckboxMark checked={checked} /></span>
      <span className={css.main}>
        <span className={css.name}>
          <span className={css.nameText} title={model.modelName}>{model.modelName}</span>
          {isDefault ? <span className={css.tag}><Tag tone="neutral">{t('subagentModelListDefault')}</Tag></span> : null}
          {model.badge === undefined ? null : <span className={css.tag}><Tag tone={model.badge.tone}>{model.badge.text}</Tag></span>}
        </span>
        <span className={css.id} title={detail}>{detail}</span>
        {owner === undefined ? null : <span className={css.owner} title={owner}>{owner}</span>}
      </span>
      <span className={css.capability} data-off={!model.images || undefined}>{t('subagentModelListImagesTag')}</span>
      <span className={css.capability} data-off={!model.reasoning || undefined}>{t('subagentModelListReasoningTag')}</span>
    </div>
  )
})
