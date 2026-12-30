/**
 * The providers page: every configured model provider as a row, a page of its own for each, and a gallery of the ones
 * that can be added.
 * @see [Adding and deleting providers](../../README.md#adding-and-deleting-providers)
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, IconChevronLeftOutlineRegular, Modal, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps, InjectFace, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AuxiliaryModels, auxiliaryActions } from './AuxiliaryModels.tsx'
import { CustomProviderCard } from './CustomProviderCard.tsx'
import type { CustomProviderDraft } from './CustomProviderCard.tsx'
import { DeleteProviderDialog } from './DeleteProviderDialog.tsx'
import type { KeptEdit } from './kept-edit.ts'
import type { ModelsKey } from './locales.ts'
import type { ModelsOperations } from './operations.ts'
import type { StagedEdit } from './ProviderEditor.tsx'
import { keyConfiguredOf } from './provider-target.tsx'
import type { EditorTarget } from './provider-target.tsx'
import { ProviderGallery } from './ProviderGallery.tsx'
import { ProviderList } from './ProviderList.tsx'
import { providerName } from './ProviderMark.tsx'
import { ProviderPage } from './ProviderPage.tsx'
import type { ProviderStatusStore } from './provider-status-store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { SignInStore } from './sign-in-store.ts'
// Type-only: pulls this package's SlotMap merge (the page's extension areas).
import type {} from './slot-contract.ts'
import { PI_AI_ADAPTER_NS, PI_AI_PROFILE_PATH, protocolChoices, reasoningLevelChoices } from './store.ts'
import type { ModelsSettingsStore, ProviderRow } from './store.ts'
import styles from './ModelsSection.module.css'
import css from './ProvidersPanel.module.css'

/** What the providers page shows. `kept` holds the page's unsaved changes until another page replaces it. */
export type ProvidersView =
  /** The configured providers; `from` is the provider whose page was left. */
  | { readonly page: 'list'; readonly from?: string }
  /** One provider's page, also for a provider that is not configured yet. */
  | { readonly page: 'provider'; readonly provider: string; readonly kept?: KeptEdit<StagedEdit> }
  /** The providers that can be added. */
  | { readonly page: 'add' }
  /** The form that declares a provider by its endpoint. */
  | { readonly page: 'custom'; readonly name?: string; readonly kept?: KeptEdit<CustomProviderDraft> }

/** Injected dependencies of {@link ProvidersPanel}. */
export interface ProvidersPanelInjected {
  hooks: {
    /** The directory joined with settings and credentials. */
    snapshot: ModelsSettingsStore['store']
    /** The page shown, kept while another panel is selected. */
    view: SnapshotStore<ProvidersView>
  }
  /** The page store, read on first display and refreshed on pushed invalidations. */
  controller: ModelsSettingsStore
  /** The sign-in controller for the providers whose credential is obtained by conversation. */
  signIn: SignInStore
  /** Account and models.dev states. */
  status: ProviderStatusStore
  /** The Host operations the page invokes. */
  operations: ModelsOperations
  /** Settings schema and immutable path callbacks. */
  schema: SettingsSchemaOperations
  /** Page copy. */
  t: (key: ModelsKey) => string
  /** Show another page of the panel. */
  openView: (view: ProvidersView) => void
}

/** The page's extension areas; see ./slot-contract.ts. */
export type ProvidersSlots = 'settings.models.provider-card' | 'settings.models.provider-section' | 'settings.models.footer'

/** Props of {@link ProvidersPanel}. */
export type ProvidersPanelProps =
  & InjectFace<ProvidersPanelInjected>
  & Pick<GlobalStandardProps, 'useRemoteAccess'>
  & PropsRenderSlots<ProvidersSlots>

/** The crumb that returns to the page above. */
function Crumb({ label, onOpen }: { readonly label: string; readonly onOpen: () => void }): ReactNode {
  return (
    <button type="button" className={css.crumb} onClick={onOpen}>
      <IconChevronLeftOutlineRegular size={14} />
      {label}
    </button>
  )
}

/**
 * Render the providers page and read the directory on first display.
 * @param props - the page store, Host operations, copy, extension areas, and the shown view.
 * @returns the page.
 */
