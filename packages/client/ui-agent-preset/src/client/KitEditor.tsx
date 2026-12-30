/** One kit's page: what it chooses beside what a task that applies it gets, with edits staged under a floating save bar. */

import { useCallback, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  Button, ChoiceMenu, GlyphButton, IconPlusOutlineRegular, IconTrashOutlineRegular, Input, Menu, OrderedRow, PageCard, PageColumns,
  PageCrumb, PageField, PageHeading, PageSaveBar, PageSection, Tag, TextArea, useMenuState, useRowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ScenarioKitIcon } from '@deepseek-ai/dsh-scenario-kits/types'
import { KIT_ICONS, KitIcon } from './KitIcon.tsx'
import { nameOfKit, type KitDraft, type KitOption } from './kit-store.ts'
import { KitResult } from './KitResult.tsx'
import { KitResourceList } from './KitResourceList.tsx'
import { KitActions, modeNameOf, type KitPartProps, type KitTranslate } from './KitsPage.tsx'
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
  const { state, draft, closeEditor, patch, renderFactorySlot, t } = props
  const row = draft.creating ? undefined : state.rows.find(entry => entry.kit === draft.id)
  const part: KitEditorPartProps = { ...props, disabled: !state.writable || state.saving }
  const setSkills = useCallback((skills: KitDraft['skills']): void => { patch({ skills }) }, [patch])
  const setMcp = useCallback((mcp: KitDraft['mcp']): void => { patch({ mcp }) }, [patch])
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
      {state.writable ? null : <p className={css.muted}>{t('readOnly')}</p>}
      {state.error === null ? null : <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      <PageColumns
        labels={{ choice: t('pane.label'), settings: t('edit'), result: t('preview') }}
        settings={(
          <>
            <Basics {...part} />
            <IncludedKits {...part} />
            <PromptPresets {...part} />
            <KitResourceList {...part} kind="skills" list={draft.skills} onChange={setSkills} />
            <KitResourceList {...part} kind="mcp" list={draft.mcp} onChange={setMcp} />
          </>
        )}
        saveBar={<SaveBar {...part} />}
        result={<KitResult {...part} />}
      />
    </div>
  )
}

/** The kit's identity and the mode it starts a task in. */
function Basics(props: KitEditorPartProps): ReactNode {
  const { state, draft, disabled, patch, blocker, modeName, t } = props
  const setId = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ id: event.target.value }) }, [patch])
  const setName = useCallback((event: ChangeEvent<HTMLInputElement>): void => { patch({ name: event.target.value }) }, [patch])
  const setDescription = useCallback((description: string): void => { patch({ description }) }, [patch])
  const setMode = useCallback((agentPreset: string): void => { patch({ agentPreset }) }, [patch])
  const blocked = blocker()
  // A kit without a mode of its own takes the one an included kit names.
  const unset = t(draft.includes.length === 0 ? 'field.agentPresetNone' : 'mode.unset')
  // An empty id is not wrong yet, only unfinished: the field complains once there is something in it.
  const complaint = draft.id === '' || blocked === 'field.nameRequired' ? undefined : blocked
  return (
    <PageCard>
      {draft.creating && (
        <PageField label={t('field.id')} hint={t('field.idFixed')} error={complaint === undefined ? undefined : t(complaint)}>
          <Input value={draft.id} placeholder={t('field.idHint')} aria-label={t('field.id')} aria-invalid={complaint !== undefined}
            autoFocus spellCheck={false} disabled={disabled} onChange={setId} />
        </PageField>
      )}
      <PageField label={t('field.name')}>
        <Input value={draft.name} aria-label={t('field.name')} disabled={disabled} onChange={setName} />
      </PageField>
      <PageField label={t('field.description')}>
        <TextArea value={draft.description} ariaLabel={t('field.description')} rows={1} maxRows={4} disabled={disabled} onChange={setDescription} />
      </PageField>
      <PageField group compact label={t('field.icon')}>
        <IconChoice value={draft.icon === '' ? 'layers' : draft.icon} disabled={disabled} patch={patch} t={t} />
      </PageField>
      <PageField group compact label={t('field.agentPreset')}>
        <ChoiceMenu bare label={t('field.agentPreset')} disabled={disabled} selected={draft.agentPreset} onSelect={setMode}
          value={draft.agentPreset === '' ? unset : modeNameOf(props, draft.agentPreset)}
          items={[
            { id: '', label: unset },
            ...state.agentPresets.length === 0 ? [] : [{ type: 'separator' as const, id: 'modes' }],
            ...state.agentPresets.map(option => ({ id: option.id, label: modeName(option) })),
          ]} />
      </PageField>
    </PageCard>
  )
}

