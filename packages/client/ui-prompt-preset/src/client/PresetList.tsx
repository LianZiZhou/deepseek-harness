/** The prompt presets in the order they stack in: each row opens its page, and moves, switches, and deletes in place. */

import { useCallback, useMemo, type ReactNode } from 'react'
import {
  ActionMenu, IconCopyOutlineRegular, IconPersonalizationOutlineRegular, IconTrashOutlineRegular, PageBlank, PageCreateButton,
  PageHeading, PageNotice, PageRow, PageRows, PageRowsSkeleton, Switch, Tag, useRowOrder, type MenuEntry, type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptPresetRow, PromptTemplateSelector } from '@deepseek-ai/dsh-prompt-presets/types'
import { selectorLabel } from './ModelPicker.tsx'
import { hasUnsaved } from './page-store.ts'
import type { PagePartProps } from './PresetsPage.tsx'
import css from './PresetsPage.module.css'

/** Most model selectors a row names before it counts the rest. */
const ROW_SELECTORS = 2

/**
 * Render the list with its loading and empty states.
 * @param props - the page's face and state.
 * @returns the heading and the rows.
 */
export function PresetList(props: PagePartProps): ReactNode {
  const { state, beginCreate, move, t } = props
  const { rows, writable } = state
  const ids = useMemo(() => rows.map(row => row.promptPreset), [rows])
  const place = useCallback((id: string, to: number): void => { void move(id, to) }, [move])
  const order = useRowOrder(ids, writable && !state.busy, place)
  const loading = state.status !== 'ready' && rows.length === 0
  const add = writable && !loading
    ? <PageCreateButton label={t('new')} onClick={beginCreate} />
    : undefined
  return (
    <>
      <PageHeading title={t('nav')} count={loading ? undefined : rows.length}>{add}</PageHeading>
      {loading || writable ? null : <PageNotice>{t('readOnly')}</PageNotice>}
      {state.error === null ? null : <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      {loading ? <PageRowsSkeleton label={t('loading')} /> : null}
      {!loading && rows.length === 0 ? <PageBlank icon={<IconPersonalizationOutlineRegular size={24} />} title={t('rosterEmpty')} /> : null}
      {rows.length === 0
        ? null
        : (
          <PageRows label={t('nav')}>
            {rows.map(row => <PresetRow key={row.promptPreset} {...props} row={row} order={writable ? order : undefined} />)}
          </PageRows>
        )}
    </>
  )
}

/** Every automatic selector a row summarizes: its `match` list, then its model-name patterns. */
function rowSelectors(row: PromptPresetRow): PromptTemplateSelector[] {
  const auto = row.autoSelect
  return [
    ...row.match ?? [],
    ...auto === undefined ? [] : auto.models.map(model => ({ model, scopes: auto.scopes })),
  ]
}

/**
 * The tags beside a preset's name.
 * @param props.row - the preset.
 * @param props.writable - whether its switch shows; without one a tag tells that the preset is off.
 * @param props.t - localized copy.
 * @returns the tags.
 */
export function PresetTags({ row, writable, t }: Pick<PagePartProps, 't'> & {
  readonly row: PromptPresetRow
  readonly writable: boolean
}): ReactNode {
  return (
    <>
      {row.isDefault ? <Tag tone="neutral">{t('defaultTag')}</Tag> : null}
      {row.exclusive ? <Tag tone="outline">{t('card.exclusive')}</Tag> : null}
      {row.source === 'deployment' ? <Tag tone="outline">{t('builtIn')}</Tag> : null}
      {row.enabled || writable ? null : <Tag tone="quiet">{t('card.disabled')}</Tag>}
    </>
  )
}

/**
 * The menu of a preset's further actions; nothing on a read-only roster.
 * @param props - the preset, the page state, and the actions.
 * @returns the menu.
 */
export function PresetActions({ row, state, duplicate, setDefault, confirmDelete, t }: Pick<
  PagePartProps, 'state' | 'duplicate' | 'setDefault' | 'confirmDelete' | 't'
> & {
  readonly row: PromptPresetRow
}): ReactNode {
  const select = useCallback((id: string): void => {
    if (id === 'delete') confirmDelete(row.promptPreset)
    else if (id === 'duplicate') duplicate(row.promptPreset, t('copyName', { name: row.name }))
    else void setDefault(row.isDefault ? '' : row.promptPreset)
  }, [confirmDelete, duplicate, row.isDefault, row.name, row.promptPreset, setDefault, t])
  if (!state.writable) return null
  // 复制会离开正在编辑的内容，所以要先保存或放弃改动。
  const unsaved = hasUnsaved(state)
  const items: MenuEntry[] = [
    { id: 'duplicate', label: t('duplicate'), icon: <IconCopyOutlineRegular size={16} />, disabled: unsaved },
    ...state.layeredDefaults ? [] : [{ id: 'default', label: t(row.isDefault ? 'clearDefault' : 'setDefault') }],
    ...row.source === 'user'
      ? [{ type: 'separator' as const, id: 'danger' }, { id: 'delete', label: t('deletePreset'), icon: <IconTrashOutlineRegular size={16} />, danger: true }]
      : [],
  ]
  return <ActionMenu label={t('actions', { name: row.name })} items={items} busy={state.busy || state.saving || state.deleting}
    onSelect={select} />
}

function PresetRow(props: PagePartProps & { readonly row: PromptPresetRow; readonly order: RowOrder | undefined }): ReactNode {
  const { row, order, state, select, setEnabled, renderFactorySlot, t } = props
  const { promptPreset: id, name, description } = row
  const item = useMemo(() => ({ kind: 'prompt-preset' as const, id }), [id])
  const open = useCallback((): void => { select(id) }, [id, select])
  const toggle = useCallback((enabled: boolean): void => { void setEnabled(id, enabled) }, [id, setEnabled])
  const models = rowSelectors(row).map(selector => selectorLabel(selector, t))
  const more = models.length - ROW_SELECTORS
  return (
    <PageRow
      id={id}
      name={name}
      onOpen={open}
      off={!row.enabled}
      tags={<PresetTags row={row} writable={state.writable} t={t} />}
      meta={[
        ...description === undefined || description === '' ? [] : [description],
        t('ruleCount', { count: String(row.rules.length) }),
      ]}
      column={{
        text: models.join(' · '),
        content: (
          <>
            <span>{models.slice(0, ROW_SELECTORS).join(' · ')}</span>
            {more > 0 ? <span>{t('match.more', { count: String(more) })}</span> : null}
          </>
        ),
      }}
      marks={renderFactorySlot('sessionDefaults.usedBy', { item })}
      grip={order === undefined ? undefined : { order, label: t('card.reorder', { name }), hint: t('card.reorderHint') }}
      end={(
        <>
          <PresetActions {...props} />
          {state.writable ? <Switch checked={row.enabled} label={t('card.enabled', { name })} busy={state.busy} onChange={toggle} /> : null}
        </>
      )}
    />
  )
}
