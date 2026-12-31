/**
 * The models a preset applies to by itself: catalog selectors as chips, the agents they cover, and a folded list of
 * model-name patterns over the models the configured providers offer.
 */

import { useCallback, useId, useState, type ReactNode } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular, PageCard, PageField,
  PageSection, TextArea,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { PROMPT_PRESET_SCOPES } from '@deepseek-ai/dsh-prompt-presets/auto-select'
import type { PromptPresetScope } from '@deepseek-ai/dsh-prompt-presets/types'
import { AutoModelCatalog } from './AutoModelCatalog.tsx'
import { matchBlocker, sharedScopes, withScopes } from './match-model.ts'
import { ModelPicker, SelectorList } from './ModelPicker.tsx'
import type { EditorPartProps } from './PresetEditor.tsx'
import { autoSelectBlocker, draftPatterns } from './preset-model.ts'
import css from './PresetsPage.module.css'

/**
 * 把按模型自动套用的设置收在一行里，行上写出条件的数量。
 * @param props - 页面的回调和状态，以及打开的草稿。
 * @returns 一行按钮，展开后下面是全部设置。
 */
export function FoldedModels(props: EditorPartProps): ReactNode {
  const { draft, t } = props
  const [unfolded, setUnfolded] = useState(false)
  const toggle = useCallback((): void => { setUnfolded(value => !value) }, [])
  const id = useId()
  const count = draft.match.length + draftPatterns(draft).length
  // 不能保存的条件始终显示。
  const open = unfolded || autoSelectBlocker(draft) !== undefined || matchBlocker(draft.match) !== undefined
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <>
      <PageCard>
        <button type="button" className={css.foldRow} aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
          <span>{t('autoSelect.models')}</span>
          {count === 0 ? null : <span className={css.foldCount}>{count}</span>}
          <Chevron size={14} aria-hidden="true" />
        </button>
      </PageCard>
      {open && <div id={id}><ModelsSection {...props} unfolded /></div>}
    </>
  )
}

/**
 * Render the section.
 * @param props - the page's face and state, the open draft, and whether the name patterns show without a fold of their own.
 * @returns the section, with its dialog while it is open.
 */
export function ModelsSection(props: EditorPartProps & { readonly unfolded?: boolean }): ReactNode {
  const { state, draft, disabled, setMatch, usePromptPresetModelsDev, useLocale, ensureModelsDev, refreshModelsDev, t } = props
  const catalog = usePromptPresetModelsDev(value => value)
  const locale = useLocale(value => value.active)
  const [picking, setPicking] = useState(false)
  const open = useCallback((): void => { setPicking(true) }, [])
  const close = useCallback((): void => { setPicking(false) }, [])
  const { match } = draft
  const scopes = sharedScopes(match)
  const refused = matchBlocker(match)
  const blank = draftPatterns(draft).length === 0 ? 'models.none' : 'match.empty'
  const setScope = useCallback((scope: PromptPresetScope, checked: boolean): void => {
    const next = checked ? [...new Set([...scopes, scope])] : scopes.filter(entry => entry !== scope)
    setMatch(match.map(selector => withScopes(selector, next)))
  }, [match, scopes, setMatch])
  const add = state.writable
    ? <Button size="sm" variant="outline" disabled={disabled} icon={<IconPlusOutlineRegular size={14} />} onClick={open}>{t('models.add')}</Button>
    : undefined
  return (
    <PageSection title={t('models.heading')} actions={add}>
      <div>
        {match.length === 0
          ? <p className={css.muted}>{t(blank)}</p>
          : <SelectorList match={match} onChange={setMatch} disabled={disabled} t={t} />}
        {refused === undefined ? null : <p className={css.error} role="alert">{t(refused.key)}</p>}
      </div>
      {match.length === 0 ? null : <Scopes label={t('autoSelect.scope')} scopes={scopes} disabled={disabled} keepOne onScope={setScope} t={t} />}
      <Patterns {...props} />
      {picking
        ? (
          <ModelPicker match={match} onChange={setMatch} catalog={catalog} ensure={ensureModelsDev} refresh={refreshModelsDev}
            locale={locale} onClose={close} t={t} />
        )
        : null}
    </PageSection>
  )
}

