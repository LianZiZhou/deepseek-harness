/** 各层默认值的完整编辑器：范围条、聊天框、没有用上的值、层的列表和资源行。资源库的“新会话默认”页使用它。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ActionMenu, Button, IconRefreshOutlineRegular, IconTrashOutlineRegular, Modal, PageCard, PageHeading, PageNotice, useRowOrder,
  type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CapabilityLayerMaps } from '@deepseek-ai/dsh-capability-library/types'
import { DEFAULT_ORDER, hasDefaults, valuesAt, withValuesAt } from '@deepseek-ai/dsh-session-defaults/resolve'
import type {
  DefaultsScope, DefaultsScopeKind, ModelRoute, PreviewedCapability, PromptPresetDefaults,
} from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { hasSwitches, unusedSwitches, withCapabilities, type CapabilityField } from './capabilities.ts'
import { NO_SWITCHES, switchesAt } from './capability-store.ts'
import { layerName } from './catalog.ts'
import { Composer, type EditedLayer, type Highlight } from './Composer.tsx'
import { Conflict, DraftBar, useLayerValues, type EditorPartProps } from './EditorParts.tsx'
import { KitNotes, Skipped, type ShownResult } from './FinalResult.tsx'
import { isEditable, LAYER_FIELDS, scopeKey, sourceKey } from './layers.ts'
import { LayerStack } from './LayerStack.tsx'
import {
  appliedSource, contextFor, placeOf, previewOf, rowsOf, unusedOf, type LayerRow, type PreviewContext, type PreviewInput, type UnusedGroup,
} from './preview.ts'
import { ResourceRows } from './ResourceRows.tsx'
import type { PreviewRequest } from './result-store.ts'
import { ScopeBar } from './ScopeBar.tsx'
import { Unused } from './Unused.tsx'
import { useCatalog } from './use-catalog.ts'
import css from './SessionDefaultsPage.module.css'
import partsCss from './Parts.module.css'

const NO_LAYERS: CapabilityLayerMaps = { groups: {}, workspaces: {} }
const NO_ITEMS: readonly PreviewedCapability[] = []

/**
 * 画完整的编辑器。
 * @param props - 各层的数据、草稿和回调，以及页面标题。
 * @returns 编辑器。
 */
