/** 只编辑调用方的选择，不修改资源库的开关、信任或管理状态。 */

import { useCallback, useId, useMemo, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import type { CapabilityItemView } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, Checkbox, ChoiceMenu, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconSearchOutlineRegular, Input,
  SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { filterItems, groupBySource, itemOrigin, locallyDiscovered } from './library-model.ts'
import type { LibraryTranslate } from './LibraryControls.tsx'
import { ConnectionTag } from './LibraryStatus.tsx'
import css from './LibraryPicker.module.css'

type PickerProps = FactoryComponentPropsOf<'library.picker'>
type Collection = 'all' | 'library' | 'local'
interface Group {
  id: string
  label: string
  detail?: string
  names: readonly string[]
}

function stopSubmit(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
}

/**
 * 沿用资源库的检索、来源别名和本地发现分类，选择按当前筛选结果计算。
 * @param props - 调用方的候选项、已选名称和筛选条件。
 * @returns 可按系列浏览的多选列表。
 */
export function LibraryPicker(props: PickerProps) {
  const { items, selected, missing, query, searchLabel, onSelect, onQuery, t } = props
  const names = props.usePreferences(prefs => prefs.groupNames)
  const [collection, setCollection] = useState<Collection>('all')
  const [source, setSource] = useState('')
  const [only, setOnly] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const scopeId = useId()
  const chosen = useMemo(() => new Set(selected), [selected])
  const catalog = useMemo(() => new Map(items.map(item => [item.name, item])), [items])
  const origins = useMemo(() => ({ unknown: t('source.unknown'), bundled: t('source.bundled') }), [t])
  const sources = useMemo(() => [
    { id: '', label: t('view.all') },
    ...groupBySource(items, names, origins).map(group => ({
      id: group.id, label: group.detail ? `${group.label} · ${group.detail}` : group.label,
    })),
  ], [items, names, origins, t])
  const origin = sources.find(entry => entry.id === source)
  const groups = useMemo(() => {
    const matching = filterItems(items, query, origins).filter((item) => {
      if (only && !chosen.has(item.name)) return false
      if (collection !== 'all' && locallyDiscovered(item) !== (collection === 'local')) return false
      return !origin?.id || `source:${itemOrigin(item, origins).key}` === origin.id
    })
    const result: Group[] = groupBySource(matching, names, origins).map(group => ({
      id: group.id, label: group.label, names: group.items.map(item => item.name),
      ...group.detail ? { detail: group.detail } : {},
    }))
    if (missing.length && !origin?.id && collection === 'all') {
      result.unshift({ id: 'missing', label: t('badge.missing'), names: missing })
    }
    return result
  }, [items, query, t, origins, only, chosen, collection, origin, names, missing])
  const ids = groups.map(group => group.id)
  const visible = groups.flatMap(group => group.names)
  const fold = useCallback((targets: readonly string[], closed: boolean) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      for (const id of targets) {
        if (closed) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [])
  const foldAll = useCallback((closed: boolean) => { fold(ids, closed) }, [fold, ids])
  const select = useCallback(() => { onSelect(visible, true) }, [visible, onSelect])
  const invert = useCallback(() => { onSelect(visible, 'invert') }, [visible, onSelect])
  const clear = useCallback(() => { onSelect(visible, false) }, [visible, onSelect])
  const change = useCallback((event: ChangeEvent<HTMLInputElement>) => { onQuery(event.target.value) }, [onQuery])
  return (
    <div className={css.root}>
      <div className={css.controls}>
        <Input type="search" icon={<IconSearchOutlineRegular size={14} />} value={query} aria-label={searchLabel} placeholder={searchLabel} data-modal-autofocus=""
          className={css.filter as string}
          onChange={change} onKeyDown={stopSubmit} />
        <ChoiceMenu label={t('filter.source')} value={origin?.label ?? t('view.all')} items={sources} onSelect={setSource} />
      </div>
      <div className={css.controls}>
        <SegmentedControl<Collection>
          id={scopeId} label={t('filter.collection')} className={css.scope}
          value={collection} onChange={setCollection}
          options={[
            { value: 'all', label: t('view.all') },
            { value: 'library', label: t('collection.library') },
            { value: 'local', label: t('collection.local') },
          ]}
        />
        <Checkbox checked={only} label={t('select.only')} onChange={setOnly} />
      </div>
      <div className={css.selectionBar}>
        <span aria-live="polite" className={css.selectionCount}>{t('select.count', { count: String(chosen.size) })}</span>
        <div className={css.selectionActions}>
          <Button size="sm" disabled={visible.every(name => chosen.has(name))} onClick={select}>{t('select.all')}</Button>
          <Button size="sm" disabled={!visible.length} onClick={invert}>{t('select.invert')}</Button>
          <Button size="sm" disabled={!visible.some(name => chosen.has(name))} onClick={clear}>{t('select.deselectResults')}</Button>
          <GroupFoldActions ids={ids} collapsed={collapsed} onFold={foldAll} t={t} />
        </div>
      </div>
      {groups.length === 0 && <p className={css.empty}>{t('filter.empty')}</p>}
      {groups.map(group => (
        <PickerGroup key={group.id} group={group} catalog={catalog} chosen={chosen} t={t}
          collapsed={collapsed.has(group.id)} fold={fold} onSelect={onSelect} />
      ))}
    </div>
  )
}

/** 只切换当前筛选下的分组，折叠不改变选择范围。 */
function GroupFoldActions({ ids, collapsed, onFold, t }: {
  ids: readonly string[]
  collapsed: ReadonlySet<string>
  onFold: (fold: boolean) => void
  t: LibraryTranslate
}) {
  const collapse = useCallback(() => { onFold(true) }, [onFold])
  const expand = useCallback(() => { onFold(false) }, [onFold])
  return (
    <>
      <Button size="sm" disabled={ids.every(id => collapsed.has(id))} onClick={collapse}>{t('group.collapseAll')}</Button>
      <Button size="sm" disabled={!ids.some(id => collapsed.has(id))} onClick={expand}>{t('group.expandAll')}</Button>
    </>
  )
}

type SelectionProps = Pick<PickerProps, 't' | 'onSelect'>

function PickerGroup({ group, collapsed, fold, chosen, catalog, t, onSelect }: SelectionProps & {
  group: Group
  collapsed: boolean
  fold: (ids: readonly string[], closed: boolean) => void
  chosen: ReadonlySet<string>
  catalog: ReadonlyMap<string, CapabilityItemView>
}) {
  const count = group.names.filter(name => chosen.has(name)).length
  const toggle = useCallback(() => { fold([group.id], !collapsed) }, [fold, group.id, collapsed])
  const check = useCallback((include: boolean) => { onSelect(group.names, include) }, [group.names, onSelect])
  const Chevron = collapsed ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
  return (
    <section className={css.group} data-library-group={group.id}>
      <div className={css.groupHead}>
        <Checkbox className={css.check} label={t('select.item', { name: group.label })} checked={count === group.names.length}
          indeterminate={count > 0 && count < group.names.length} onChange={check} />
        <button type="button" className={`${css.groupToggle} ${css.toggle}`} onClick={toggle}
          aria-expanded={!collapsed} aria-label={t('group.toggle', { name: group.label })}>
          <Chevron size={12} aria-hidden="true" />
          <span className={css.groupName}>{group.label}</span>
          <span className={css.count}>{count}/{group.names.length}</span>
        </button>
        {group.detail && <span className={css.groupDetail} title={group.detail}>{group.detail}</span>}
      </div>
      {!collapsed && (
        <ul className={css.rows}>
          {group.names.map(name => (
            <PickerItem key={name} name={name} item={catalog.get(name)} checked={chosen.has(name)} onSelect={onSelect} t={t} />
          ))}
        </ul>
      )}
    </section>
  )
}

function PickerItem({ name, item, checked, t, onSelect }: SelectionProps & {
  name: string
  item: CapabilityItemView | undefined
  checked: boolean
}) {
  const check = useCallback((include: boolean) => { onSelect([name], include) }, [onSelect, name])
  return (
    <li className={css.row} data-capability-item={name} data-selected={checked || undefined}>
      <div className={css.main}>
        <Checkbox label={name} checked={checked} onChange={check} />
        {item?.description && <span className={css.description} title={item.description}>{item.description}</span>}
      </div>
      {item && (
        <div className={css.meta}>
          <Tag tone="neutral">{t(locallyDiscovered(item) ? 'collection.local' : 'collection.library')}</Tag>
          {item.bundled && <Tag tone="neutral">{t('badge.bundled')}</Tag>}
          {item.scope === 'project' && <Tag tone="info">{t('badge.project')}</Tag>}
          {item.kind === 'mcp' && <ConnectionTag state={item.mcpStatus} t={t} />}
          {item.kind === 'skill' && !item.effective && <Tag tone="quiet">{t('status.inactive')}</Tag>}
          <span className={css.calls} title={t('calls.week', { count: String(item.calls) })}>{t('calls', { count: String(item.calls) })}</span>
        </div>
      )}
    </li>
  )
}
