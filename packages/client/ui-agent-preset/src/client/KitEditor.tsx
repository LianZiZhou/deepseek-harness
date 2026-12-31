/** One kit's page: what it chooses beside what a new session gets, with edits staged under a floating save bar. */

import { useCallback, useMemo, type ChangeEvent, type ReactNode } from 'react'
import {
  ActionMenu, ChoiceMenu, Input, PageCard, PageColumns, PageCrumb, PageField, PageHeading, PageNotice, PageSaveBar, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DefaultTargetsState, KitComposerValues } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import type { ScenarioKitIcon } from '@deepseek-ai/dsh-scenario-kits/types'
import { KIT_ICONS, KitIcon } from './KitIcon.tsx'
import { KitItems } from './KitItems.tsx'
import { inheritedValues, previewedKit, type KitDraft } from './kit-store.ts'
import { KitResult } from './KitResult.tsx'
import { KitActions, modeNameOf, type KitPartProps } from './KitsPage.tsx'
import css from './KitsPage.module.css'

/** Props of the open kit's parts. */
export type KitEditorPartProps = KitPartProps & {
  readonly draft: KitDraft
  /** Whether fields refuse edits: without a writable store, and while a write is in flight. */
  readonly disabled: boolean
}

/**
 * Render the open kit's page.
 * @param props - the page's face and state, and the open draft.
 * @returns the crumb, the heading, the settings, their result, and the save bar.
 */
export function KitEditor(props: KitPartProps & { readonly draft: KitDraft }): ReactNode {
  const { state, draft, closeEditor, changeTargets, reloadTargets, renderFactorySlot, t } = props
  const row = draft.creating ? undefined : state.rows.find(entry => entry.kit === draft.id)
  const part: KitEditorPartProps = { ...props, disabled: !state.writable || state.saving }
  const { targets } = state
  const gone = state.preview.value?.unavailable
  return (
    <div data-library-wide="">
      <PageCrumb label={t('nav')} onOpen={closeEditor} />
      <PageHeading
        title={draft.creating ? t('newKit') : row?.document.name ?? draft.name}
        meta={row === undefined
          ? undefined
          : <><code>{row.kit}</code>{row.source === 'deployment' && <Tag tone="outline">{t('shipped')}</Tag>}</>}
      >
        {renderFactorySlot('library.project', {})}
        {row === undefined ? null : <KitActions {...props} row={row} />}
      </PageHeading>
      {state.writable ? null : <PageNotice>{t('readOnly')}</PageNotice>}
      {state.error === null ? null : <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      <PageColumns
        labels={{ choice: t('pane.label'), settings: t('edit'), result: t(targets === null ? 'preview' : 'finalResult') }}
        settings={(
          <>
            <Identity {...part} />
            {gone === undefined || targets === null ? null : (
              <PageNotice tone="warning">{t('modelGone', { names: gone.map(({ name }) => name).join(t('listSeparator')) })}</PageNotice>
            )}
            <Values {...part} />
            <KitItems {...part} />
            {targets === null ? null : renderFactorySlot('sessionDefaults.targets', {
              targets, disabled: part.disabled, onChange: changeTargets, onReload: reloadTargets,
            })}
          </>
        )}
        saveBar={<SaveBar {...part} />}
        result={targets === null ? <KitResult {...part} /> : <Result {...part} targets={targets} />}
      />
    </div>
  )
}

/** 新会话的完整结果；内容由管理会话默认值的插件画出。 */
function Result(props: KitEditorPartProps & { readonly targets: DefaultTargetsState }): ReactNode {
  const { state: { rows }, draft: edited, targets, renderFactorySlot, t } = props
  const unnamed = t('newKit')
  const draft = useMemo(() => ({ kind: 'kit' as const, ...previewedKit({ rows }, edited, unnamed) }), [edited, rows, unnamed])
  return (
    <div className={css.results}>
      {renderFactorySlot('sessionDefaults.result', { draft, targets }, { fallback: <KitResult {...props} /> })}
    </div>
  )
}

/** The kit's icon, name, and description; a new kit also takes its id. */
function Identity({ draft, disabled, patch, blocker, t }: KitEditorPartProps): ReactNode {
  const setId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ id: event.target.value }) }, [patch])
  const setName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ name: event.target.value }) }, [patch])
  const setDescription = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    patch({ description: event.target.value })
  }, [patch])
  const setIcon = useCallback((icon: string): void => { patch({ icon: icon as ScenarioKitIcon }) }, [patch])
  const blocked = blocker()
  // An empty id is not wrong yet, only unfinished: the field complains once there is something in it.
  const complaint = draft.id === '' || blocked === 'field.nameRequired' ? undefined : blocked
  const icon = draft.icon === '' ? 'layers' : draft.icon
  return (
    <div className={css.identity}>
      <ActionMenu label={t('field.icon')} className={css.iconPick} disabled={disabled} selectedIds={[icon]} onSelect={setIcon}
        icon={<KitIcon icon={icon} size={18} />}
        items={KIT_ICONS.map(id => ({ id, label: t(`icon.${id}`), icon: <KitIcon icon={id} size={16} /> }))} />
      <Input className={css.name as string} value={draft.name} placeholder={t('field.name')} aria-label={t('field.name')} autoFocus={draft.creating}
        disabled={disabled} onChange={setName} />
      <Input className={css.description as string} value={draft.description} placeholder={t('field.description')} aria-label={t('field.description')}
        disabled={disabled} onChange={setDescription} />
      {draft.creating && (
        <Input className={css.id as string} value={draft.id} placeholder={t('field.idExample')} aria-label={t('field.id')}
          aria-invalid={complaint !== undefined} spellCheck={false} disabled={disabled} onChange={setId} />
      )}
      {complaint === undefined ? null : <p className={css.error} role="alert">{t(complaint)}</p>}
    </div>
  )
}

