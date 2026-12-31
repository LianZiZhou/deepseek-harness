/** 设置里的“聊天框预设”页：编辑全局层，并打开资源库里编辑全部层的页面。 */
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import {
  IconChevronRightOutlineRegular, PageHeading, PageNotice, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { hasDefaults, valuesAt } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { EditableScope, SessionDefaultsSettings } from '@deepseek-ai/dsh-session-defaults/types'
import type { CapabilityLayersState } from './capability-store.ts'
import { Composer, type EditedLayer, type Highlight } from './Composer.tsx'
import { DefaultsEditor } from './DefaultsEditor.tsx'
import { Conflict, DefaultsGate, DraftBar, useLayerValues, type DefaultsEditorInjected, type EditorPartProps } from './EditorParts.tsx'
import { LAYERS, scopeKey } from './layers.ts'
import { previewOf } from './preview.ts'
import { useCatalog } from './use-catalog.ts'
import css from './SessionDefaultsPage.module.css'

/** 页面的数据来源和操作。 */
export interface SessionDefaultsPageInjected extends DefaultsEditorInjected {
  hooks: DefaultsEditorInjected['hooks'] & {
    /** 资源库现在能否打开“新会话默认”页。 */
    libraryPage: HostObservable<boolean>
  }
  /** 打开资源库的“新会话默认”页。 */
  openLibrary: () => void
}

/** 完整的组件属性。 */
export type SessionDefaultsPageProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.sessionDefaults'>
  & InjectFace<SessionDefaultsPageInjected>

/** 全局层；引用不变，回调才不会每次都换。 */
const GLOBAL: EditableScope = { kind: 'user' }
const COUNTED = ['group', 'workspace', 'provider', 'model'] as const

/**
 * 画“聊天框预设”页。
 * @param props - 组合后的插槽属性。
 * @returns 全局层的编辑器；资源库没有“新会话默认”页时，这里编辑全部层。
 */
export function SessionDefaultsPage(props: SessionDefaultsPageProps): ReactNode {
  const { close, openLibrary, t, useLibraryPage } = props
  const listed = useLibraryPage(value => value)
  const open = useCallback((): void => {
    close()
    openLibrary()
  }, [close, openLibrary])
  return (
    <DefaultsGate title={t('title')} face={props}>
      {parts => listed ? <GlobalEditor {...parts} onOpen={open} /> : <DefaultsEditor {...parts} title={t('title')} />}
    </DefaultsGate>
  )
}

function GlobalEditor(props: EditorPartProps & { readonly onOpen: () => void }): ReactNode {
  const { onOpen, settings, state, switches, t, useEditor, view } = props
  const catalog = useCatalog(props, view.groups)
  const saving = useEditor(value => value.saving)
  const [highlight, setHighlight] = useState<Highlight>({})
  // 只看全局层：其他层的值在资源库里查看和修改。
  const preview = useMemo(() => previewOf({
    data: { ...view, sharedKits: {}, settings: { order: settings.order, user: settings.user, groups: {}, workspaces: {}, providers: {} } },
    catalog, context: {},
  }, t), [catalog, settings.order, settings.user, t, view])
  const values = useLayerValues(props, GLOBAL)
  const editing: EditedLayer = {
    scope: GLOBAL, key: scopeKey(GLOBAL), own: valuesAt(settings, GLOBAL), writable: view.writable && !saving && !state.saving,
    onChoose: values.choose, onStartText: values.writeStartText,
  }
  return (
    <div className={css.page}>
      <PageHeading title={t('title')} />
      {!view.writable && <PageNotice><span className={css.stripText}>{t('readOnly')}</span></PageNotice>}
      <Conflict {...props} />
      {preview.missing !== undefined && <PageNotice tone="warning"><span className={css.stripText}>{t('missing', preview.missing)}</span></PageNotice>}
      {view.writable && !hasDefaults(settings) && !state.dirty && <PageNotice><span className={css.stripText}>{t('empty')}</span></PageNotice>}
      <Composer preview={preview} catalog={catalog} context={{}} editing={editing} highlight={highlight} onHighlight={setHighlight} t={t} />
      <LayersRow counts={filledLayers(settings, switches)} onOpen={onOpen} t={t} />
      <DraftBar {...props} />
    </div>
  )
}

function LayersRow({ counts, onOpen, t }: Pick<EditorPartProps, 't'> & {
  readonly counts: Readonly<Record<typeof COUNTED[number], number>>
  readonly onOpen: () => void
}): ReactNode {
  return (
    <button type="button" className={css.layers} aria-label={t('layers.open')} onClick={onOpen}>
      <span className={css.layersName}>{t('layers.open')}</span>
      <span className={css.layerCounts}>
        {COUNTED.map((kind) => {
          const Icon = LAYERS[kind].icon
          const count = counts[kind]
          return (
            <Tooltip key={kind} label={t('field.named', { field: t(`layer.${kind}`), value: count })} side="top" delayMs={300} portal>
              <span className={css.layerCount} data-unset={count === 0 || undefined}><Icon size={16} />{count > 0 && count}</span>
            </Tooltip>
          )
        })}
      </span>
      <IconChevronRightOutlineRegular size={16} />
    </button>
  )
}

/** 每一类里设过默认值或开关的层的数量。 */
function filledLayers(
  { groups, workspaces, providers }: SessionDefaultsSettings, { draft }: CapabilityLayersState,
): Readonly<Record<typeof COUNTED[number], number>> {
  const filled = (layers: Readonly<Record<string, object>>): string[] =>
    Object.entries(layers).flatMap(([id, values]) => Object.keys(values).length === 0 ? [] : [id])
  const switched = (layers: CapabilityLayersState['draft'], kind: 'groups' | 'workspaces'): string[] =>
    Object.entries(layers?.[kind] ?? {}).flatMap(([id, { skills, mcp }]) => filled({ skills, mcp }).length === 0 ? [] : [id])
  const routes = Object.values(providers)
  return {
    group: new Set([...filled(groups), ...switched(draft, 'groups')]).size,
    workspace: new Set([...filled(workspaces), ...switched(draft, 'workspaces')]).size,
    provider: routes.filter(({ defaults = {} }) => Object.keys(defaults).length > 0).length,
    model: routes.reduce((sum, { models = {} }) => sum + filled(models).length, 0),
  }
}
