/** The providers and models with a compact-at size of their own, and the menu that adds a provider. */

import { useCallback, useId, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconCloseOutlineRegular, IconPlusOutlineRegular, GlyphButton, Menu, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelFacts } from './balance/model-facts.ts'
import { CompactAtChoice } from './CompactAtChoice.tsx'
import type { CompactionSettingsTranslate } from './locales.ts'
import type { ModelNames } from './model-names.ts'
import { isLargeWindow, type OwnSize } from './sizes.ts'
import css from './SizeList.module.css'

/** Size a newly added provider starts from while the page names none. */
const FIRST_SIZE = '200k'

/** Props of {@link SizeList}. */
export interface SizeListProps {
  readonly sizes: readonly OwnSize[]
  /** The size staged for every other model. */
  readonly global: string
  readonly names: ModelNames
  /** 已读到的模型信息，决定哪些模型的菜单提供大窗口的大小。 */
  readonly facts: ModelFacts
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onChange: (provider: string, model: string | undefined, value: string) => void
  /** Whether the page holds edits that leaving it would drop. */
  readonly unsaved: boolean
  /** Opens the Providers page; absent while no such page is registered. */
  readonly onOpenProviders: (() => void) | undefined
}

/** One provider's or model's size with its remove button. */
function SizeRow({ size, names, facts, disabled, t, onChange }: Pick<SizeListProps, 'names' | 'facts' | 'disabled' | 't' | 'onChange'> & {
  readonly size: OwnSize
}): ReactNode {
  const { provider, model, value } = size
  const providerName = names.provider(provider)
  const name = model === undefined ? providerName : names.model(provider, model)
  const change = useCallback((next: string): void => { onChange(provider, model, next) }, [model, onChange, provider])
  const remove = useCallback((): void => { onChange(provider, model, '') }, [model, onChange, provider])
  return (
    <li className={css.row} data-size={model === undefined ? provider : `${provider}/${model}`}>
      <span className={css.name}>
        <span className={css.title} title={name}>{name}</span>
        <span className={css.scope}>{model === undefined ? t('sizes.allModels') : providerName}</span>
      </span>
      <CompactAtChoice
        id={`compaction-size-${JSON.stringify([provider, model ?? null])}`}
        label={t('sizes.name', { name })}
        value={value}
        inherit={t(model === undefined ? 'provider.inherit' : 'model.inheritProvider')}
        disabled={disabled}
        quiet
        large={isLargeWindow(facts.get(provider)?.find(candidate => candidate.model === model))}
        t={t}
        onChange={change}
      />
      <GlyphButton label={t('sizes.remove', { name })} disabled={disabled} onClick={remove}>
        <IconCloseOutlineRegular size={14} />
      </GlyphButton>
    </li>
  )
}

/** The menu of providers without a size of their own. */
function AddProvider({ sizes, global, names, disabled, t, onChange }: Omit<SizeListProps, 'facts' | 'unsaved' | 'onOpenProviders'>): ReactNode {
  const [open, setOpen] = useState(false)
  const items = useMemo((): MenuEntry[] => {
    const taken = new Set(sizes.filter(size => size.model === undefined).map(size => size.provider))
    return names.providers.filter(provider => !taken.has(provider.id)).map(provider => ({ id: provider.id, label: provider.name }))
  }, [names, sizes])
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(shown => !shown) }, [])
  const add = useCallback((provider: string): void => {
    setOpen(false)
    onChange(provider, undefined, global.trim() === '' ? FIRST_SIZE : global)
  }, [global, onChange])
  if (items.length === 0) return null
  return (
    <Menu
      open={open && !disabled}
      onClose={close}
      items={items}
      onSelect={add}
      maxVisibleRows={10}
      portal
      autoFocus
      anchor={(
        <Button variant="outline" size="sm" icon={<IconPlusOutlineRegular size={14} />} disabled={disabled}
          aria-haspopup="menu" aria-expanded={open} onClick={toggle}
        >
          {t('sizes.add')}
        </Button>
      )}
    />
  )
}

/** The link to the Providers page. It closes the settings, so it waits until the page's edits are saved or dropped. */
function ProvidersLink({ unsaved, t, onOpen }: Pick<SizeListProps, 'unsaved' | 't'> & { readonly onOpen: () => void }): ReactNode {
  const hintId = useId()
  return (
    <>
      <button type="button" className={css.link} disabled={unsaved} aria-describedby={unsaved ? hintId : undefined} onClick={onOpen}>
        {t('sizes.open')}
      </button>
      {unsaved ? <span id={hintId} className={css.scope}>{t('sizes.openUnsaved')}</span> : null}
    </>
  )
}

/**
 * Render the list.
 * @param props - the sizes, the names behind their ids, and the actions.
 * @returns the block below the default size.
 */
export function SizeList(props: SizeListProps): ReactNode {
  const { sizes, names, facts, disabled, t, onChange, unsaved, onOpenProviders } = props
  return (
    <div className={css.block}>
      <div className={css.label}>{t('sizes.label')}</div>
      <p className={css.hint}>{t('sizes.hint')}</p>
      {sizes.length === 0
        ? null
        : (
          <ul className={css.list}>
            {sizes.map(size => (
              <SizeRow
                key={JSON.stringify([size.provider, size.model])}
                size={size}
                names={names}
                facts={facts}
                disabled={disabled}
                t={t}
                onChange={onChange}
              />
            ))}
          </ul>
        )}
      <div className={css.actions}>
        <AddProvider {...props} />
        {onOpenProviders === undefined ? null : <ProvidersLink unsaved={unsaved} t={t} onOpen={onOpenProviders} />}
      </div>
    </div>
  )
}