/** The kit's glyph, one of a closed set. */
function IconChoice({ value, disabled, patch, t }: Pick<KitEditorPartProps, 'disabled' | 'patch' | 't'> & {
  readonly value: ScenarioKitIcon
}): ReactNode {
  // One tab stop; the arrow keys move the choice, as in a native radio group.
  const step = useCallback((event: KeyboardEvent<HTMLElement>): void => {
    const by = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number | undefined>)[event.key]
    if (by === undefined) return
    event.preventDefault()
    const next = (KIT_ICONS.indexOf(value) + by + KIT_ICONS.length) % KIT_ICONS.length
    patch({ icon: KIT_ICONS[next] as ScenarioKitIcon })
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }, [patch, value])
  return (
    <span className={css.icons} role="radiogroup" aria-label={t('field.icon')} onKeyDown={step}>
      {KIT_ICONS.map(icon => (
        <button key={icon} type="button" role="radio" className={css.iconOption} aria-checked={value === icon}
          tabIndex={value === icon ? 0 : -1}
          aria-label={t(`icon.${icon}`)} title={t(`icon.${icon}`)} disabled={disabled} onClick={() => { patch({ icon }) }}
        >
          <KitIcon icon={icon} size={16} />
        </button>
      ))}
    </span>
  )
}

/** The kits this one builds on, in the order the Host expands them. */
function IncludedKits({ state, draft, disabled, patch, t }: KitEditorPartProps): ReactNode {
  const change = useCallback((includes: readonly string[]): void => { patch({ includes }) }, [patch])
  const nameOf = useCallback((id: string): string => nameOfKit(state.rows, id), [state.rows])
  const options = state.rows
    // A kit that already leads back to this one would include itself.
    .filter(row => row.kit !== draft.id && !row.expansion.chain.includes(draft.id))
    .map(row => ({ id: row.kit, name: row.document.name }))
  const iconOf = useCallback((id: string): ReactNode => (
    <KitIcon icon={state.rows.find(row => row.kit === id)?.document.icon} size={16} />
  ), [state.rows])
  return (
    <OrderedChoices title={t('field.includes')} hint={t('field.modeHint')} empty={t('field.includesEmpty')} addLabel={t('field.addKit')}
      ids={draft.includes} options={options} nameOf={nameOf} iconOf={iconOf}
      writable={state.writable} disabled={disabled} onChange={change} t={t} />
  )
}

/** The prompt presets the kit turns on, in the order they apply. */
function PromptPresets({ state, draft, disabled, patch, t }: KitEditorPartProps): ReactNode {
  const change = useCallback((promptTemplates: readonly string[]): void => { patch({ promptTemplates }) }, [patch])
  const options = state.promptTemplates
  const nameOf = useCallback((id: string): string => options.find(option => option.id === id)?.name ?? id, [options])
  return (
    <OrderedChoices title={t('part.templates')} addLabel={t('field.addTemplate')}
      empty={t(options.length === 0 ? 'field.templatesNone' : 'field.templatesEmpty')}
      ids={draft.promptTemplates} options={options} nameOf={nameOf}
      writable={state.writable} disabled={disabled} onChange={change} t={t} />
  )
}

