/** “最终结果”：保存以后，在所选工作区新建的会话得到的全部内容。内容全部来自 Host 的预览，这里只负责显示。 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, IconLayersOutlineRegular, IconPersonalizationOutlineRegular, PageNotice,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEFAULT_ORDER, layersUsing } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { ModelRoute, SessionDefaultsPreview, SessionDefaultsView, SkippedDefault } from '@deepseek-ai/dsh-session-defaults/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { modelName, sourceName, type DefaultsCatalog, type ValueName } from './catalog.ts'
import { Composer } from './Composer.tsx'
import { FIELDS } from './fields.ts'
import { COMPOSER_FIELDS, scopeKey, sourceKey, type ComposerField } from './layers.ts'
import {
  appliedSource, composerSources, rowsOf, type ComposerPreview, type PreviewContext, type ValueSource,
} from './preview.ts'
import { ResourceRows } from './ResourceRows.tsx'
import type { ItemNames } from './names.ts'
import type { PreviewRequest } from './result-store.ts'
import { SourceMark } from './SourceMark.tsx'
import { renameTarget } from './targets-store.ts'
import { useCatalog } from './use-catalog.ts'
import composerCss from './Composer.module.css'
import css from './Parts.module.css'

/** “最终结果”的完整属性。 */
export type FinalResultProps = FactoryComponentPropsOf<'sessionDefaults.result'>

/** 显示一份结果所需的数据。 */
interface ShownResult {
  readonly value: SessionDefaultsPreview
  readonly catalog: DefaultsCatalog
  readonly names: ItemNames
  readonly t: FinalResultProps['t']
}

const NO_GROUPS: SessionDefaultsView['groups'] = []

/**
 * 画最终结果。
 * @param props - 正在编辑的内容、各层的草稿和注入的数据。
 * @returns 只读的聊天框、没有用上的内容，以及提示词预设、技能和 MCP 服务器。
 */
export function FinalResult(props: FinalResultProps): ReactNode {
  const { targets, draft, show, close, retry, loadNames, currentWorkspace, useNames, useResult, t } = props
  const names = useNames(value => value)
  const result = useResult(value => value)
  const catalog = useCatalog(props, targets.view?.groups ?? NO_GROUPS)
  const [chosen, setChosen] = useState<{ readonly workspaceId?: WorkspaceId; readonly route?: ModelRoute | undefined }>({})
  const [opened] = useState(currentWorkspace)
  const { draft: settings, item } = targets
  const uses = useMemo(() => settings === null ? [] : layersUsing(settings, item), [item, settings])
  const workspaceId = chosen.workspaceId ?? firstWorkspace(uses, catalog) ?? opened ?? catalog.workspaces[0]?.id
  // 只作为供应商或模型的默认值时，用默认模型看不到它。
  const route = 'route' in chosen ? chosen.route : firstRoute(uses, catalog)
  const waiting = targets.view === null && targets.status === 'loading'
  const request = useMemo((): PreviewRequest => ({
    ...workspaceId === undefined ? {} : { workspaceId },
    ...route === undefined ? {} : { route },
    ...settings === null ? {} : { settings: item.id === draft.id ? settings : renameTarget(settings, item, draft.id) },
    ...draft.kind === 'kit' ? { draftKit: { id: draft.id, document: draft.document } } : { draftPromptPreset: { id: draft.id, document: draft.document } },
    // 没有设为任何一层的默认值时，看用户在会话里手动选用它的结果。
    ...draft.kind === 'kit' && uses.length === 0 ? { kit: draft.id } : {},
  }), [draft, item, route, settings, uses, workspaceId])
  useEffect(() => { loadNames() }, [loadNames])
  useEffect(() => { if (!waiting) show(request) }, [request, show, waiting])
  useEffect(() => close, [close])
  const setWorkspace = useCallback((id: WorkspaceId): void => { setChosen(previous => ({ ...previous, workspaceId: id })) }, [])
  const setRoute = useCallback((next: ModelRoute | undefined): void => { setChosen(previous => ({ ...previous, route: next })) }, [])

  const { status, value, error } = result
  const shown = value === null ? undefined : { value, catalog, names: withDraft(names, draft), t }
  const context: PreviewContext = {
    ...workspaceId === undefined ? {} : { workspaceId },
    ...route === undefined ? {} : { route },
  }
  return (
    <section className={css.result} aria-label={t('result')} aria-busy={status === 'loading'}>
      <h3 className={css.resultTitle}>{t('result')}</h3>
      {shown === undefined
        ? status === 'loading' && <div className={css.skeleton} role="status" aria-label={t('loading')}><span /><span /><span /></div>
        : (
          <Composer preview={composerOf(shown, settings?.order ?? DEFAULT_ORDER, context)} catalog={catalog} context={context}
            onWorkspace={setWorkspace} onRoute={setRoute} t={t}>
            <KitAndPrompts {...shown} />
          </Composer>
        )}
      {status === 'error' && (
        <PageNotice tone="warning">
          <span className={css.stripText}>{t('result.failed', { reason: error ?? '' })}</span>
          <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
        </PageNotice>
      )}
      {shown !== undefined && (
        <>
          <NotUsed {...shown} draft={draft} targeted={uses.length > 0} place={catalog.workspaces.find(({ id }) => id === workspaceId)?.name ?? t('place.none')} />
          {shown.value.skipped.map(skipped => (
            <PageNotice key={`${skipped.field}:${skipped.value}`} tone="warning"><Skipped {...shown} skipped={skipped} /></PageNotice>
          ))}
          <KitNotes {...shown} />
          <ResourceRows {...shown} />
        </>
      )}
    </section>
  )
}

