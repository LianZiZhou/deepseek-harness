/**
 * The Library's Scenario kits page: the stored kits, a page of its own for the one that is open, and YAML import and
 * export. Edits are staged and written on save, so an abandoned draft stores nothing.
 */

import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import {
  ActionMenu, Button, GlyphButton, HintMark, IconAgentPresetOutlineRegular, IconDownloadOutlineRegular, IconPlusOutlineRegular, Modal,
  PageBlank, PageHeading, PageRoot, PageRow, PageRows, PageRowsSkeleton, Tag, Toast, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `library.page` slot this page registers into, and the factories it renders.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ScenarioKitRow } from '@deepseek-ai/dsh-scenario-kits/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { KitEditor } from './KitEditor.tsx'
import { KitIcon } from './KitIcon.tsx'
import { KitImportDialog } from './KitImportDialog.tsx'
import { kitDescription, kitWarnings } from './KitSeat.tsx'
import { includedKits, nameOfKit, type KitDraft, type KitDraftBlocker, type KitPageState } from './kit-store.ts'
import type { AgentPresetOption } from './settings-store.ts'
import css from './KitsPage.module.css'

/** Registration-side business face of the page. */
export interface KitPageInjected {
  hooks: {
    /** Page state bound by the renderer as useKitPage. */
    kitPage: SnapshotStore<KitPageState>
  }
  load: () => Promise<void>
  /** Read the project's Skills and MCP servers again after a failure. */
  loadResources: () => Promise<void>
  /** Open the page of a new kit. */
  beginCreate: () => void
  /** Open one kit's page. */
  edit: (kit: string) => void
  patch: (patch: Partial<Omit<KitDraft, 'creating' | 'dirty' | 'revision'>>) => void
  /** Return to the list, asking first when the draft has unsaved edits. */
  closeEditor: () => void
  /** Resolve the unsaved-changes question. */
  confirmClose: () => void
  cancelClose: () => void
  /** Give up the staged edits after asking; a new kit closes. */
  discard: () => void
  /** The reason the open draft cannot be saved yet. */
  blocker: () => KitDraftBlocker | undefined
  save: () => Promise<void>
  confirmDelete: (kit: string | null) => void
  remove: () => Promise<void>
  /** Download kits as one YAML file; empty downloads every kit. */
  download: (kits: readonly string[]) => Promise<void>
  beginImport: () => void
  patchImport: (patch: { yaml?: string; replace?: boolean }) => void
  runImport: () => Promise<void>
  closeImport: () => void
  dismissNotice: () => void
  /** Name an Agent preset in the active language. */
  modeName: (option: AgentPresetOption) => string
}

/** Full component props. */
export type KitPageProps =
  PropsRuntime<'library.page'>
  & PropsLocale<'settings.scenarioKit'>
  & PropsRenderFactories
  & InjectFace<KitPageInjected>

/** Props every part of the page shares: the page props plus the read state. */
export type KitPartProps = KitPageProps & { readonly state: KitPageState }

/** Localized copy of the page. */
export type KitTranslate = TranslateNS<'settings.scenarioKit'>

/**
 * Render one part of the Scenario kits page.
 * @param props - the part the Library asks for, and the page's face.
 * @returns the rail glyph, the number of kits, or the page.
 */
export function KitsPage(props: KitPageProps): ReactNode {
  switch (props.view) {
    case 'icon': return <IconAgentPresetOutlineRegular size={16} />
    case 'count': return <KitCount {...props} />
    case 'page': return <Page {...props} />
    /* v8 ignore next -- the part union is closed. */
    default: return assertNever(props.view)
  }
}

/** The number of stored kits, which reads the roster on first display. */
function KitCount({ load, useKitPage }: KitPageProps): ReactNode {
  useEffect(() => { void load() }, [load])
  return useKitPage(state => state.status === 'ready' ? state.rows.length : null)
}