/** An ordered list of chosen names with a menu that adds another. */
function OrderedChoices({ title, hint, empty, addLabel, ids, options, nameOf, iconOf, writable, disabled, onChange, t }: {
  readonly title: string
  readonly hint?: string
  readonly empty: string
  readonly addLabel: string
  readonly ids: readonly string[]
  readonly options: readonly KitOption[]
  readonly nameOf: (id: string) => string
  readonly iconOf?: (id: string) => ReactNode
  readonly writable: boolean
  readonly disabled: boolean
  readonly onChange: (ids: readonly string[]) => void
  readonly t: KitTranslate
}): ReactNode {
  const move = useCallback((id: string, to: number): void => {
    const next = ids.filter(other => other !== id)
    next.splice(to, 0, id)
    onChange(next)
  }, [ids, onChange])
  const remove = useCallback((id: string): void => { onChange(ids.filter(other => other !== id)) }, [ids, onChange])
  const add = useCallback((id: string): void => { onChange([...ids, id]) }, [ids, onChange])
  const order = useRowOrder(ids, !disabled, move)
  const menu = useMenuState(add)
  const candidates = options.filter(option => !ids.includes(option.id))
  const button = (
    <Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled || candidates.length === 0}
      icon={<IconPlusOutlineRegular size={14} />} onClick={menu.toggle}
    >
      {addLabel}
    </Button>
  )
  return (
    <PageSection title={title} count={ids.length} hint={hint}
      actions={writable
        ? (
          <Menu open={menu.open} align="end" portal autoFocus anchor={button} onSelect={menu.select} onClose={menu.close}
            items={candidates.map(option => ({ id: option.id, label: option.name }))} />
        )
        : undefined}
    >
      {ids.length === 0
        ? <p className={css.muted}>{empty}</p>
        : (
          <ul className={css.choices}>
            {ids.map(id => (
              <OrderedChoice key={id} id={id} name={nameOf(id)} icon={iconOf?.(id)} order={writable ? order : undefined}
                disabled={disabled} onRemove={remove} t={t} />
            ))}
          </ul>
        )}
    </PageSection>
  )
}

function OrderedChoice({ id, name, icon, order, disabled, onRemove, t }: {
  readonly id: string
  readonly name: string
  readonly icon: ReactNode
  readonly order: ReturnType<typeof useRowOrder> | undefined
  readonly disabled: boolean
  readonly onRemove: (id: string) => void
  readonly t: KitTranslate
}): ReactNode {
  const remove = useCallback((): void => { onRemove(id) }, [id, onRemove])
  return (
    <OrderedRow id={id} order={order} className={css.choice} gripLabel={t('reorder', { name })} gripHint={t('reorderHint')}>
      {icon === undefined ? null : <span className={css.choiceIcon}>{icon}</span>}
      <span className={css.choiceName} title={name}>{name}</span>
      {order === undefined
        ? null
        : (
          <GlyphButton label={t('removeItem', { name })} danger disabled={disabled} onClick={remove}>
            <IconTrashOutlineRegular size={16} />
          </GlyphButton>
        )}
    </OrderedRow>
  )
}

/** The save bar of a page that holds staged edits; it names what stands in the way of a save. */
function SaveBar({ state, draft, blocker, discard, save, t }: KitEditorPartProps): ReactNode {
  const submit = useCallback((): void => { void save() }, [save])
  if (!draft.dirty && !draft.creating) return null
  const blocked = blocker()
  const status = (): string => {
    if (draft.id === '') return t('field.idRequired')
    if (blocked === undefined) return t('unsaved')
    // A name that is still empty has no complaint of its own beside the field.
    return t(blocked === 'field.nameRequired' ? blocked : 'saveBlocked')
  }
  const failure = (): string | undefined => {
    if (state.saveConflict) return t('saveConflict')
    return state.saveError === null ? undefined : t('draftFailed', { message: state.saveError })
  }
  const [idle, running] = draft.creating ? [t('create'), t('creating')] as const : [t('save'), t('saving')] as const
  return (
    <PageSaveBar
      status={status()}
      error={failure()}
      cancelLabel={t('cancel')}
      saveLabel={state.saving ? running : idle}
      busy={state.saving}
      saveDisabled={blocked !== undefined || !draft.dirty}
      onCancel={discard}
      onSave={submit}
    />
  )
}