export function ProvidersPanel(props: ProvidersPanelProps): ReactNode {
  const { controller, operations, schema, signIn, status, t, openView, renderSlot } = props
  const mayWrite = props.useRemoteAccess('settings/mutate')
  const state = props.useSnapshot(value => value)
  const view = props.useView(value => value)
  /** Whether the shown page holds a change that leaving it would drop. */
  const [dirty, setDirty] = useState(false)
  const [leaving, setLeaving] = useState<ProvidersView | undefined>(undefined)
  const [deleting, setDeleting] = useState<EditorTarget | undefined>(undefined)
  const [notice, setNotice] = useState<{ readonly text: string; readonly shown: number } | undefined>(undefined)
  /** The route the custom form created, whose page opens when the form closes. */
  const created = useRef<string | undefined>(undefined)
  if (state.status === 'idle') void controller.load()
  const writable = state.writable && mayWrite

  const go = useCallback((next: ProvidersView): void => {
    if (dirty) setLeaving(next)
    else openView(next)
  }, [dirty, openView])
  const leave = useCallback((): void => {
    if (leaving === undefined) return
    setLeaving(undefined)
    setDirty(false)
    openView(leaving)
  }, [leaving, openView])
  const stay = useCallback((): void => { setLeaving(undefined) }, [])
  const reload = useCallback((): void => { void controller.load() }, [controller])
  /** The provider whose page is shown, which the list gives the keyboard when the page is left. */
  const from = view.page === 'provider' ? view.provider : undefined
  const openList = useCallback((): void => { go(from === undefined ? { page: 'list' } : { page: 'list', from }) }, [from, go])
  const openAdd = useCallback((): void => { go({ page: 'add' }) }, [go])
  const openCustom = useCallback((name?: string): void => { go({ page: 'custom', ...name === undefined ? {} : { name } }) }, [go])
  const openProvider = useCallback((provider: string): void => { go({ page: 'provider', provider }) }, [go])

  const rows = state.rows.map((row): ProviderRow => row.entry.provider === 'deepseek-account'
    ? { ...row, entry: { ...row.entry, displayName: t('deepSeekAccount') } } : row)
  const current = view.page === 'provider' ? rows.find(row => row.entry.provider === view.provider) : undefined
  const namespace = current === undefined ? undefined : state.namespaces.get(current.entry.settingsNs)
  const say = useCallback((key: ModelsKey, name: string): void => {
    setNotice(previous => ({ text: t(key).replace('{provider}', () => name), shown: (previous?.shown ?? 0) + 1 }))
  }, [t])
  const hideNotice = useCallback((): void => { setNotice(undefined) }, [])
  const onSaved = useCallback((row: ProviderRow): void => {
    say(row.configured ? 'providerSaved' : 'providerAdded', providerName(row.entry))
    reload()
  }, [reload, say])
  const onDiscarded = useCallback((): void => { openView({ page: 'add' }) }, [openView])
  const onCreated = useCallback((route: string): void => { created.current = route }, [])
  const closeCustom = useCallback((): void => {
    setDirty(false)
    const route = created.current
    created.current = undefined
    if (route === undefined) {
      openView({ page: 'add' })
      return
    }
    // The page of the new provider opens once the directory lists it.
    void controller.load().then(() => {
      openView({ page: 'provider', provider: route })
      say('providerAdded', route)
    })
  }, [controller, openView, say])
  const closeDelete = useCallback((removed: boolean): void => {
    setDeleting(undefined)
    if (!removed) return
    setDirty(false)
    openView({ page: 'list' })
  }, [openView])

  const piAi = state.namespaces.get(PI_AI_ADAPTER_NS)
  const auxiliary = useMemo(() => ({
    ...auxiliaryActions(controller, operations),
    reload: () => controller.reloadAuxiliary(),
  }), [controller, operations])
  const protocols = protocolChoices(piAi, PI_AI_PROFILE_PATH, schema)
  const body = (): ReactNode => {
    // The list also stands in for a page whose provider is gone, such as one deleted in another window.
    if (state.status === 'error' && rows.length === 0) {
      return (
        <div className={css.blank}>
          <p className={css.blankTitle}>{t('loadFailed')}</p>
          <p className={css.blankHint}>{state.error}</p>
          <Button variant="outline" onClick={reload}>{t('retry')}</Button>
        </div>
      )
    }
    if (view.page === 'add') {
      return (
        <>
          <Crumb label={t('providers')} onOpen={openList} />
          <ProviderGallery
            rows={rows.filter(row => state.namespaces.has(row.entry.settingsNs))}
            custom={protocols.length > 0}
            t={t}
            onOpen={openProvider}
            onCustom={openCustom}
          />
        </>
      )
    }
    if (view.page === 'custom' && piAi !== undefined) {
      return (
        <>
          <Crumb label={t('providerAddTitle')} onOpen={openAdd} />
          <header className={css.head}>
            <div className={css.headText}>
              <h1 className={css.title}>{t('providerCustom')}</h1>
              <p className={css.meta}>{t('providerCustomHint')}</p>
            </div>
          </header>
          <div className={styles['pageForm']}>
            <CustomProviderCard
              taken={state.rows.map(row => row.entry.provider)}
              protocols={protocols}
              reasoningLevels={reasoningLevelChoices(piAi, PI_AI_PROFILE_PATH, schema)}
              revision={piAi.revision}
              operations={operations}
              t={t}
              readOnly={!writable}
              {...view.name === undefined ? {} : { initialName: view.name }}
              onDirtyChange={setDirty}
              {...view.kept === undefined ? {} : { kept: view.kept }}
              onCreated={onCreated}
              onClose={closeCustom}
            />
          </div>
        </>
      )
    }
    if (current !== undefined && namespace !== undefined) {
      return (
        <>
          <Crumb label={t('providers')} onOpen={openList} />
          <ProviderPage
            key={current.entry.provider}
            row={current}
            rows={rows}
            namespace={namespace}
            schema={schema}
            operations={operations}
            signIn={signIn}
            status={status}
            extension={renderSlot(
              'settings.models.provider-card',
              { provider: current.entry, configured: current.configured, keyConfigured: keyConfiguredOf(current) },
              { entryKey: current.adapterNs },
            )}
            sections={current.configured
              ? renderSlot('settings.models.provider-section', { provider: current.entry, readOnly: !writable })
              : null}
            t={t}
            readOnly={!writable}
            current={state.status === 'ready'}
            onOpen={openProvider}
            onAdd={openAdd}
            onDelete={setDeleting}
            onDirtyChange={setDirty}
            kept={view.page === 'provider' ? view.kept : undefined}
            onSaved={onSaved}
            onDiscarded={onDiscarded}
          />
        </>
      )
    }
    return (
      <ProviderList
        rows={rows.filter(row => row.configured)}
        namespaces={state.namespaces}
        schema={schema}
        loading={state.status !== 'ready' && rows.length === 0}
        focused={view.page === 'list' ? view.from : undefined}
        signIn={signIn}
        t={t}
        writable={writable}
        footer={(
          <>
            {state.auxiliary === undefined
              ? null
              : <AuxiliaryModels {...auxiliary} data={state.auxiliary} readOnly={!writable} loading={state.status !== 'ready'} t={t} />}
            {renderSlot('settings.models.footer', {})}
          </>
        )}
        onOpen={openProvider}
        onAdd={openAdd}
      />
    )
  }

  return (
    <section className={css.page} aria-label={t('providers')}>
      {/* Each view starts at its top, so a new one gets a scroller of its own. */}
      <div key={view.page === 'provider' ? view.provider : view.page} className={css.scroll}>
        <div className={css.content}>
          {state.status === 'error' && rows.length > 0
            ? (
              <p className={css.stale} role="alert">
                {`${t('loadFailed')}: ${state.error ?? ''}`}
                <button type="button" className={styles['textAction']} onClick={reload}>{t('retry')}</button>
              </p>
            )
            : null}
          {!writable && state.status === 'ready' ? <p className={styles['notice']}>{t('readOnly')}</p> : null}
          {body()}
        </div>
      </div>
      <DeleteProviderDialog
        target={deleting}
        operations={operations}
        controller={controller}
        t={t}
        onClose={closeDelete}
      />
      <Modal
        open={leaving !== undefined}
        onClose={stay}
        title={t('leaveTitle')}
        closeLabel={t('close')}
        className={styles['deleteDialog'] as string}
        footer={(
          <>
            <Button variant="outline" data-modal-autofocus onClick={stay}>{t('leaveStay')}</Button>
            <Button variant="outline" className={styles['deleteConfirm']} onClick={leave}>{t('leaveDiscard')}</Button>
          </>
        )}
      />
      {notice === undefined
        ? null
        : <Toast key={notice.shown} tone="success" text={notice.text} onDone={hideNotice} />}
    </section>
  )
}