/** The agents a selection covers. */
function Scopes({ label, scopes, disabled, keepOne = false, error, onScope, t }: Pick<EditorPartProps, 'disabled' | 't'> & {
  readonly label: string
  readonly scopes: readonly PromptPresetScope[]
  /** Lock the last checked scope: a selector without one would cover every agent. */
  readonly keepOne?: boolean
  readonly error?: string | undefined
  readonly onScope: (scope: PromptPresetScope, checked: boolean) => void
}): ReactNode {
  return (
    <PageField group compact label={label} error={error}>
      <span className={css.scopes}>
        {PROMPT_PRESET_SCOPES.map(scope => (
          <ScopeCheckbox key={scope} scope={scope} checked={scopes.includes(scope)} label={t(`autoSelect.${scope}`)} onScope={onScope}
            disabled={disabled || (keepOne && scopes.length === 1 && scopes[0] === scope)} />
        ))}
      </span>
    </PageField>
  )
}

/** One scope checkbox, reporting its scope with the new checked state. */
function ScopeCheckbox({ scope, checked, disabled, label, onScope }: {
  readonly scope: PromptPresetScope
  readonly checked: boolean
  readonly disabled: boolean
  readonly label: string
  readonly onScope: (scope: PromptPresetScope, checked: boolean) => void
}): ReactNode {
  const change = useCallback((value: boolean) => { onScope(scope, value) }, [onScope, scope])
  return <Checkbox checked={checked} disabled={disabled} label={label} onChange={change} />
}

/** Model-name patterns with their own agents; folded until the preset has one, unless the section itself was unfolded. */
function Patterns(props: EditorPartProps & { readonly unfolded?: boolean }): ReactNode {
  const {
    draft, disabled, setAutoModels, setAutoScope, usePromptPresetModelCatalog, pickerGroups, refreshModelCatalog, t,
  } = props
  const catalog = usePromptPresetModelCatalog(value => value)
  const count = draftPatterns(draft).length
  const [unfolded, setUnfolded] = useState(count > 0)
  const toggle = useCallback((): void => { setUnfolded(value => !value) }, [])
  const id = useId()
  const blocker = autoSelectBlocker(draft)
  // A refused choice stays in view.
  const open = unfolded || props.unfolded === true || blocker !== undefined
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <div className={css.fold}>
      {props.unfolded === true
        ? null
        : (
          <button type="button" className={css.foldToggle} aria-expanded={open} aria-controls={id} onClick={toggle}>
            <Chevron size={14} aria-hidden="true" />
            {t('autoSelect.models')}
            {count === 0 ? null : <span className={css.foldCount}>{count}</span>}
          </button>
        )}
      {open && (
        <div id={id} className={css.foldBody} data-plain={props.unfolded} role="group" aria-label={t('autoSelect.models')}>
          <PageField stacked label={t('autoSelect.patterns')} hint={t('autoSelect.modelsHint')}>
            <TextArea
              value={draft.autoModels}
              onChange={setAutoModels}
              ariaLabel={t('autoSelect.patterns')}
              placeholder={t('autoSelect.modelsPlaceholder')}
              rows={2}
              maxRows={6}
              monospace
              disabled={disabled}
            />
          </PageField>
          <AutoModelCatalog
            autoModels={draft.autoModels}
            onChange={setAutoModels}
            catalog={catalog}
            groups={pickerGroups(catalog.value?.groups ?? [])}
            refresh={refreshModelCatalog}
            disabled={disabled}
            t={t}
          />
          <Scopes label={t('autoSelect.patternScope')} scopes={draft.autoScopes} disabled={disabled} onScope={setAutoScope} t={t}
            error={blocker === undefined ? undefined : t(blocker.key)} />
        </div>
      )}
    </div>
  )
}
