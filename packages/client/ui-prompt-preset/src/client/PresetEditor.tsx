/** One preset's page: its settings beside the prompt they produce, with edits staged under a floating save bar. */

import { useCallback, useId, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular, Input, Menu, PageCard, PageColumns,
  PageCrumb, PageField, PageHeading, PageSaveBar, PageSection, Switch, TextArea, useMenuState, useRowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultTargetsState } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import type { PromptRuleKind } from '@deepseek-ai/dsh-prompt-presets/types'
import { matchBlocker } from './match-model.ts'
import { FoldedModels, ModelsSection } from './ModelsSection.tsx'
import { PresetActions, PresetTags } from './PresetList.tsx'
import type { PagePartProps } from './PresetsPage.tsx'
import { previewedPreset } from './page-store.ts'
import { RULE_KINDS, autoSelectBlocker, draftBlocker, isShadowed, type PresetDraft } from './preset-model.ts'
import { PromptPresetPreview } from './PromptPreview.tsx'
import { RuleRow } from './RuleRow.tsx'
import css from './PresetsPage.module.css'

/** Props of the open preset's parts. */
export type EditorPartProps = PagePartProps & {
  readonly draft: PresetDraft
  /** Whether fields refuse edits: on a read-only roster, and while a save is in flight. */
  readonly disabled: boolean
}

/**
 * Render the open preset's page.
 * @param props - the page's face and state, and the open draft.
 * @returns the crumb, the heading, the settings, the preview, and the save bar.
 */
export function PresetEditor(props: PagePartProps & { readonly draft: PresetDraft }): ReactNode {
  const { state, draft, closeEditor, setEnabled, t } = props
  const row = draft.creating ? undefined : state.rows.find(entry => entry.promptPreset === draft.id)
  const toggle = useCallback((enabled: boolean): void => { void setEnabled(draft.id, enabled) }, [draft.id, setEnabled])
  const part: EditorPartProps = { ...props, disabled: !state.writable || state.saving }
  const { targets } = state
  return (
    <div data-library-wide="">
      <PageCrumb label={t('nav')} onOpen={closeEditor} />
      <PageHeading
        title={draft.creating ? t('newPreset') : row?.name ?? draft.name}
        meta={row === undefined ? undefined : <><code>{draft.id}</code><PresetTags row={row} writable={state.writable} t={t} /></>}
      >
        {row !== undefined && (
          <>
            <PresetActions {...props} row={row} />
            {state.writable
              ? <Switch checked={row.enabled} label={t('card.enabled', { name: row.name })} busy={state.busy || state.saving}
                onChange={toggle} />
              : null}
          </>
        )}
      </PageHeading>
      {state.writable ? null : <p className={css.notice}>{t('readOnly')}</p>}
      {state.error === null ? null : <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      <PageColumns
        labels={{ choice: t('pane.label'), settings: t('pane.edit'), result: t('pane.preview') }}
        settings={targets === null
          ? (
            <>
              <Basics {...part} />
              <ModelsSection {...part} />
              <Rules {...part} />
            </>
          )
          : (
            <>
              <Identity {...part} />
              <Rules {...part} />
              <Targets {...part} targets={targets} />
              <FoldedModels {...part} />
              <PageCard><Alone {...part} /></PageCard>
            </>
          )}
        saveBar={<SaveBar {...part} />}
        result={targets === null ? <Sections {...part} /> : <Result {...part} targets={targets} />}
      />
    </div>
  )
}

/** 这个预设在哪些层作为默认值；部署指定的默认预设也列在其中，去掉它时立即写入。 */
function Targets({ state, draft, disabled, targets, changeTargets, reloadTargets, setDefault, renderFactorySlot }: EditorPartProps & {
  readonly targets: DefaultTargetsState
}): ReactNode {
  const isDefault = !draft.creating && state.defaultId === draft.id
  const onRemove = useCallback((): void => { void setDefault('') }, [setDefault])
  const builtin = useMemo(() => ({ onRemove }), [onRemove])
  return renderFactorySlot('sessionDefaults.targets', {
    targets, disabled: disabled || state.busy, onChange: changeTargets, onReload: reloadTargets, ...isDefault ? { builtin } : {},
  })
}

/** 新会话的完整结果，下面收起这个预设对各提示词小节的改动。 */
function Result(props: EditorPartProps & { readonly targets: DefaultTargetsState }): ReactNode {
  const { state: { rows }, draft: edited, targets, renderFactorySlot, t } = props
  const [open, setOpen] = useState(false)
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const id = useId()
  const unnamed = t('newPreset')
  const draft = useMemo(() => ({ kind: 'prompt-preset' as const, ...previewedPreset(rows, edited, unnamed) }), [edited, rows, unnamed])
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <div className={css.results}>
      {renderFactorySlot('sessionDefaults.result', { draft, targets })}
      <PageCard>
        <button type="button" className={css.foldRow} aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
          <span>{t('preview.text')}</span>
          <Chevron size={14} aria-hidden="true" />
        </button>
      </PageCard>
      {open && <div id={id} className={css.sections}><Sections {...props} /></div>}
    </div>
  )
}

