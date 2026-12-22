/** Choice of the Skills or MCP servers a kit lists. A search narrows what the bulk actions change. */

import { useCallback, useMemo, useState, type ChangeEvent } from 'react'
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { ScenarioKitKey } from './kit-locales.ts'
import type { KitResource } from './kit-store.ts'
import css from './KitResourcePicker.module.css'

interface PickerProps extends PropsRenderFactories {
  label: string
  options: readonly KitResource[]
  selected: readonly string[]
  onChange: (items: readonly string[]) => void
  t: (key: ScenarioKitKey, params?: Record<string, string>) => string
}

function ResourceRow({ name, detail, missing, checked, update }: {
  name: string
  detail: string | undefined
  missing: boolean
  checked: boolean
  update: (names: readonly string[], checked: boolean) => void
}) {
  const toggle = useCallback((next: boolean) => { update([name], next) }, [name, update])
  return (
    <div className={css.row}>
      <Checkbox label={name} checked={checked} onChange={toggle} />
      {detail && <span className={missing ? css.missing : css.description}>{detail}</span>}
    </div>
  )
}

/**
 * Render the Library's picker, or a plain list where the Library does not supply one. Chosen names the project does
 * not have can still be found and dropped.
 * @param props - the group's name, the project's resources, the selection, its callback, and localized copy.
 * @returns the picker.
 */
export function KitResourcePicker({ label, options, selected, onChange, t, renderFactorySlot }: PickerProps) {
  const [query, setQuery] = useState('')
  const filter = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const search = t('picker.search', { label })
  const chosen = useMemo(() => new Set(selected), [selected])
  const { catalog, index } = useMemo(() => {
    const catalog = new Map(options.map(item => [item.name, item]))
    const index = new TextSearchIndex(options, item => ({ fuzzy: [item.name], substring: [item.description] }))
    return { catalog, index }
  }, [options])
  const missing = useMemo(() => {
    const absent = selected.filter(name => !catalog.has(name))
    return new TextSearchIndex(absent, name => ({ fuzzy: [name] })).search(query)
  }, [catalog, query, selected])
  const names = useMemo(() => [...missing, ...index.search(query).map(item => item.name)], [index, missing, query])
  const update = useCallback((items: readonly string[], action: boolean | 'invert'): void => {
    const next = new Set(chosen)
    for (const name of items) {
      if (action === true || (action === 'invert' && !chosen.has(name))) next.add(name)
      else next.delete(name)
    }
    onChange([...next])
  }, [chosen, onChange])
  const select = useCallback(() => { update(names, true) }, [names, update])
  const clear = useCallback(() => { update(names, false) }, [names, update])
  const empty = catalog.size === 0 && chosen.size === 0
  const compact = (
    <div className={css.picker}>
      <Input
        type="search" placeholder={search} aria-label={search} value={query} data-modal-autofocus=""
        onChange={filter}
      />
      <div className={css.actions}>
        <span aria-live="polite">{t('picker.selected', { count: String(chosen.size) })}</span>
        <Button size="sm" disabled={names.every(name => chosen.has(name))} onClick={select}>
          {t('picker.select')}
        </Button>
        <Button size="sm" disabled={!names.some(name => chosen.has(name))} onClick={clear}>
          {t('picker.clear')}
        </Button>
      </div>
      <div className={css.list}>
        {names.length === 0 && <span aria-live="polite">{t(empty ? 'picker.empty' : 'picker.noMatch')}</span>}
        {names.map((name) => {
          const item = catalog.get(name)
          return (
            <ResourceRow
              key={name} name={name} checked={chosen.has(name)} update={update}
              missing={item === undefined} detail={item === undefined ? t('picker.missing') : item.description}
            />
          )
        })}
      </div>
    </div>
  )
  return (
    <div role="group" aria-label={label}>
      {renderFactorySlot('library.picker', {
        items: options, missing, selected, searchLabel: search, query, onQuery: setQuery, onSelect: update,
      }, { fallback: compact })}
    </div>
  )
}
