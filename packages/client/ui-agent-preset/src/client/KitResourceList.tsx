/** A kit's list of Skills or of MCP servers: the names it lists, and how the list changes the project's set. */

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import {
  ActionMenu, Button, GlyphButton, IconArchiveOffOutlineRegular, IconFilesDiffOutlineRegular, IconHubOutlineRegular,
  IconPlusOutlineRegular, IconSkillOutlineRegular, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitEditorPartProps } from './KitEditor.tsx'
import { Chip, ItemsRow } from './KitItems.tsx'
import { KitResourcePicker } from './KitResourcePicker.tsx'
import type { KitListDraft } from './kit-store.ts'
import itemCss from './KitItems.module.css'
import css from './KitsPage.module.css'

/**
 * Render one list of the open kit. 没有列出名称时，这个套装不设清单，沿用引用的套装。
 * @param props - the editor's props, the list, and its callback.
 * @returns the row, with its picker while it is open.
 */
export function KitResourceList({ kind, list, onChange, state, draft, disabled, renderFactorySlot, t }: KitEditorPartProps & {
  readonly kind: 'skills' | 'mcp'
  readonly list: KitListDraft
  readonly onChange: (list: KitListDraft) => void
}): ReactNode {
  const { mode, items } = list
  const [picking, setPicking] = useState(false)
  const open = useCallback((): void => { setPicking(true) }, [])
  const close = useCallback((): void => { setPicking(false) }, [])
  const { resources } = state
  const options = resources?.status === 'ready' ? resources[kind] : undefined
  const names = useMemo(() => options === undefined ? undefined : new Set(options.map(item => item.name)), [options])
  // 加入第一个名称时保持现在的清单方式。
  const inherited = state.preview.value?.expansion[kind]?.mode ?? 'add'
  const setItems = useCallback((next: readonly string[]): void => {
    if (next.length === 0 && mode !== 'only') onChange({ mode: 'unset', items: [] })
    else onChange({ mode: mode === 'unset' ? inherited : mode, items: next })
  }, [inherited, mode, onChange])
  const remove = useCallback((name: string): void => { setItems(items.filter(item => item !== name)) }, [items, setItems])
  const setMode = useCallback((next: string): void => {
    // 空的“加在清单上”与不设清单只在引用的套装之间有分歧时不同。
    const plain = next === 'add' && items.length === 0 && draft.includes.length === 0
    onChange({ mode: plain ? 'unset' : next as KitListDraft['mode'], items })
  }, [draft.includes.length, items, onChange])
  const label = t(`part.${kind}`)
  const Icon = kind === 'skills' ? IconSkillOutlineRegular : IconHubOutlineRegular
  const inherits = items.length === 0 && draft.includes.length > 0
  const actions = (
    <>
      {(items.length > 0 || mode !== 'unset' || inherits) && (
        <ActionMenu label={t(`list.${mode}`)} disabled={disabled} selectedIds={[mode]} onSelect={setMode}
          icon={mode === 'only' ? <IconArchiveOffOutlineRegular size={16} /> : <IconFilesDiffOutlineRegular size={16} />}
          items={[
            ...inherits ? [{ id: 'unset', label: t('list.unset') }] : [],
            { id: 'add', label: t('list.add'), icon: <IconFilesDiffOutlineRegular size={16} /> },
            { id: 'only', label: t('list.only'), icon: <IconArchiveOffOutlineRegular size={16} /> },
          ]} />
      )}
      <GlyphButton label={t('addTo', { label })} disabled={disabled || options === undefined} onClick={open}>
        <IconPlusOutlineRegular size={16} />
      </GlyphButton>
    </>
  )
  return (
    <>
      <ItemsRow icon={<Icon size={16} />} label={label} count={items.length} actions={state.writable && actions}
        note={mode === 'only' && items.length === 0 ? t('editor.onlyNone') : undefined}
      >
        {items.map(name => (
          <li key={name} className={itemCss.item}>
            <Chip id={name} name={name} missing={names !== undefined && !names.has(name)} disabled={disabled} t={t}
              onRemove={state.writable ? remove : undefined} />
          </li>
        ))}
      </ItemsRow>
      {picking && options !== undefined
        ? (
          <Modal open title={label} closeLabel={t('picker.done')} className={css.pickerDialog as string} onClose={close}
            footer={<Button variant="primary" onClick={close}>{t('picker.done')}</Button>}
          >
            <div className={css.pickerBody}>
              <KitResourcePicker label={label} options={options} selected={items} onChange={setItems} t={t}
                renderFactorySlot={renderFactorySlot} />
            </div>
          </Modal>
        )
        : null}
    </>
  )
}

/**
 * Say why the project's Skills and MCP servers could not be read.
 * @param props - the Host's message and the retry.
 * @returns the row.
 */
export function ResourceFailure({ message, loadResources, t }: Pick<KitEditorPartProps, 'loadResources' | 't'> & {
  readonly message: string | undefined
}): ReactNode {
  const retry = useCallback((): void => { void loadResources() }, [loadResources])
  return (
    <div className={css.failure} role="alert">
      <p className={css.error}>{message === undefined ? t('picker.unavailable') : t('picker.error', { message })}</p>
      <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
    </div>
  )
}