/** 这个预设对正在查看的任务的提示词所做的改动。 */
function Sections({ state, draft, refreshPreview, setPreviewScope, t }: EditorPartProps): ReactNode {
  const names = useMemo(() => Object.fromEntries(state.rows.map(entry => [entry.promptPreset, entry.name])), [state.rows])
  return (
    <PromptPresetPreview
      preview={state.preview}
      task={state.previewTask}
      onRefresh={refreshPreview}
      scope={state.previewScope}
      onScope={setPreviewScope}
      draftId={draft.id}
      names={names}
      t={t}
    />
  )
}

/** 名称和描述在一行；新建时还有 id。 */
function Identity({ state, draft, disabled, setId, idBlocker, setName, setDescription, t }: EditorPartProps): ReactNode {
  const changeId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setId(event.target.value) }, [setId])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setName(event.target.value) }, [setName])
  const changeDescription = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setDescription(event.target.value)
  }, [setDescription])
  // 还没有填写的 id 不算错误。
  const complaint = draft.id === '' ? undefined : idBlocker()
  return (
    <div className={css.identity}>
      <Input className={css.name as string} value={draft.name} placeholder={t('presetName')} aria-label={t('presetName')}
        autoFocus={draft.creating} disabled={disabled} onChange={changeName} />
      <Input className={css.description as string} value={draft.description} placeholder={t('presetDescription')}
        aria-label={t('presetDescription')} disabled={disabled} onChange={changeDescription} />
      {draft.creating && (
        <Input className={css.id as string} value={draft.id} placeholder={t('presetIdExample')} aria-label={t('presetId')}
          aria-invalid={complaint !== undefined} spellCheck={false} disabled={state.saving} onChange={changeId} />
      )}
      {complaint === undefined ? null : <p className={css.error} role="alert">{t(complaint.key, complaint.params)}</p>}
    </div>
  )
}

function Alone({ draft, disabled, setExclusive, t }: EditorPartProps): ReactNode {
  return (
    <PageField compact label={t('editor.exclusive')} hint={t('editor.exclusiveHint')}>
      <Switch checked={draft.exclusive} label={t('editor.exclusive')} disabled={disabled} onChange={setExclusive} />
    </PageField>
  )
}

/** The preset's identity and whether it runs alone. */
function Basics(props: EditorPartProps): ReactNode {
  const { state, draft, disabled, setId, idBlocker, setName, setDescription, t } = props
  const changeId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setId(event.target.value) }, [setId])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setName(event.target.value) }, [setName])
  // An empty id is not wrong yet, only unfinished: the field complains once there is something in it.
  const complaint = draft.id === '' ? undefined : idBlocker()
  return (
    <PageCard>
      {draft.creating && (
        <PageField label={t('presetId')} hint={t('presetIdHint')} error={complaint === undefined ? undefined : t(complaint.key, complaint.params)}>
          <Input
            value={draft.id}
            placeholder={t('presetIdPlaceholder')}
            aria-label={t('presetId')}
            aria-invalid={complaint !== undefined}
            autoFocus
            spellCheck={false}
            disabled={state.saving}
            onChange={changeId}
          />
        </PageField>
      )}
      <PageField label={t('presetName')}>
        <Input value={draft.name} placeholder={t('presetNamePlaceholder')} aria-label={t('presetName')} disabled={disabled} onChange={changeName} />
      </PageField>
      <PageField label={t('presetDescription')}>
        <TextArea
          value={draft.description}
          onChange={setDescription}
          ariaLabel={t('presetDescription')}
          placeholder={t('presetDescriptionPlaceholder')}
          rows={1}
          maxRows={4}
          disabled={disabled}
        />
      </PageField>
      <Alone {...props} />
    </PageCard>
  )
}

