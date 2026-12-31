/** 设置里的“聊天框预设”页：选一层，在聊天框预览里改它的值，拖动各层调整优先次序，最后一起保存。 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ActionMenu, Button, IconRefreshOutlineRegular, PageBlank, PageCard, PageHeading, PageRowsSkeleton, PageSaveBar, useRowOrder,
  type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { AgentPresetSettingsState } from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type { PermissionCatalogState, PermissionDefaults, PermissionModeMap } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEFAULT_ORDER, hasDefaults, valuesAt, withValuesAt } from '@deepseek-ai/dsh-session-defaults/resolve'
import type {
  DefaultsScope, DefaultsScopeKind, EditableScope, ModelRoute, SessionDefaults, SessionDefaultsSettings, SessionDefaultsView, StartText,
} from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { buildCatalog } from './catalog.ts'
import { Composer, type EditedLayer, type Highlight } from './Composer.tsx'
import { FIELDS } from './fields.ts'
import { isEditable, scopeKey, type ComposerField } from './layers.ts'
import { LayerStack } from './LayerStack.tsx'
import type { SaveProblem, SessionDefaultsController, SessionDefaultsPageState } from './page-store.ts'
import { contextFor, placeOf, previewOf, rowsOf, unusedOf, type LayerRow, type PreviewContext, type PreviewInput } from './preview.ts'
import { ScopeBar } from './ScopeBar.tsx'
import { Strip } from './Strip.tsx'
import { Unused } from './Unused.tsx'
import css from './SessionDefaultsPage.module.css'

/** 工作区列表里页面用到的部分。 */
export interface WorkspaceTitles {
  readonly items: readonly { readonly workspaceId: WorkspaceId; readonly title: string }[]
}

/** 页面的数据来源和操作。 */
export interface SessionDefaultsPageInjected {
  hooks: {
    page: HostObservable<SessionDefaultsPageState>
    modes: HostObservable<AgentPresetSettingsState>
    permissions: HostObservable<PermissionCatalogState>
    permissionModes: HostObservable<PermissionModeMap>
    models: HostObservable<ModelCatalogState>
    workspaces: HostObservable<WorkspaceTitles>
  }
  /** 读取各层和模式名单。 */
  load: () => void
  edit: SessionDefaultsController['edit']
  revert: () => void
  save: () => void
  modeName: (id: string) => string
  permissionChoice: PermissionDefaults['choice']
  /** 需要确认的权限在写入草稿之前先问用户。 */
  confirmPermission: PermissionDefaults['confirm']
  /** 主视图正在显示的工作区；没有时用列表中的第一个。 */
  currentWorkspace: () => WorkspaceId | undefined
}

/** 完整的组件属性。 */
export type SessionDefaultsPageProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.sessionDefaults'>
  & InjectFace<SessionDefaultsPageInjected>

/**
 * 画“聊天框预设”页。
 * @param props - 组合后的插槽属性。
 * @returns 页面；读取之前显示占位行。
 */
export function SessionDefaultsPage(props: SessionDefaultsPageProps): ReactNode {
  const { load, t, usePage } = props
  const state = usePage(value => value)
  useEffect(() => { load() }, [load])
  const { view, draft, status } = state
  if (view !== null && draft !== null) return <Editor {...props} state={state} view={view} settings={draft} />
  return (
    <div className={css.page}>
      <PageHeading title={t('title')} />
      {status === 'error'
        ? <PageBlank title={t('loadFailed')}><Button variant="outline" size="sm" onClick={load}>{t('retry')}</Button></PageBlank>
        : <PageRowsSkeleton label={t('loading')} />}
    </div>
  )
}

/** 正在编辑的层和预览的位置；关闭页面后不保留。 */
interface Selection {
  readonly scope: EditableScope
  /** 用户还没有换过位置时为 undefined。 */
  readonly context: PreviewContext | undefined
}

