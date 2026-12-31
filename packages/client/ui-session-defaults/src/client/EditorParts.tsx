/** 资源库页和设置页共用的部分：注入的数据、读取状态、写入一层的回调、冲突提示和保存栏。 */
import { useCallback, useEffect, type ReactNode } from 'react'
import { Button, PageBlank, PageHeading, PageNotice, PageRowsSkeleton, PageSaveBar } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PermissionDefaults } from '@deepseek-ai/dsh-client-ui-permission-presets/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { valuesAt, withValuesAt } from '@deepseek-ai/dsh-session-defaults/resolve'
import type {
  EditableScope, SessionDefaults, SessionDefaultsSettings, SessionDefaultsView, StartText,
} from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { CapabilityLayersController, CapabilityLayersState, ServerProblem } from './capability-store.ts'
import type { EditedLayer } from './Composer.tsx'
import { countChanges, type DefaultsEditorController, type EditorState } from './editor-store.ts'
import { FIELDS } from './fields.ts'
import type { ItemNames } from './names.ts'
import type { SessionDefaultsController, SessionDefaultsPageState } from './page-store.ts'
import type { FinalResultState, PreviewRequest } from './result-store.ts'
import type { CatalogInjected } from './use-catalog.ts'
import css from './SessionDefaultsPage.module.css'

/** 编辑各层默认值所需的数据来源和操作。草稿和正在编辑的层都在控制器里，页面关闭后仍然保留。 */
export interface DefaultsEditorInjected extends CatalogInjected {
  hooks: CatalogInjected['hooks'] & {
    page: HostObservable<SessionDefaultsPageState>
    /** 分组和工作区的技能与 MCP 服务器开关。 */
    switches: HostObservable<CapabilityLayersState>
    editor: HostObservable<EditorState>
    names: HostObservable<ItemNames>
    /** Host 按草稿算出的新会话。 */
    preview: HostObservable<FinalResultState>
    /** 预览的工作区里不会启动的项目服务器。 */
    servers: HostObservable<ReadonlyMap<string, ServerProblem>>
  }
  /** 读取各层、开关和模式名单。 */
  load: () => void
  edit: SessionDefaultsController['edit']
  editSwitches: CapabilityLayersController['edit']
  select: DefaultsEditorController['select']
  /** 放弃全部改动。 */
  revert: () => void
  /** 只放弃默认值的改动，并重新读取。 */
  revertSettings: () => void
  /** 只放弃开关的改动，并重新读取。 */
  revertSwitches: () => void
  save: () => void
  /** 预览这个请求；与正在显示的相同时不重复请求。 */
  showPreview: (request: PreviewRequest) => void
  retryPreview: () => void
  closePreview: () => void
  loadNames: (workspaceId: WorkspaceId | undefined) => void
  loadServers: (workspaceId: WorkspaceId | undefined) => void
  /** 需要确认的权限在写入草稿之前先问用户。 */
  confirmPermission: PermissionDefaults['confirm']
  /** 主视图正在显示的工作区；没有时用列表中的第一个。 */
  currentWorkspace: () => WorkspaceId | undefined
}

/** 两个页面都有的属性。 */
export type DefaultsEditorFace = InjectFace<DefaultsEditorInjected> & PropsLocale<'settings.sessionDefaults'>

/** 读到各层之后的属性。 */
export interface EditorPartProps extends DefaultsEditorFace {
  readonly state: SessionDefaultsPageState
  readonly view: SessionDefaultsView
  /** 编辑后的各层。 */
  readonly settings: SessionDefaultsSettings
  readonly switches: CapabilityLayersState
}

/**
 * 读取各层，读到之后画编辑器。
 * @param props.title - 页面标题。
 * @param props.face - 注入的数据和操作。
 * @param props.children - 由读到的内容画出编辑器。
 * @returns 编辑器；读到之前是占位行，读取失败时可以重试。
 */