/** 目标里第一个工作区，或者第一个分组里的第一个工作区。 */
function firstWorkspace(uses: ReturnType<typeof layersUsing>, catalog: DefaultsCatalog): WorkspaceId | undefined {
  for (const { scope } of uses) {
    if (scope.kind === 'workspace') return scope.workspaceId
    if (scope.kind === 'group') return catalog.groups.find(({ id }) => id === scope.groupId)?.workspaceIds[0]
  }
  return undefined
}

function firstRoute(uses: ReturnType<typeof layersUsing>, catalog: DefaultsCatalog): ModelRoute | undefined {
  const scope = uses[0]?.scope
  if (scope?.kind === 'model') return { provider: scope.provider, model: scope.model }
  if (scope?.kind !== 'provider') return undefined
  const model = catalog.providers?.find(({ id }) => id === scope.provider)?.models[0]
  return model === undefined ? undefined : { provider: scope.provider, model: model.id }
}

/** 正在编辑的内容用草稿里的名称。 */
function withDraft(names: ItemNames, draft: FinalResultProps['draft']): ItemNames {
  const { id, document: { name } } = draft
  return draft.kind === 'kit'
    ? { ...names, kits: new Map(names.kits).set(id, name) }
    : { ...names, promptPresets: new Map(names.promptPresets).set(id, name) }
}

/** 把 Host 的结果换成聊天框预览的内容；会话里实际的值与来源给出的不同时，以会话为准。 */
function composerOf({ value, catalog, t }: ShownResult, order: SessionDefaultsView['settings']['order'], context: PreviewContext): ComposerPreview {
  const { session } = value
  const { agentPreset, model, permission } = session
  const route = { provider: model.provider, model: model.model }
  const sources = composerSources(value.resolved, route, catalog, t)
  const values = {
    ...agentPreset === undefined ? {} : { agentPreset },
    ...model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort },
    permission,
    model: route,
  }
  const actual: Partial<Record<ComposerField, ValueName>> = {}
  const kept: Record<ComposerField, readonly ValueSource[]> = { ...sources }
  for (const field of COMPOSER_FIELDS) {
    if (field === 'startText') continue
    const id = FIELDS[field].idOf(values)
    if (id === undefined) kept[field] = []
    else if (id !== appliedSource(sources[field])?.id) actual[field] = FIELDS[field].nameOf(id, catalog, route)
  }
  return { rows: rowsOf({ order, context, catalog }, route, t), sources: kept, route, actual }
}