export function DefaultsEditor(props: EditorPartProps & { readonly title: string }): ReactNode {
  const {
    closePreview, currentWorkspace, edit, editSwitches, load, loadNames, loadServers, retryPreview, select, settings, showPreview, state,
    switches, t, title, useEditor, useNames, usePreview, useServers, view,
  } = props
  const { groups, writable } = view
  const { context: chosen, saving, scope } = useEditor(value => value)
  const names = useNames(value => value)
  const result = usePreview(value => value)
  const problems = useServers(value => value)
  const catalog = useCatalog(props, groups, names)
  const [opened] = useState(currentWorkspace)
  const [highlight, setHighlight] = useState<Highlight>({})
  const [announcement, setAnnouncement] = useState('')
  const [clearing, setClearing] = useState(false)
  const editingKey = scopeKey(scope)
  const settled = useMemo((): PreviewInput => {
    const context = chosen ?? placeOf(catalog, opened ?? catalog.workspaces[0]?.id)
    const input = { data: { ...view, settings }, catalog, context }
    // 编辑供应商或模型时，次序和其他层的改动都可能换掉会话的模型；预览要始终停在正在编辑的这个模型上。
    return scope.kind === 'provider' || scope.kind === 'model' ? { ...input, context: contextFor(input, scope) } : input
  }, [catalog, chosen, opened, scope, settings, view])
  const { context } = settled
  const { workspaceId } = context
  useEffect(() => { loadNames(workspaceId) }, [loadNames, workspaceId])
  useEffect(() => { loadServers(workspaceId) }, [loadServers, workspaceId])
  useEffect(() => closePreview, [closePreview])
  const settledPreview = previewOf(settled, t)
  const { route } = settledPreview
  const rows = useMemo(() => rowsOf({ order: settings.order, context, catalog }, route, t), [catalog, context, route, settings.order, t])

  const kinds = useMemo(() => [...settings.order].reverse(), [settings.order])
  const reorder = useCallback((next: readonly DefaultsScopeKind[]): void => {
    edit(current => ({ ...current, order: [...next].reverse() }))
  }, [edit])
  const place = useCallback((kind: DefaultsScopeKind, to: number): void => {
    const next = kinds.filter(other => other !== kind)
    next.splice(to, 0, kind)
    reorder(next)
    const layer = (rows.find(row => row.kind === kind) as LayerRow).name
    setAnnouncement(t('order.moved', { layer, position: to + 1, count: kinds.length }))
  }, [kinds, reorder, rows, t])
  const editable = writable && !saving && !state.saving
  const order = useRowOrder(kinds, editable, (id, to) => { place(id as DefaultsScopeKind, to) })
  const above = useRef<HTMLDivElement>(null)
  const { dragging } = order
  // 预览变化会让列表上方的内容变高或变矮；拖动时固定高度，免得各行从指针下面移开。
  useLayoutEffect(() => {
    const element = above.current
    if (element === null || dragging === null) return
    element.style.height = `${element.getBoundingClientRect().height}px`
    return () => { element.style.height = '' }
  }, [dragging])
  // 拖动时聊天框、各格和资源行先显示落在这里的结果；松手才改次序。
  const dropped = droppedOrder(kinds, order)
  const droppedKey = dropped?.join()
  const shownSettings = useMemo(() => droppedKey === undefined
    ? settings : { ...settings, order: (droppedKey.split(',') as DefaultsScopeKind[]).reverse() }, [droppedKey, settings])
  const shown = { ...settled, data: { ...settled.data, settings: shownSettings } }
  const { route: assumed } = context
  const { changes, dirty: switched, draft: layers, status: switchStatus } = switches
  const request = useMemo((): PreviewRequest => ({
    settings: shownSettings,
    ...workspaceId === undefined ? {} : { workspaceId },
    ...assumed === undefined ? {} : { route: assumed },
    ...switched ? { capabilities: changes } : {},
  }), [assumed, changes, shownSettings, switched, workspaceId])
  useEffect(() => { showPreview(request) }, [request, showPreview])

  const { value } = result
  const stale = result.answered?.workspaceId !== workspaceId
  const own = valuesAt(settings, scope)
  const ownSwitches = hasSwitches(scope) && layers !== null ? switchesAt(layers, scope) : NO_SWITCHES
  const items = useMemo((): readonly PreviewedCapability[] | undefined => {
    const answered = value?.capabilities
    // 分组里没有工作区时，Host 没有能用到这一层的会话可以预览；显示这一层自己的开关。
    if (answered === undefined || scope.kind !== 'group' || workspaceId !== undefined) return answered
    return answered.map((item) => {
      const given = ownSwitches[item.kind === 'skill' ? 'skills' : 'mcp'][item.name]
      return given === undefined ? item
        : { ...item, enabled: given === 'on', decidedBy: { by: 'group', groupId: scope.groupId }, overridden: [] }
    })
  }, [ownSwitches, scope, value, workspaceId])
  const served = value === null ? switchStatus !== 'absent' : items !== undefined
  const fields = LAYER_FIELDS.filter((field) => {
    if (field === 'kit') return catalog.kits !== undefined
    if (field === 'promptPresets') return catalog.prompts !== undefined
    return field === 'skills' || field === 'mcp' ? served : true
  })
  const preview = withCapabilities(previewOf(shown, t), layers ?? NO_LAYERS, items ?? NO_ITEMS, catalog, t)
  const kit = appliedSource(preview.sources.kit)

  const pick = useCallback((next: DefaultsScope): void => {
    // 默认层的来源不能点，这里只是把类型收窄。
    /* v8 ignore next */
    if (!isEditable(next)) return
    setHighlight({})
    select(next, contextFor(settled, next))
  }, [select, settled])
  const moveTo = useCallback((next: PreviewContext): void => { select(scope, next) }, [scope, select])
  const follow = useCallback((): void => {
    // 换了预设的模型，就让预览跟随它。
    const { route: _assumed, ...located } = context
    moveTo(located)
  }, [context, moveTo])
  const values = useLayerValues(props, scope, follow)
  const { write } = values
  const writePrompts = useCallback((next: PromptPresetDefaults | undefined): void => {
    write('promptPresets', next === undefined ? {} : { promptPresets: next })
  }, [write])
  const writeSwitch = useCallback((field: CapabilityField, name: string, next: 'on' | 'off' | undefined): void => {
    if (!hasSwitches(scope)) return
    editSwitches(scope, (current) => {
      const { [name]: _previous, ...others } = current[field]
      return { ...current, [field]: next === undefined ? others : { ...others, [name]: next } }
    })
  }, [editSwitches, scope])
  const showWorkspace = useCallback((id: WorkspaceId): void => {
    moveTo({ ...placeOf(catalog, id), ...assumed === undefined ? {} : { route: assumed } })
  }, [assumed, catalog, moveTo])
  const showRoute = useCallback((next: ModelRoute | undefined): void => {
    const { route: _assumed, ...located } = context
    moveTo({ ...located, ...next === undefined ? {} : { route: next } })
  }, [context, moveTo])
  const raise = useCallback((): void => {
    // 按钮随提示一起消失，先把焦点移到预览上。
    above.current?.focus({ preventScroll: true })
    place(scope.kind, 0)
  }, [place, scope.kind])
  const clear = useCallback((): void => {
    setClearing(false)
    edit(current => withValuesAt(current, scope, {}))
    if (hasSwitches(scope)) editSwitches(scope, () => NO_SWITCHES)
  }, [edit, editSwitches, scope])
  const act = useCallback((id: string): void => {
    if (id === 'order') reorder([...DEFAULT_ORDER].reverse())
    else setClearing(true)
  }, [reorder])
  const cancelClear = useCallback((): void => { setClearing(false) }, [])

  const editing: EditedLayer = {
    scope, key: editingKey, own, writable: editable, onChoose: values.choose, onStartText: values.writeStartText,
  }
  const name = layerName(scope, catalog, t)
  const switchCount = Object.keys(ownSwitches.skills).length + Object.keys(ownSwitches.mcp).length
  const blank = Object.keys(own).length === 0 && switchCount === 0
  const nothingSet = !hasDefaults(settings) && !state.dirty && !switched && isEmpty(layers)
  const lost = hasSwitches(scope) && !stale ? unusedSwitches(scope, ownSwitches, items ?? NO_ITEMS, workspaceId, kit) : []
  const known: ShownResult | undefined = value === null || stale ? undefined : { value, catalog, names, t }
  return (
    <div className={css.page} data-library-wide="">
      <PageHeading title={title}>
        {writable && (
          <ActionMenu label={t('more')} busy={!editable} onSelect={act} items={[
            {
              id: 'order', label: t('order.restore'), icon: <IconRefreshOutlineRegular size={16} />,
              disabled: settings.order.join() === DEFAULT_ORDER.join(),
            },
            { id: 'clear', label: t('clear', { layer: name }), icon: <IconTrashOutlineRegular size={16} />, disabled: blank },
          ]} />
        )}
      </PageHeading>
      <ScopeBar editing={scope} catalog={catalog} context={context} route={route} onPick={pick} t={t} />
      <div ref={above} className={css.above} tabIndex={-1} data-held={dragging !== null || undefined}>
        {!writable && <PageNotice><span className={css.stripText}>{t('readOnly')}</span></PageNotice>}
        <Conflict {...props} />
        {preview.missing !== undefined && <PageNotice tone="warning"><span className={css.stripText}>{t('missing', preview.missing)}</span></PageNotice>}
        {known?.value.skipped.filter(({ field }) => field !== 'model' || preview.missing === undefined).map(skipped => (
          <PageNotice key={`${skipped.field}:${skipped.value}`} tone="warning"><Skipped {...known} skipped={skipped} /></PageNotice>
        ))}
        {known !== undefined && <KitNotes {...known} listed />}
        {writable && nothingSet && <PageNotice><span className={css.stripText}>{t('empty')}</span></PageNotice>}
        {scope.kind === 'group' && workspaceId === undefined && <PageNotice><span className={css.stripText}>{t('group.empty')}</span></PageNotice>}
        <Composer preview={preview} catalog={catalog} context={context} editing={editing}
          highlight={highlight} onHighlight={setHighlight} onJump={pick} prompts={value?.promptPresets?.active.length}
          onWorkspace={showWorkspace} onRoute={showRoute} t={t} />
        <Unused unused={merged([...unusedOf(shown, scope), ...lost])} catalog={catalog} onPick={pick} t={t}
          onRaise={editable && kinds[0] !== scope.kind ? raise : undefined} />
      </div>
      <PageCard>
        <LayerStack rows={rows} preview={preview} fields={fields} order={order} editingKey={editingKey}
          highlight={highlight} onHighlight={setHighlight} onPick={pick} t={t} />
      </PageCard>
      {switchStatus === 'error' && (
        <PageNotice tone="warning">
          <span className={css.stripText}>{t('switches.loadFailed')}</span>
          <Button variant="outline" size="sm" onClick={load}>{t('retry')}</Button>
        </PageNotice>
      )}
      {result.status === 'error' && (
        <PageNotice tone="warning">
          <span className={css.stripText}>{t('result.failed', { reason: result.error ?? '' })}</span>
          <Button variant="outline" size="sm" onClick={retryPreview}>{t('retry')}</Button>
        </PageNotice>
      )}
      {value === null
        ? result.status === 'loading' && <div className={partsCss.skeleton} role="status" aria-label={t('loading')}><span /></div>
        : (
          <ResourceRows value={items === undefined ? value : { ...value, capabilities: items }}
            catalog={catalog} names={names} t={t}
            editing={{
              scope, prompts: own.promptPresets, switches: layers === null ? undefined : ownSwitches, writable: editable, workspaceId,
              stale, kit, problems, onPrompts: writePrompts, onSwitch: writeSwitch, onJump: pick,
            }} />
        )}
      <span className={css.announcement} role="status">{announcement}</span>
      <DraftBar {...props} />
      {clearing && (
        <Modal open onClose={cancelClear} title={t('clear.title', { layer: name })} closeLabel={t('cancel')} footer={(
          <>
            <Button variant="outline" data-modal-autofocus onClick={cancelClear}>{t('cancel')}</Button>
            <Button variant="outline" className={css.danger} onClick={clear}>{t('clear.confirm')}</Button>
          </>
        )}>
          <p className={css.dialogText}>{t('clear.hint')}</p>
        </Modal>
      )}
    </div>
  )
}

