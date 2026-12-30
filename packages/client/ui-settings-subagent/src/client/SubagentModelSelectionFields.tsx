/** User controls for the default subagent route and model-selectable delegation in every session. */

import { useCallback, useId, useState } from 'react'
import { IconChevronDownOutlineRegular, Menu, type MenuEntry, Switch, useRetryMenu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SubagentModelCandidate,
  SubagentModelSelectionCardFace,
  SubagentModelSelectionCardState,
} from './subagent-model-selection-card-controller.ts'
import { SubagentModelList } from './SubagentModelList.tsx'
import css from './SubagentModelSelectionFields.module.css'
import fieldCss from './SubagentDefaultModelField.module.css'

/** Plain model state and callbacks supplied by the owning Subagent card. */
export type SubagentModelSelectionFieldsProps = PropsLocale<'settings.subagent'>
  & Pick<SubagentModelSelectionCardFace, 'toggleEnabled' | 'selectModels' | 'retryCatalog' | 'selectDefault'>
  & { state: SubagentModelSelectionCardState }

/** Candidates split into advertised provider groups and stored routes no adapter advertises. */
function groupCandidates(candidates: readonly SubagentModelCandidate[]) {
  const groups = new Map<string, {
    providerName: string
    candidates: SubagentModelCandidate[]
  }>()
  const unavailable: SubagentModelCandidate[] = []
  for (const candidate of candidates) {
    if (!candidate.available) {
      unavailable.push(candidate)
      continue
    }
    const group = groups.get(candidate.provider)
    if (group === undefined) {
      groups.set(candidate.provider, {
        providerName: candidate.providerName,
        candidates: [candidate],
      })
    } else {
      group.candidates.push(candidate)
    }
  }
  return { groups, unavailable }
}

/**
 * Render the default route, the default-off preference, and its exact adapter-route choices.
 * @param props - locale copy, the card snapshot, and its actions.
 * @returns the default model, model permission, and route choices inside the shared card.
 */
export function SubagentModelSelectionFields(props: SubagentModelSelectionFieldsProps) {
  const { t, state, selectDefault } = props
  const defaultId = useId()
  const [open, setOpen] = useState(false)
  const disabled = !state.writable || state.saving
  if (open && disabled) setOpen(false)
  const defaults = groupCandidates(state.defaultCandidates)
  const inherit = t('subagentDefaultModelInherit')
  const defaultKey = state.defaultKey ?? ''
  const items: MenuEntry[] = [{ id: '', label: inherit }]
  let defaultLabel = inherit
  for (const [provider, group] of defaults.groups) {
    items.push({ type: 'label', id: `provider:${provider}`, text: group.providerName })
    for (const model of group.candidates) {
      const fullName = `${model.modelName} · ${group.providerName}`
      items.push({ id: model.key, label: (
        <>
          <span aria-hidden="true" title={model.modelName}>{model.modelName}</span>
          <span className={fieldCss.srOnly}>{fullName}</span>
        </>
      ) })
      if (model.key === defaultKey) defaultLabel = fullName
    }
  }
  if (defaults.unavailable.length > 0) {
    items.push({ type: 'label', id: 'unavailable', text: t('subagentModelSelectionUnavailableGroup') })
    for (const model of defaults.unavailable) {
      const label = `${model.provider}/${model.model}`
      items.push({ id: model.key, label })
      if (model.key === defaultKey) defaultLabel = label
    }
  }
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectDefaultRoute = useCallback((key: string): void => {
    setOpen(false)
    if (key !== defaultKey) selectDefault(key === '' ? undefined : key)
  }, [defaultKey, selectDefault])
  const menu = useRetryMenu(items, selectDefaultRoute, {
    failed: state.catalogStatus === 'error', loading: state.catalogStatus === 'loading',
    message: t('subagentModelSelectionLoadFailed'), retryLabel: t('subagentModelSelectionRetry'),
    loadingLabel: t('subagentModelSelectionLoading'), onRetry: props.retryCatalog,
  })
  return (
    <>
      <div className={css.toggleRow}>
        <div className={css.permission}>
          <label id={`${defaultId}-label`} htmlFor={defaultId}>{t('subagentDefaultModel')}</label>
          <p className={css.hint} id={`${defaultId}-hint`}>{t('subagentDefaultModelHint')}</p>
        </div>
        <Menu
          className={fieldCss.anchor}
          portal align="end" autoFocus minWidthFromAnchor
          open={open} onClose={closeMenu}
          {...menu} selectedId={defaultKey}
          anchor={(
            <button type="button" id={defaultId} className={fieldCss.select} disabled={disabled}
              aria-haspopup="menu" aria-expanded={open}
              aria-labelledby={`${defaultId}-label ${defaultId}-value`} aria-describedby={`${defaultId}-hint`}
              onClick={() => { setOpen(!open) }}>
              <span id={`${defaultId}-value`} className={fieldCss.value}>{defaultLabel}</span>
              <IconChevronDownOutlineRegular size={12} className={fieldCss.chevron} />
            </button>
          )}
        />
      </div>
      {!state.enabled && state.catalogFailures.length > 0 ? <p className={css.notice}>{t('subagentModelSelectionPartial')}</p> : null}
      <div className={css.permission}>
        <div className={css.toggleRow}>
          <span className={css.toggleLabel}>{t('subagentModelSelectionToggle')}</span>
          <Switch
            checked={state.enabled}
            label={t('subagentModelSelectionToggle')}
            disabled={!state.writable || state.saving}
            onChange={props.toggleEnabled}
          />
        </div>
        <p className={css.hint}>
          {t(state.enabled ? 'subagentModelSelectionChoose' : 'subagentModelSelectionOff')}
        </p>
      </div>
      {state.enabled ? <SubagentModelList t={t} state={state} selectModels={props.selectModels} retryCatalog={props.retryCatalog} /> : null}
    </>
  )
}
