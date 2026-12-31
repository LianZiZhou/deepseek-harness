/**
 * The Library's prompt presets page: the presets in the order they stack in, and a page of its own for the one that is
 * open. Edits are staged and written on save; the switch, the order, and the default are written at once.
 */

import { useCallback, useEffect, type ReactNode } from 'react'
import { Button, IconPersonalizationOutlineRegular, Modal, PageBlank, PageRoot, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot, SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { DefaultTargetsEditor } from '@deepseek-ai/dsh-client-ui-session-defaults/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  PromptPresetScope, PromptRule, PromptRuleKind, PromptTemplateSelector,
} from '@deepseek-ai/dsh-prompt-presets/types'
// Type-only: the `library.page` slot this page registers into.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ModelsDevState } from './models-dev-store.ts'
import type { PageNotice, PreviewScope, PromptPresetPageState } from './page-store.ts'
import type { Blocker } from './preset-model.ts'
import { PresetEditor } from './PresetEditor.tsx'
import { PresetList } from './PresetList.tsx'
import css from './PresetsPage.module.css'

/** Registration-side business face of the page. */
export interface PromptPresetPageInjected {
  hooks: {
    /** Page state bound by the renderer as usePromptPresetPage. */
    promptPresetPage: SnapshotStore<PromptPresetPageState>
    /** Catalog of the chat model menu, bound by the renderer as usePromptPresetModelCatalog. */
    promptPresetModelCatalog: ObservableSnapshot<ModelCatalogState>
    /** models.dev catalog bound by the renderer as usePromptPresetModelsDev. */
    promptPresetModelsDev: SnapshotStore<ModelsDevState>
    /** Active locale bound by the renderer as useLocale, for dates. */
    locale: ObservableSnapshot<LocaleSnapshot>
  }
  /** Read the roster. */
  load: () => Promise<void>
  /** Open one preset's page. */
  select: (id: string) => void
  /** Open the page of a new preset. */
  beginCreate: () => void
  /** 以一个预设的内容打开新预设的页面。 */
  duplicate: (id: string, name: string) => void
  /** 修改打开的预设在哪些层作为默认值；与预设一起保存。 */
  changeTargets: DefaultTargetsEditor['change']
  /** 放弃这些改动，并重新读取各层。 */
  reloadTargets: () => void
  /** 让打开的预设不再是部署的默认预设；与预设一起保存。 */
  dropDefault: () => void
  /** Return to the list, asking first when the draft has unsaved edits. */
  closeEditor: () => void
  /** Give up the staged edits after asking; a new preset closes. */
  discard: () => void
  /** Resolve the unsaved-changes question. */
  confirmSwitch: () => void
  cancelSwitch: () => void
  setId: (id: string) => void
  /** The complaint about a new preset's id, when there is one. */
  idBlocker: () => Blocker | undefined
  setName: (name: string) => void
  setDescription: (description: string) => void
  /** Replace the model-name patterns, one per line. */
  setAutoModels: (autoModels: string) => void
  /** Order and name provider groups as the chat model menu does. */
  pickerGroups: (groups: readonly ModelProviderGroup[]) => readonly ModelProviderGroup[]
  /** Read the model catalog again now. */
  refreshModelCatalog: () => void
  /** Read the models.dev catalog once, when it has not been read yet. */
  ensureModelsDev: () => void
  /** Ask the Host to download models.dev now. */
  refreshModelsDev: () => void
  /** Turn one preset on or off for every task, written at once. */
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  /** Move one preset to an index of the global order, written at once. */
  move: (id: string, to: number) => Promise<void>
  /** Make the open preset run alone when it applies. */
  setExclusive: (exclusive: boolean) => void
  /** Replace the open preset's model selectors. */
  setMatch: (match: readonly PromptTemplateSelector[]) => void
  /** Preview the draft over the task's other presets, or alone. */
  setPreviewScope: (scope: PreviewScope) => void
  /** Check or uncheck one agent scope of the automatic selection. */
  setAutoScope: (scope: PromptPresetScope, checked: boolean) => void
  /** Append a rule and answer its editor key; undefined while no draft is open. */
  addRule: (kind: PromptRuleKind) => string | undefined
  removeRule: (key: string) => void
  /** Move a rule to an index of its stack. */
  moveRule: (key: string, to: number) => void
  patchRule: (key: string, rule: PromptRule) => void
  setRuleEnabled: (key: string, enabled: boolean) => void
  save: () => Promise<void>
  /** Make one preset the default of tasks that name none; `''` clears it. */
  setDefault: (id: string) => Promise<void>
  confirmDelete: (id: string | null) => void
  remove: () => Promise<void>
  /** Redraw the preview now. */
  refreshPreview: () => void
  dismissNotice: () => void
}