/** 指着落点时的次序；没有在拖动，或落点就是自己时为 undefined。 */
function droppedOrder(kinds: readonly DefaultsScopeKind[], { dragging, target }: RowOrder): readonly DefaultsScopeKind[] | undefined {
  if (dragging === null || target === null || target.id === dragging) return undefined
  const next = kinds.filter(kind => kind !== dragging)
  next.splice(next.indexOf(target.id as DefaultsScopeKind) + (target.side === 'after' ? 1 : 0), 0, dragging as DefaultsScopeKind)
  return next
}

/** 把同一个来源盖住的字段合成一组。 */
function merged(groups: readonly UnusedGroup[]): readonly UnusedGroup[] {
  const bySource = new Map<string, UnusedGroup>()
  for (const group of groups) {
    const key = sourceKey(group.source)
    const { fixed, fields, source } = bySource.get(key) ?? { source: group.source, fields: [], fixed: group.fixed }
    bySource.set(key, { source, fields: [...fields, ...group.fields], ...fixed === true && group.fixed === true ? { fixed } : {} })
  }
  return [...bySource.values()]
}

function isEmpty(layers: CapabilityLayerMaps | null): boolean {
  return layers === null || [...Object.values(layers.groups), ...Object.values(layers.workspaces)]
    .every(({ skills, mcp }) => Object.keys(skills).length === 0 && Object.keys(mcp).length === 0)
}
