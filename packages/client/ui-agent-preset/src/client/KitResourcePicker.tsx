/** 套装编辑器内的资源选择器，搜索只改变可操作的条目。 */

import { useCallback, useMemo, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { ScenarioKitKey } from './kit-locales.ts'
import type { KitResource } from './kit-store.ts'
import css from './KitResourcePicker.module.css'

interface PickerProps extends PropsRenderFactories {
  expanded: boolean
  label: string
  options: readonly KitResource[]
  selected: readonly string[]
  onChange: (items: readonly string[]) => void
  t: (key: ScenarioKitKey, params?: Record<string, string>) => string
}

function preventSubmit(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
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
 * 资源库中缺失的已选项仍可搜索和取消。
 * @param props - 分组名、资源目录、受控选择、更新回调及翻译函数。
 * @returns 搜索框、批量操作和复选列表。
 */
export function KitResourcePicker({ label, options, selected, onChange, t, expanded, renderFactorySlot }: PickerProps) {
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
        type="search" placeholder={search} aria-label={search} value={query}
        onChange={filter} onKeyDown={preventSubmit}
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
      {expanded
        ? renderFactorySlot('library.picker', {
          items: options, missing, selected, searchLabel: search, query, onQuery: setQuery, onSelect: update,
        }, { fallback: compact })
        : compact}
    </div>
  )
}