/** 套装给聊天框设的值；没有加载管理会话默认值的插件时，只能选择模式。 */
function Values(props: KitEditorPartProps): ReactNode {
  const { state: { rows }, draft, disabled, patch, renderFactorySlot } = props
  const onChange = useCallback((values: KitComposerValues): void => { patch({ values }) }, [patch])
  const inherited = useMemo(() => inheritedValues(rows, draft), [draft, rows])
  return renderFactorySlot('sessionDefaults.kitComposer', { values: draft.values, inherited, disabled, onChange }, {
    fallback: <ModeField {...props} />,
  })
}

function ModeField(props: KitEditorPartProps): ReactNode {
  const { state, draft: { includes, values }, disabled, patch, modeName, t } = props
  const selected = values.agentPreset ?? ''
  const setMode = useCallback((agentPreset: string): void => {
    const { agentPreset: _previous, ...others } = values
    patch({ values: agentPreset === '' ? others : { ...others, agentPreset } })
  }, [patch, values])
  // A kit without a mode of its own takes the one an included kit names.
  const unset = t(includes.length === 0 ? 'field.agentPresetNone' : 'mode.unset')
  return (
    <PageCard>
      <PageField group compact label={t('field.agentPreset')}>
        <ChoiceMenu bare label={t('field.agentPreset')} disabled={disabled} selected={selected} onSelect={setMode}
          value={selected === '' ? unset : modeNameOf(props, selected)}
          items={[
            { id: '', label: unset },
            ...state.agentPresets.length === 0 ? [] : [{ type: 'separator' as const, id: 'modes' }],
            ...state.agentPresets.map(option => ({ id: option.id, label: modeName(option) })),
          ]} />
      </PageField>
    </PageCard>
  )
}

/** The save bar of a page that holds staged edits; it names what stands in the way of a save. */
function SaveBar({ state, draft, blocker, discard, save, t }: KitEditorPartProps): ReactNode {
  const submit = useCallback((): void => { void save() }, [save])
  const { targets } = state
  const unsaved = draft.dirty || targets?.dirty === true
  if (!unsaved && !draft.creating) return null
  const blocked = blocker()
  const status = (): string => {
    if (draft.creating && (draft.id === '' || draft.name.trim() === '')) return t('field.nameIdRequired')
    if (blocked === undefined) return t('unsaved')
    // A name that is still empty has no complaint of its own beside the field.
    return t(blocked === 'field.nameRequired' ? blocked : 'saveBlocked')
  }
  const failure = (): string | undefined => {
    if (state.saveConflict) return t('saveConflict')
    if (state.saveError !== null) return t('draftFailed', { message: state.saveError })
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
      saveDisabled={blocked !== undefined || !unsaved}
      onCancel={discard}
      onSave={submit}
    />
  )
}