export function DefaultsGate({ title, face, children }: {
  readonly title: string
  readonly face: DefaultsEditorFace
  readonly children: (props: EditorPartProps) => ReactNode
}): ReactNode {
  const { load, t, usePage, useSwitches } = face
  const state = usePage(value => value)
  const switches = useSwitches(value => value)
  useEffect(() => { load() }, [load])
  const { view, draft, status } = state
  if (view !== null && draft !== null) return children({ ...face, state, view, settings: draft, switches })
  return (
    <div className={css.page}>
      <PageHeading title={title} />
      {status === 'error'
        ? <PageBlank title={t('loadFailed')}><Button variant="outline" size="sm" onClick={load}>{t('retry')}</Button></PageBlank>
        : <PageRowsSkeleton label={t('loading')} />}
    </div>
  )
}

/** 写入一层的回调。 */
export interface LayerValues {
  /** 用新的值替换一个字段；空对象表示沿用。 */
  readonly write: (field: keyof SessionDefaults, values: SessionDefaults) => void
  readonly choose: EditedLayer['onChoose']
  readonly writeStartText: (value: StartText | undefined) => void
}

/**
 * 得出写入一层的回调。
 * @param props - 修改草稿和确认权限的操作。
 * @param scope - 正在编辑的层。
 * @param onModel - 换了这一层的模型时调用。
 * @returns 回调。
 */
export function useLayerValues(
  { confirmPermission, edit }: Pick<EditorPartProps, 'confirmPermission' | 'edit'>, scope: EditableScope, onModel?: () => void,
): LayerValues {
  const write = useCallback((field: keyof SessionDefaults, values: SessionDefaults): void => {
    edit((current) => {
      const { [field]: _previous, ...others } = valuesAt(current, scope)
      return withValuesAt(current, scope, { ...others, ...values })
    })
  }, [edit, scope])
  const choose = useCallback<EditedLayer['onChoose']>((field, id) => {
    const apply = (): void => {
      if (field === 'model') onModel?.()
      write(field, id === undefined ? {} : FIELDS[field].valuesOf(id))
    }
    if (field !== 'permission' || id === undefined) apply()
    else void confirmPermission(id).then((confirmed) => { if (confirmed) apply() })
  }, [confirmPermission, onModel, write])
  const writeStartText = useCallback((value: StartText | undefined): void => {
    write('startText', value === undefined ? {} : { startText: value })
  }, [write])
  return { write, choose, writeStartText }
}

/**
 * 说明别处先保存了修改；默认值和开关分别重新载入。
 * @param props - 两部分的状态和操作。
 * @returns 提示条；没有冲突时没有内容。
 */
export function Conflict({ state, switches, revertSettings, revertSwitches, t }: EditorPartProps): ReactNode {
  const notice = (text: string, onReload: () => void): ReactNode => (
    <PageNotice tone="warning">
      <span className={css.stripText}>{text}</span>
      <Button variant="outline" size="sm" onClick={onReload}>{t('reload')}</Button>
    </PageNotice>
  )
  return (
    <>
      {state.problem?.kind === 'conflict' && notice(t('conflict'), revertSettings)}
      {switches.problem === 'conflict' && notice(t('switches.conflict'), revertSwitches)}
    </>
  )
}

/**
 * 画保存栏；两部分的改动合在一起计数、保存和还原。
 * @param props - 两部分的状态和操作。
 * @returns 保存栏；没有改动时没有内容。
 */
export function DraftBar(props: EditorPartProps): ReactNode {
  const { revert, save, settings, state, switches, t, useEditor, view } = props
  const saving = useEditor(value => value.saving)
  if (!state.dirty && !switches.dirty) return null
  const count = countChanges({ saved: view.settings, draft: settings, savedSwitches: switches.view, changes: switches.changes })
  // 默认值先保存，它有冲突时开关也不会保存。
  const blocked = state.problem?.kind === 'conflict' || (!state.dirty && switches.problem === 'conflict')
  return (
    <PageSaveBar status={t('unsaved', { count })} error={problemText(props)} cancelLabel={t('revert')} saveLabel={t('save')}
      busy={saving || state.saving} saveDisabled={blocked} onCancel={revert} onSave={save} />
  )
}

function problemText({ state: { problem }, switches, t }: EditorPartProps): string | undefined {
  if (problem?.kind === 'conflict') return t('conflict.short')
  if (problem !== null) return problem.reason === undefined ? t('saveFailed') : t('saveFailedReason', { reason: problem.reason })
  if (switches.problem === null) return undefined
  return t(switches.problem === 'conflict' ? 'switches.conflict.short' : 'switches.failed')
}