function Page(props: KitPageProps): ReactNode {
  const { useKitPage, load, dismissNotice, t } = props
  const state = useKitPage(value => value)
  const retry = useCallback((): void => { void load() }, [load])
  useEffect(() => { void load() }, [load])
  // The toast belongs to this page; it does not wait for the next visit.
  useEffect(() => dismissNotice, [dismissNotice])

  const part: KitPartProps = { ...props, state }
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
    return state.draft === null ? <KitList {...part} /> : <KitEditor {...part} draft={state.draft} />
  }
  const { draft } = state
  const entry = draft?.creating === true ? '' : draft?.id ?? null
  return (
    <>
      <PageRoot entry={entry}>{body()}</PageRoot>
      <LeaveDialog {...part} />
      <DeleteDialog {...part} />
      {state.importer === null ? null : <KitImportDialog {...part} importer={state.importer} />}
      {state.notice === null
        ? null
        : (
          <Toast key={state.notice.id} tone="success" text={t(`notice.${state.notice.kind}`, { name: state.notice.name })}
            onDone={dismissNotice} />
        )}
    </>
  )
}

/**
 * Name an Agent preset by id.
 * @param props - the presets the Host offers and their localized names.
 * @param id - the preset id.
 * @returns its name, or the id of a preset the Host does not offer.
 */
export function modeNameOf({ state, modeName }: Pick<KitPartProps, 'state' | 'modeName'>, id: string): string {
  const option = state.agentPresets.find(preset => preset.id === id)
  return option === undefined ? id : modeName(option)
}

function KitList(props: KitPartProps): ReactNode {
  const { state, beginCreate, beginImport, download, renderFactorySlot, t } = props
  const { rows, writable } = state
  const loading = state.status !== 'ready' && rows.length === 0
  const act = useCallback((id: string): void => {
    if (id === 'import') beginImport()
    else void download([])
  }, [beginImport, download])
  const items: MenuEntry[] = [
    ...writable ? [{ id: 'import', label: t('importKits') }] : [],
    ...rows.length === 0 ? [] : [{ id: 'export', label: t('exportAll') }],
  ]
  return (
    <>
      <PageHeading title={t('nav')} count={loading ? undefined : rows.length}>
        {/* Whether a kit's Skills and MCP servers exist depends on the project. */}
        {renderFactorySlot('library.project', {})}
        {loading || items.length === 0 ? null : <ActionMenu label={t('more')} items={items} onSelect={act} />}
        {loading || !writable
          ? null
          : (
            <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={beginCreate}>
              {t('new')}
            </Button>
          )}
      </PageHeading>
      {loading || writable ? null : <p className={css.muted}>{t('readOnly')}</p>}
      {state.error === null ? null : <p className={css.error} role="alert">{t('error', { message: state.error })}</p>}
      {loading ? <PageRowsSkeleton label={t('loading')} /> : null}
      {!loading && rows.length === 0 ? <PageBlank icon={<IconAgentPresetOutlineRegular size={24} />} title={t('empty')} /> : null}
      {rows.length === 0 ? null : <PageRows label={t('nav')}>{rows.map(row => <KitRow key={row.kit} {...props} row={row} />)}</PageRows>}
    </>
  )
}

/** What a kit chooses, in a few words. */
function kitSummary(props: KitPartProps, { expansion }: ScenarioKitRow): string {
  const { t } = props
  const counts = [
    ['summary.templates', expansion.promptTemplates.length],
    ['summary.skills', expansion.skills?.items.length ?? 0],
    ['summary.mcp', expansion.mcp?.items.length ?? 0],
  ] as const
  return [
    ...expansion.agentPreset === undefined ? [] : [modeNameOf(props, expansion.agentPreset)],
    ...counts.filter(([, count]) => count > 0).map(([key, count]) => t(key, { count: String(count) })),
  ].join(' · ')
}

/** What stands in the way of a kit, counted: what is missing first, then what waits for trust, then what is off. */
function warningCount(row: ScenarioKitRow, t: KitTranslate): string {
  if (row.missing.length > 0) return t('row.missing', { count: String(row.missing.length) })
  if (row.untrusted !== undefined) return t('row.untrusted', { count: String(row.untrusted.length) })
  return t('row.disabled', { count: String(row.disabled?.length ?? 0) })
}