/** The rule stack: each rule folds to one line, and a new one opens. */
function Rules(props: EditorPartProps): ReactNode {
  const { state, draft, disabled, addRule, removeRule, moveRule, patchRule, setRuleEnabled, t } = props
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const { rules } = draft
  const ids = useMemo(() => rules.map(entry => entry.key), [rules])
  const order = useRowOrder(ids, !disabled, moveRule)
  const toggle = useCallback((key: string): void => {
    setOpen((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }, [])
  const add = useCallback((kind: PromptRuleKind): void => {
    const key = addRule(kind)
    if (key !== undefined) setOpen(previous => new Set(previous).add(key))
  }, [addRule])
  const sectionNames = state.preview.baseline.map(section => section.name)
  const blocked = draftBlocker(draft, sectionNames, state.protectedSections)
  // A `replace` rule of this draft that discards what earlier presets in the previewed stack added.
  const replacing = new Set(state.preview.warnings
    .filter(warning => warning.code === 'earlier-templates-replaced' && warning.template === draft.id)
    .map(warning => warning.rule))
  return (
    <PageSection title={t('rulesHeading')} count={rules.length} actions={state.writable ? <AddRule disabled={disabled} onAdd={add} t={t} /> : undefined}>
      {rules.length === 0
        ? <p className={css.muted}>{t('rulesEmpty')}</p>
        : (
          <ul className={css.rules}>
            {rules.map((entry, index) => (
              <RuleRow
                key={entry.key}
                entry={entry}
                position={index + 1}
                order={state.writable ? order : undefined}
                open={open.has(entry.key)}
                shadowed={isShadowed(rules, index, state.preview.ruleSectionNames?.[index])}
                stackBlocker={blocked?.index === index ? blocked.blocker : undefined}
                stackWarning={replacing.has(index) ? t('rule.replacedEarlier') : undefined}
                disabled={disabled}
                sectionNames={state.preview.ruleSectionNames?.[index] ?? sectionNames}
                protectedSections={state.protectedSections}
                onOpen={toggle}
                onChange={patchRule}
                onToggle={setRuleEnabled}
                onDelete={removeRule}
                t={t}
              />
            ))}
          </ul>
        )}
    </PageSection>
  )
}

/** The add-rule menu, whose rows say what each kind does. */
function AddRule({ disabled, onAdd, t }: Pick<EditorPartProps, 'disabled' | 't'> & {
  readonly onAdd: (kind: PromptRuleKind) => void
}): ReactNode {
  const choose = useCallback((id: string): void => {
    const kind = RULE_KINDS.find(candidate => candidate === id)
    if (kind !== undefined) onAdd(kind)
  }, [onAdd])
  const menu = useMenuState(choose)
  return (
    <Menu
      open={menu.open}
      align="end"
      portal
      autoFocus
      anchor={(
        <Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled}
          icon={<IconPlusOutlineRegular size={14} />} onClick={menu.toggle}
        >
          {t('addRule')}
        </Button>
      )}
      items={RULE_KINDS.map(kind => ({
        id: kind,
        label: (
          <span className={css.menuItem}>
            <span className={css.menuItemName}>{t(`rule.${kind}.name`)}</span>
            <span className={css.menuItemDesc}>{t(`rule.${kind}.hint`)}</span>
          </span>
        ),
      }))}
      onSelect={menu.select}
      onClose={menu.close}
    />
  )
}

/** The save bar of a page that holds staged edits; it names what stands in the way of a save. */
function SaveBar({ state, draft, idBlocker, discard, save, t }: EditorPartProps): ReactNode {
  const submit = useCallback((): void => { void save() }, [save])
  const { targets } = state
  const unsaved = draft.dirty || targets?.dirty === true
  if (!unsaved && !draft.creating) return null
  const idComplaint = idBlocker()
  const ruleProblem = draftBlocker(draft, state.preview.baseline.map(section => section.name), state.protectedSections)
  const blocked = idComplaint !== undefined || ruleProblem !== undefined
    || autoSelectBlocker(draft) !== undefined || matchBlocker(draft.match) !== undefined
  const status = (): string => {
    if (idComplaint?.key === 'idRequired') return t('idRequired')
    if (!blocked) return t('unsaved')
    return t(ruleProblem !== undefined && draft.rules[ruleProblem.index]?.fresh === true ? 'rulesUnfinished' : 'saveBlocked')
  }
  const failure = (): string | undefined => {
    if (state.saveConflict) return t('saveConflict')
    if (state.saveError !== null) return t('error', { message: state.saveError })
    if (!state.targetsUnsaved) return undefined
    const reason = targets?.problem?.kind === 'failed' ? targets.problem.reason : undefined
    return reason === undefined ? t('targetsUnsaved') : t('targetsUnsavedReason', { reason })
  }
  const [idle, running] = draft.creating ? [t('create'), t('creating')] as const : [t('save'), t('saving')] as const
  return (
    <PageSaveBar
      status={status()}
      error={failure()}
      cancelLabel={t('cancel')}
      saveLabel={state.saving ? running : idle}
      busy={state.saving}
      saveDisabled={blocked || !unsaved}
      onCancel={discard}
      onSave={submit}
    />
  )
}