function Editor({
  confirmPermission, currentWorkspace, edit, modeName, permissionChoice, revert, save, settings, state, t, view,
  useModels, useModes, usePermissionModes, usePermissions, useWorkspaces,
}: SessionDefaultsPageProps & {
  readonly state: SessionDefaultsPageState
  readonly view: SessionDefaultsView
  readonly settings: SessionDefaultsSettings
}): ReactNode {
  const modes = useModes(value => value)
  const permissions = usePermissions(value => value)
  const permissionModes = usePermissionModes(value => value)
  const models = useModels(value => value)
  const workspaces = useWorkspaces(value => value.items)
  const { groups, writable } = view
  const catalog = useMemo(
    () => buildCatalog({ modes, modeName, permissions, permissionChoice, models, workspaces, groups }),
    // permissionChoice 和 modeName 的结果随权限注册表和文案变化，所以依赖里有 permissionModes 和 t。
    [modes, modeName, permissions, permissionChoice, permissionModes, models, workspaces, groups, t],
  )
  const [opened] = useState(currentWorkspace)
  const [selection, setSelection] = useState<Selection>({ scope: { kind: 'user' }, context: undefined })
  const [highlight, setHighlight] = useState<Highlight>({})
  const [announcement, setAnnouncement] = useState('')
  const { scope } = selection
  const editingKey = scopeKey(scope)
  const settled = useMemo((): PreviewInput => {
    const context = selection.context ?? placeOf(catalog, opened ?? catalog.workspaces[0]?.id)
    const input = { data: { ...view, settings }, catalog, context }
    // 编辑供应商或模型时，次序和其他层的改动都可能换掉会话的模型；预览要始终停在正在编辑的这个模型上。
    return scope.kind === 'provider' || scope.kind === 'model' ? { ...input, context: contextFor(input, scope) } : input
  }, [catalog, opened, scope, selection.context, settings, view])
  const { context } = settled
  const route = previewOf(settled, t).route
  const rows = useMemo(() => rowsOf(settled, route, t), [route, settled, t])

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
  const order = useRowOrder(kinds, writable && !state.saving, (id, to) => { place(id as DefaultsScopeKind, to) })
  const above = useRef<HTMLDivElement>(null)
  const { dragging } = order
  // 预览变化会让列表上方的内容变高或变矮；拖动时固定高度，免得各行从指针下面移开。
  useLayoutEffect(() => {
    const element = above.current
    if (element === null || dragging === null) return
    element.style.height = `${element.getBoundingClientRect().height}px`
    return () => { element.style.height = '' }
  }, [dragging])
  // 拖动时聊天框和各格先显示落在这里的结果；松手才改次序。
  const dropped = droppedOrder(kinds, order)
  const shown = dropped === undefined ? settled : {
    ...settled, data: { ...settled.data, settings: { ...settings, order: [...dropped].reverse() } },
  }
  const preview = previewOf(shown, t)

  const pick = useCallback((next: DefaultsScope): void => {
    // 默认层的来源不能点，这里只是把类型收窄。
    /* v8 ignore next */
    if (!isEditable(next)) return
    setHighlight({})
    setSelection({ scope: next, context: contextFor(settled, next) })
  }, [settled])
  const moveTo = useCallback((next: PreviewContext): void => { setSelection({ scope, context: next }) }, [scope])
  const write = useCallback((field: ComposerField, values: SessionDefaults): void => {
    edit((current) => {
      const { [field]: _previous, ...others } = valuesAt(current, scope)
      return withValuesAt(current, scope, { ...others, ...values })
    })
  }, [edit, scope])
  const choose = useCallback((field: ComposerField, id: string | undefined): void => {
    const apply = (): void => {
      // 换了预设的模型，就让预览跟随它。
      if (field === 'model') {
        const { route: _assumed, ...place } = context
        moveTo(place)
      }
      write(field, id === undefined ? {} : FIELDS[field].valuesOf(id))
    }
    if (field !== 'permission' || id === undefined) apply()
    else void confirmPermission(id).then((confirmed) => { if (confirmed) apply() })
  }, [confirmPermission, context, moveTo, write])
  const writeStartText = useCallback((value: StartText | undefined): void => {
    write('startText', value === undefined ? {} : { startText: value })
  }, [write])
  const showWorkspace = useCallback((id: WorkspaceId): void => {
    moveTo({ ...placeOf(catalog, id), ...withRoute(context.route) })
  }, [catalog, context.route, moveTo])
  const showRoute = useCallback((next: ModelRoute | undefined): void => {
    moveTo({ ...placeOf(catalog, context.workspaceId), ...withRoute(next) })
  }, [catalog, context.workspaceId, moveTo])
  const raise = useCallback((): void => {
    // 按钮随提示一起消失，先把焦点移到预览上。
    above.current?.focus({ preventScroll: true })
    place(scope.kind, 0)
  }, [place, scope.kind])
  const restoreOrder = useCallback((): void => { reorder([...DEFAULT_ORDER].reverse()) }, [reorder])
  const editable = writable && !state.saving
  const editing: EditedLayer = {
    scope, key: editingKey, own: valuesAt(settings, scope), writable: editable, onChoose: choose, onStartText: writeStartText,
  }
  return (
    <div className={css.page}>
      <PageHeading title={t('title')}>
        {writable && (
          <ActionMenu label={t('more')} onSelect={restoreOrder} items={[{
            id: 'order', label: t('order.restore'), icon: <IconRefreshOutlineRegular size={16} />, disabled: settings.order.join() === DEFAULT_ORDER.join(),
          }]} />
        )}
      </PageHeading>
      <ScopeBar editing={scope} catalog={catalog} context={context} route={route} onPick={pick} t={t} />
      <div ref={above} className={css.above} tabIndex={-1} data-held={dragging !== null || undefined}>
        {!writable && <Strip><span className={css.stripText}>{t('readOnly')}</span></Strip>}
        {state.problem?.kind === 'conflict' && (
          <Strip tone="warning">
            <span className={css.stripText}>{t('conflict')}</span>
            <Button variant="outline" size="sm" onClick={revert}>{t('reload')}</Button>
          </Strip>
        )}
        {preview.missing !== undefined && <Strip tone="warning"><span className={css.stripText}>{t('missing', preview.missing)}</span></Strip>}
        {writable && !hasDefaults(settings) && !state.dirty && <Strip><span className={css.stripText}>{t('empty')}</span></Strip>}
        <Composer preview={preview} catalog={catalog} context={context} editing={editing}
          highlight={highlight} onHighlight={setHighlight} onJump={pick}
          onWorkspace={showWorkspace} onRoute={showRoute} t={t} />
        <Unused unused={unusedOf(shown, scope)} catalog={catalog} onPick={pick} t={t}
          onRaise={editable && kinds[0] !== scope.kind ? raise : undefined} />
      </div>
      <PageCard>
        <LayerStack rows={rows} preview={preview} order={order} editingKey={editingKey}
          highlight={highlight} onHighlight={setHighlight} onPick={pick} t={t} />
      </PageCard>
      <span className={css.announcement} role="status">{announcement}</span>
      {state.dirty && (
        <PageSaveBar status={t('unsaved')} error={problemText(state.problem, t)} cancelLabel={t('revert')} saveLabel={t('save')}
          busy={state.saving} saveDisabled={state.problem?.kind === 'conflict'} onCancel={revert} onSave={save} />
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

function withRoute(route: ModelRoute | undefined): PreviewContext {
  return route === undefined ? {} : { route }
}

function problemText(problem: SaveProblem | null, t: SessionDefaultsPageProps['t']): string | undefined {
  if (problem === null) return undefined
  if (problem.kind === 'conflict') return t('conflict.short')
  return problem.reason === undefined ? t('saveFailed') : t('saveFailedReason', { reason: problem.reason })
}
