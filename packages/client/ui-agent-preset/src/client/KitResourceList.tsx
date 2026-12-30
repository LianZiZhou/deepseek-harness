/** A kit's list of Skills or of MCP servers: how it changes the project's set, and the names it lists. */

import { useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconPlusOutlineRegular, Modal, PageField, PageSection, SegmentedControl,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitEditorPartProps } from './KitEditor.tsx'
import { KitResourcePicker } from './KitResourcePicker.tsx'
import type { KitListDraft } from './kit-store.ts'
import css from './KitsPage.module.css'

/**
 * Render one list of the open kit.
 * @param props - the editor's props, the list, and its callback.
 * @returns the section, with its picker while it is open.
 */
export function KitResourceList({ kind, list, onChange, state, disabled, loadResources, renderFactorySlot, t }: KitEditorPartProps & {
  readonly kind: 'skills' | 'mcp'
  readonly list: KitListDraft
  readonly onChange: (list: KitListDraft) => void
}): ReactNode {
  const { mode, items } = list
  const id = useId()
  const [picking, setPicking] = useState(false)
  const open = useCallback((): void => { setPicking(true) }, [])
  const close = useCallback((): void => { setPicking(false) }, [])
  const setMode = useCallback((next: KitListDraft['mode']): void => { onChange({ ...list, mode: next }) }, [list, onChange])
  const setItems = useCallback((next: readonly string[]): void => { onChange({ ...list, items: next }) }, [list, onChange])
  const { resources } = state
  const options = resources?.status === 'ready' ? resources[kind] : undefined
  const label = t(`part.${kind}`)
  return (
    <PageSection title={label} count={mode === 'unset' ? undefined : items.length}
      actions={mode === 'unset' || !state.writable
        ? undefined
        : (
          <Button size="sm" variant="outline" disabled={disabled || options === undefined}
            icon={<IconPlusOutlineRegular size={14} />} onClick={open}
          >
            {t('picker.open')}
          </Button>
        )}
    >
      <PageField group compact label={t('field.list')}>
        <SegmentedControl id={id} kind="radio" className={css.modes} label={t('mode.label', { label })} value={mode} disabled={disabled}
          onChange={setMode} options={[
            { value: 'unset', label: t('mode.unset') },
            { value: 'add', label: t('mode.add') },
            { value: 'only', label: t('mode.only') },
          ]} />
      </PageField>
      {mode !== 'unset' && (
        <div>
          {items.length === 0
            ? <p className={css.muted}>{t(`editor.${mode}None`)}</p>
            : <ChosenNames label={label} items={items} known={options} disabled={disabled} onChange={setItems} t={t} />}
        </div>
      )}
      {mode !== 'unset' && resources?.status === 'error'
        ? <ResourceFailure message={resources.message} loadResources={loadResources} t={t} />
        : null}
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
    </PageSection>
  )
}

/** The listed names; one the project does not have stays listed and says so. */
function ChosenNames({ label, items, known, disabled, onChange, t }: Pick<KitEditorPartProps, 'disabled' | 't'> & {
  readonly label: string
  readonly items: readonly string[]
  readonly known: readonly { readonly name: string }[] | undefined
  readonly onChange: (items: readonly string[]) => void
}): ReactNode {
  const names = useMemo(() => known === undefined ? undefined : new Set(known.map(item => item.name)), [known])
  return (
    <ul className={css.chips} aria-label={label}>
      {items.map((name) => {
        const missing = names !== undefined && !names.has(name)
        return (
          <li key={name} className={css.chip} data-missing={missing || undefined} title={missing ? t('picker.missing') : name}>
            <span className={css.chipName}>{name}</span>
            <button type="button" className={css.chipRemove} aria-label={t('removeItem', { name })} disabled={disabled}
              onClick={() => { onChange(items.filter(item => item !== name)) }}
            >
              <IconCloseOutlineRegular size={12} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function ResourceFailure({ message, loadResources, t }: Pick<KitEditorPartProps, 'loadResources' | 't'> & {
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
