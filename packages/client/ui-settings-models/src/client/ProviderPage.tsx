/** One provider's own page: its name with a menu to the others, its actions, and the editor of all its settings. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { KeptEdit } from './kept-edit.ts'
import type { ModelsKey } from './locales.ts'
import { ModelsGuideLink } from './ModelsGuideLink.tsx'
import type { ModelsOperations } from './operations.ts'
import type { StagedEdit } from './ProviderEditor.tsx'
import { providerAuth, providerHost } from './provider-groups.ts'
import { renderProviderEditor, targetOf } from './provider-target.tsx'
import type { EditorTarget } from './provider-target.tsx'
import { providerName, ProviderMark } from './ProviderMark.tsx'
import type { ProviderStatusStore } from './provider-status-store.ts'
import type { SettingsSchemaOperations } from './schema-operations.ts'
import type { SignInStore } from './sign-in-store.ts'
import { ProviderSignIn } from './SignInSection.tsx'
import { PI_AI_ADAPTER_NS } from './store.ts'
import type { ProviderRow } from './store.ts'
import styles from './ModelsSection.module.css'
import css from './ProvidersPanel.module.css'

/** Id of the menu row that opens the add page; route keys start with a letter. */
const ADD_ENTRY = '+add'

/** Props of {@link ProviderPage}. */
export interface ProviderPageProps {
  /** The provider's directory row. */
  row: ProviderRow
  /** Every directory row, for the switch menu. */
  rows: readonly ProviderRow[]
  /** The namespace that holds the provider's profile. */
  namespace: SettingsNamespaceView
  /** Settings schema and immutable path callbacks. */
  schema: SettingsSchemaOperations
  /** The page's Host operations. */
  operations: ModelsOperations
  /** The sign-in controller. */
  signIn: SignInStore
  /** Account and models.dev states. */
  status: ProviderStatusStore
  /** What plugins add for the provider's adapter, between the header and the settings. */
  extension: ReactNode
  /** What plugins add as sections of their own, between the prompt cache and the models. */
  sections: ReactNode
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Disable writes. */
  readOnly: boolean
  /** Whether the rows are the last read's answer. Deleting waits for it: the row names the stored keys that go too. */
  current: boolean
  /** Open another provider's page. */
  onOpen: (provider: string) => void
  /** Open the add page. */
  onAdd: () => void
  /** Ask to delete the provider. */
  onDelete: (target: EditorTarget) => void
  /** Called once per change with whether the page holds a staged change. */
  onDirtyChange: (dirty: boolean) => void
  /** Where the page keeps its staged changes while another panel is shown. */
  kept: KeptEdit<StagedEdit> | undefined
  /** Called after a save. */
  onSaved: (row: ProviderRow) => void
  /** Called when a provider that is not added yet is given up. */
  onDiscarded: () => void
}

/** The page's title, which opens a menu of the configured providers. */
function TitleMenu({ row, rows, t, onOpen, onAdd }: Pick<ProviderPageProps, 'row' | 'rows' | 't' | 'onOpen' | 'onAdd'>): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const items = useMemo((): MenuEntry[] => rows
    .filter(candidate => candidate.configured && candidate.entry.provider !== 'deepseek-account')
    .map(candidate => ({
      id: candidate.entry.provider,
      label: providerName(candidate.entry),
      icon: <ProviderMark entry={candidate.entry} size={20} />,
    })), [rows])
  const footer = useMemo((): MenuEntry[] => [{ id: ADD_ENTRY, label: t('providerAddTitle'), icon: <IconPlusOutlineRegular size={14} /> }], [t])
  const select = useCallback((id: string): void => {
    setOpen(false)
    if (id === ADD_ENTRY) onAdd()
    else if (id !== row.entry.provider) onOpen(id)
  }, [onAdd, onOpen, row.entry.provider])
  return (
    <Menu
      open={open}
      onClose={close}
      items={items}
      footer={footer}
      selectedId={row.entry.provider}
      onSelect={select}
      anchor={(
        <button
          type="button"
          className={css.titleButton}
          aria-haspopup="menu"
          aria-expanded={open}
          title={t('providerSwitch')}
          onClick={() => { setOpen(!open) }}
        >
          <span className={css.titleText}>{providerName(row.entry)}</span>
          <IconChevronDownOutlineRegular size={16} />
        </button>
      )}
    />
  )
}

/** The page's further actions. */
function ActionsMenu({ row, t, readOnly, current, onDelete }: Pick<ProviderPageProps, 'row' | 't' | 'readOnly' | 'current' | 'onDelete'>): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(shown => !shown) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    if (id === 'delete') onDelete({ ...targetOf(row), displayName: providerName(row.entry) })
    else window.open(t('modelsGuideUrl'), '_blank', 'noopener,noreferrer')
  }, [onDelete, row, t])
  const items: MenuEntry[] = [
    { id: 'guide', label: t('modelsGuide') },
    ...row.removable
      ? [{ type: 'separator' as const, id: 'danger' }, { id: 'delete', label: t('providerDelete'), danger: true, disabled: readOnly || !current }]
      : [],
  ]
  return (
    <Menu
      open={open}
      align="end"
      onClose={close}
      items={items}
      onSelect={select}
      anchor={(
        <Button
          size="sm"
          aria-label={t('providerActions')}
          title={t('providerActions')}
          aria-haspopup="menu"
          aria-expanded={open}
          icon={<IconEllipsisOutlineRegular size={16} />}
          onClick={toggle}
        />
      )}
    />
  )
}

/**
 * Render one provider's page.
 * @param props - the provider's row and settings, and the navigation callbacks.
 * @returns the page below its crumb.
 */
export function ProviderPage(props: ProviderPageProps): ReactNode {
  const { row, namespace, schema, operations, signIn, status, t, readOnly, onDirtyChange, onSaved, onDiscarded } = props
  const { entry } = row
  const host = providerHost(row, namespace, schema)
  const signsIn = row.adapterNs === PI_AI_ADAPTER_NS
  // The key field takes the keyboard where a key is the missing step.
  const [needsKey] = useState(() => !row.configured || providerAuth(row).kind === 'missing')
  return (
    <>
      <header className={css.head}>
        <ProviderMark entry={entry} size={40} />
        <div className={css.headText}>
          <h1 className={css.title}><TitleMenu {...props} /></h1>
          <p className={css.meta}>
            {host === undefined ? null : <span>{host}</span>}
            <span>{entry.provider}</span>
          </p>
        </div>
        <ActionsMenu {...props} />
      </header>
      {entry.error === undefined
        ? null
        : (
          <div className={styles['failure']}>
            <p role="alert" className={styles['error']}>{entry.error}</p>
            <ModelsGuideLink t={t} />
          </div>
        )}
      {props.extension}
      {renderProviderEditor({
        target: targetOf(row),
        row,
        namespace,
        schema,
        operations,
        t,
        readOnly,
        autoFocusCredential: needsKey,
        sections: props.sections,
        runtime: {
          status,
          signIn: signsIn ? signIn : undefined,
          credentials: row.accountCredentials ?? {},
          syncedModels: entry.syncedModels ?? [],
        },
        ...!signsIn
          ? {}
          : { signIn: <ProviderSignIn controller={signIn} flowKey={`${PI_AI_ADAPTER_NS}/${entry.provider}`} t={t} /> },
        onDirtyChange,
        ...props.kept === undefined ? {} : { kept: props.kept },
        onClose: (changed) => {
          if (changed) onSaved(row)
          else onDiscarded()
        },
      })}
    </>
  )
}