/** Full component props. */
export type PromptPresetPageProps =
  PropsRuntime<'library.page'>
  & PropsLocale<'settings.promptPreset'>
  & PropsRenderFactories
  & InjectFace<PromptPresetPageInjected>

/** Props every part of the page shares: the page props plus the read state. */
export type PagePartProps = PromptPresetPageProps & { readonly state: PromptPresetPageState }

/**
 * Render one part of the prompt presets page.
 * @param props - the part the Library asks for, and the page's face.
 * @returns the rail glyph, the number of presets, or the page.
 */
export function PresetsPage(props: PromptPresetPageProps): ReactNode {
  switch (props.view) {
    case 'icon': return <IconPersonalizationOutlineRegular size={16} />
    case 'count': return <PresetCount {...props} />
    case 'page': return <Page {...props} />
    /* v8 ignore next -- the part union is closed. */
    default: return assertNever(props.view)
  }
}

/** The number of stored presets, which reads the roster on first display. */
function PresetCount({ load, usePromptPresetPage }: PromptPresetPageProps): ReactNode {
  useEffect(() => { void load() }, [load])
  return usePromptPresetPage(state => state.status === 'ready' ? state.rows.length : null)
}

function Page(props: PromptPresetPageProps): ReactNode {
  const { usePromptPresetPage, load, dismissNotice, t } = props
  const state = usePromptPresetPage(value => value)
  const retry = useCallback((): void => { void load() }, [load])
  useEffect(() => { void load() }, [load])
  // The toast belongs to this page; it does not wait for the next visit.
  useEffect(() => dismissNotice, [dismissNotice])

  const part: PagePartProps = { ...props, state }
  const body = (): ReactNode => {
    if (state.status === 'unavailable') return <PageBlank title={t('unavailable')} />
    if (state.status === 'error' && state.rows.length === 0) {
      return (
        <div role="alert">
          <PageBlank title={t('loadFailed')} hint={state.error ?? undefined}>
            <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
          </PageBlank>
        </div>
      )
    }
    return state.draft === null ? <PresetList {...part} /> : <PresetEditor {...part} draft={state.draft} />
  }
  const { draft } = state
  const entry = draft?.creating === true ? '' : draft?.id ?? null
  return (
    <>
      <PageRoot entry={entry}>{body()}</PageRoot>
      <LeaveDialog {...part} />
      <DeleteDialog {...part} />
      {state.notice === null
        ? null
        : <Toast key={state.notice.id} tone="success" text={noticeText(state.notice, t)} onDone={dismissNotice} />}
    </>
  )
}

function noticeText(notice: PageNotice, t: PromptPresetPageProps['t']): string {
  return t(`notice.${notice.kind}`, { name: notice.name })
}

/** The unsaved-changes question. */
function LeaveDialog({ state, confirmSwitch, cancelSwitch, t }: PagePartProps): ReactNode {
  if (state.pendingSwitch === null) return null
  return (
    <Modal
      open
      onClose={cancelSwitch}
      title={t('unsavedTitle')}
      closeLabel={t('unsavedKeep')}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus onClick={cancelSwitch}>{t('unsavedKeep')}</Button>
          <Button variant="outline" className={css.dangerConfirm} onClick={confirmSwitch}>{t('unsavedDiscard')}</Button>
        </>
      )}
    />
  )
}

/** The delete confirmation. */
function DeleteDialog({ state, confirmDelete, remove, t }: PagePartProps): ReactNode {
  const dismiss = useCallback((): void => { confirmDelete(null) }, [confirmDelete])
  const confirm = useCallback((): void => { void remove() }, [remove])
  const { pendingDelete: id, deleteRefused } = state
  if (id === null) return null
  const refusal = deleteRefused?.reason === undefined ? t('deleteRefused') : t('deleteRefusedReason', { reason: deleteRefused.reason })
  return (
    <Modal
      open
      onClose={dismiss}
      title={t('deleteTitle', { name: state.rows.find(row => row.promptPreset === id)?.name ?? id })}
      description={t(state.layeredDefaults ? 'deleteLayered' : 'deleteDescription')}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={dismiss}>{t('cancel')}</Button>
          <Button variant="outline" className={css.dangerConfirm} disabled={state.deleting} onClick={confirm}>
            {state.deleting ? t('deleting') : t('deleteConfirm')}
          </Button>
        </>
      )}
    >
      {deleteRefused === null ? null : <p className={css.error} role="alert">{refusal}</p>}
    </Modal>
  )
}