function KitRow(props: KitPartProps & { readonly row: ScenarioKitRow }): ReactNode {
  const { state, row, edit, t } = props
  const { kit, document } = row
  const open = useCallback((): void => { edit(kit) }, [edit, kit])
  const parents = includedKits(document)
  const description = kitDescription(row, t)
  const warning = kitWarnings(row, t, 'missingTitle')
  return (
    <PageRow
      id={kit}
      name={document.name}
      onOpen={open}
      icon={<KitIcon icon={document.icon} size={16} />}
      tags={(
        <>
          {row.source === 'deployment' ? <Tag tone="outline">{t('shipped')}</Tag> : null}
          {warning === undefined ? null : <HintMark warning label={warningCount(row, t)} text={warning} />}
        </>
      )}
      meta={[
        ...description === undefined ? [] : [description],
        ...parents.length === 0 ? [] : [t('extendsTag', { name: parents.map(parent => nameOfKit(state.rows, parent)).join(t('listSeparator')) })],
      ]}
      column={{ text: kitSummary(props, row) }}
      end={<KitActions {...props} />}
    />
  )
}

/**
 * A kit's further actions: a menu, or the export alone for a kit that cannot be deleted.
 * @param props - the kit, the page state, and the actions.
 * @returns the button.
 */
export function KitActions({ row, state, download, confirmDelete, t }: Pick<KitPartProps, 'state' | 'download' | 'confirmDelete' | 't'> & {
  readonly row: ScenarioKitRow
}): ReactNode {
  const { kit } = row
  const deletable = state.writable && row.source === 'user'
  const items = useMemo((): MenuEntry[] => [
    { id: 'export', label: t('exportKit') },
    { type: 'separator', id: 'danger' },
    { id: 'delete', label: t('deleteKit'), danger: true },
  ], [t])
  const exportKit = useCallback((): void => { void download([kit]) }, [download, kit])
  const act = useCallback((id: string): void => {
    if (id === 'delete') confirmDelete(kit)
    else exportKit()
  }, [confirmDelete, exportKit, kit])
  return deletable
    ? <ActionMenu label={t('actions', { name: row.document.name })} items={items} busy={state.saving} onSelect={act} />
    : <GlyphButton label={t('exportNamed', { name: row.document.name })} onClick={exportKit}><IconDownloadOutlineRegular size={16} aria-hidden="true" /></GlyphButton>
}

/** The unsaved-changes question. */
function LeaveDialog({ state, confirmClose, cancelClose, t }: KitPartProps): ReactNode {
  if (state.pendingClose === null) return null
  return (
    <Modal
      open
      onClose={cancelClose}
      title={t('unsavedTitle')}
      closeLabel={t('unsavedKeep')}
      footer={(
        <>
          <Button variant="outline" data-modal-autofocus onClick={cancelClose}>{t('unsavedKeep')}</Button>
          <Button variant="outline" className={css.dangerConfirm} onClick={confirmClose}>{t('unsavedDiscard')}</Button>
        </>
      )}
    />
  )
}

/** The delete confirmation, which names the kits that still include this one. */
function DeleteDialog({ state, confirmDelete, remove, t }: KitPartProps): ReactNode {
  const dismiss = useCallback((): void => { confirmDelete(null) }, [confirmDelete])
  const confirm = useCallback((): void => { void remove() }, [remove])
  const kit = state.pendingDelete
  if (kit === null) return null
  const users = state.rows.filter(row => includedKits(row.document).includes(kit)).map(row => row.document.name)
  return (
    <Modal
      open
      onClose={dismiss}
      title={t('deleteTitle', { name: nameOfKit(state.rows, kit) })}
      description={users.length === 0 ? t('deleteDescription') : t('inUse', { names: users.join(t('listSeparator')) })}
      closeLabel={t('cancel')}
      footer={(
        <>
          <Button variant="outline" onClick={dismiss}>{t('cancel')}</Button>
          <Button variant="outline" className={css.dangerConfirm} disabled={state.saving || users.length > 0} onClick={confirm}>
            {t(state.saving ? 'deleting' : 'deleteKit')}
          </Button>
        </>
      )}
    />
  )
}