/** 第二行：会话使用的套装和提示词预设的数量。 */
function KitAndPrompts({ value, catalog, names, t }: ShownResult): ReactNode {
  const { kit, promptPresets } = value
  const kitName = (id: string): string => id === '' ? t('kit.none') : names.kits.get(id) ?? id
  const sources = (value.resolved.kit?.contributions ?? []).map((contribution): ValueSource => {
    const text = kitName(contribution.value)
    return {
      text, short: text, usable: true, id: contribution.value, scope: contribution.scope, effect: contribution.effect,
      key: sourceKey(contribution), layerKey: scopeKey(contribution.scope), layer: sourceName(contribution, catalog, t),
    }
  })
  return (
    <span className={css.second}>
      <span className={composerCss.seat}>
        <span className={css.static}>
          <IconLayersOutlineRegular size={16} />
          <span className={composerCss.text} data-unset={kit === undefined || undefined}>{kitName(kit?.id ?? '')}</span>
        </span>
        <SourceMark label={t('label.kit')} sources={sources} t={t} />
      </span>
      {promptPresets !== undefined && (
        <span className={css.static}>
          <IconPersonalizationOutlineRegular size={16} />
          <span className={composerCss.text} data-unset={promptPresets.active.length === 0 || undefined}>
            {promptPresets.active.length === 0 ? t('prompts.none') : t('prompts.count', { count: promptPresets.active.length })}
          </span>
        </span>
      )}
    </span>
  )
}

/** 正在编辑的内容没有用在这个会话里时，说明用的是什么。 */
function NotUsed({ value, catalog, names, draft, targeted, place, t }: ShownResult & Pick<FinalResultProps, 'draft'> & {
  readonly targeted: boolean
  readonly place: string
}): ReactNode {
  const text = ((): string | undefined => {
    // 不能使用的原因另有一条说明。
    if (value.skipped.some(({ field, value: id }) => id === draft.id && field === (draft.kind === 'kit' ? 'kit' : 'promptPresets'))) return undefined
    if (draft.kind === 'prompt-preset') {
      const { active, dropped } = value.promptPresets ?? { active: [], dropped: [] }
      const cause = dropped.find(({ id }) => id === draft.id)?.cause
      if (cause !== undefined) return t(`reason.${cause}`)
      return targeted && !active.some(({ id }) => id === draft.id) ? t('notCovered.promptPreset', { place }) : undefined
    }
    if (value.kit?.id === draft.id) return undefined
    const top = value.resolved.kit?.contributions.findLast(({ effect }) => effect === 'applied')
    if (top === undefined) return t('notCovered.kit', { place })
    return t('notUsed', { layer: sourceName(top, catalog, t), kit: top.value === '' ? t('kit.none') : names.kits.get(top.value) ?? top.value })
  })()
  return text === undefined ? null : <PageNotice tone="warning"><span className={css.stripText}>{text}</span></PageNotice>
}

/** 各层给出、但没有写入会话的一个值，和不能使用的原因。 */
function Skipped({ skipped, value: { session }, catalog, names, t }: ShownResult & { readonly skipped: SkippedDefault }): ReactNode {
  const { field, missing, reason, sources, value } = skipped
  const name = ((): string => {
    switch (field) {
      case 'kit': return names.kits.get(value) ?? value
      case 'promptPresets': return names.promptPresets.get(value) ?? value
      case 'model': {
        const slash = value.indexOf('/')
        return modelName(catalog, { provider: value.slice(0, slash), model: value.slice(slash + 1) }).text
      }
      default: return FIELDS[field].nameOf(value, catalog, session.model).text
    }
  })()
  return (
    <span className={css.stripText}>
      {t(`skipped.${reason}`, {
        field: t(`label.${field}`), value: name, names: (missing ?? []).map(referent => referent.name).join(t('list.separator')),
      })}
      {sources.length > 0 && (
        <span className={css.muted}>{t('source.from', { layer: sources.map(source => sourceName(source, catalog, t)).join(t('list.separator')) })}</span>
      )}
    </span>
  )
}

/** 套装能用，但它列出的一些项目现在用不了。 */
function KitNotes({ value: { kit }, t }: ShownResult): ReactNode {
  const disabled = kit?.disabled?.map(({ name }) => name) ?? []
  const untrusted = kit?.untrusted ?? []
  return (
    <>
      {disabled.length > 0 && <PageNotice><span className={css.stripText}>{t('kit.disabled', { names: disabled.join(t('list.separator')) })}</span></PageNotice>}
      {untrusted.length > 0 && (
        <PageNotice tone="warning"><span className={css.stripText}>{t('kit.untrusted', { names: untrusted.join(t('list.separator')) })}</span></PageNotice>
      )}
    </>
  )
}
