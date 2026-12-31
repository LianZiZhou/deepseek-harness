/**
 * One kind's page of the Library: its listed items, what other agents on this computer hold, and the public catalog,
 * with the installation sheet and the outcome of the latest operation.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CapabilityKind } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, IconChevronDownOutlineRegular, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconEditOutlineRegular, IconPlusOutlineRegular,
  IconSearchOutlineRegular, IconUsersOutlineRegular, isBehindModal, Menu, SegmentedTabs, Toast,
  useMenuState, type MenuEntry, type SegmentedTab,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { emptyDraft, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { AgentsPart } from './LibraryAgents.tsx'
import type { LibraryTranslate } from './LibraryControls.tsx'
import { DiscoverPart } from './LibraryDiscover.tsx'
import { InstallSheet, NewSkillDialog } from './LibraryInstall.tsx'
import { PasteDialog } from './LibraryPaste.tsx'
import { LibraryList } from './LibraryList.tsx'
import { ServerDialog, SignInDialog, type ServerDialogState } from './LibraryMcp.tsx'
import type { CatalogState } from './library-catalog.ts'
import { installable } from './library-install.ts'
import { looksLikeServerConfig } from './library-mcp-config.ts'
import type { LibraryKindFace } from './library-pages.ts'
import type { LibraryNotice, LibraryPart } from './library-store.ts'
import css from './LibraryDetail.module.css'

/** Page props: the kind the page shows, the library dictionary, and the face of one kind's page. */
export type LibraryDetailProps = PropsLocale<'capabilityLibrary'>
  & InjectFace<LibraryKindFace>
  & { readonly kind: CapabilityKind }

/** How long a notice with an undo stays, in milliseconds. */
const UNDO_HOLD_MS = 6000

/**
 * Render one kind's page, reading the listing on first display.
 * @param props - the kind, the dictionary, and the face.
 * @returns the page; another kind or project starts with fresh dialogs and filters.
 */
export function LibraryDetail(props: LibraryDetailProps): ReactNode {
  const { ensure } = props
  const workspaceId = props.usePreferences(state => state.workspaceId)
  useEffect(() => { ensure() }, [ensure])
  return <KindPage key={`${props.kind}:${workspaceId ?? ''}`} {...props} />
}

function KindPage(props: LibraryDetailProps): ReactNode {
  const { kind, t, setPart, openInstall, saveServer, readServerConfig, startSignIn, readAgents } = props
  const library = props.useLibrary(state => state)
  const part = props.useSelection(state => state.part[kind])
  const [creating, setCreating] = useState(false)
  const [serverDialog, setServerDialog] = useState<ServerDialogState>()
  const [pasting, setPasting] = useState<string>()
  const page = useRef<HTMLElement>(null)
  const id = useId()
  const waiting = props.useCatalog(state => waitingCount(state, kind))
  const listed = library.status === 'ready'
  useEffect(() => { if (listed) readAgents(kind) }, [listed, readAgents, kind])
  const configured = library.configured?.available === true ? library.configured : undefined
  const count = library.items.filter(item => item.kind === kind).length
  const names = useMemo(() => library.items.filter(item => item.kind === 'mcp' && item.present).map(item => item.name), [library.items])
  const open = useCallback((next: LibraryPart): void => { setPart(kind, next) }, [setPart, kind])
  const add = useCallback((choice: string): void => {
    if (choice === 'install') openInstall()
    else if (choice === 'create') setCreating(true)
    else if (choice === 'server') setServerDialog({ mode: 'add', initial: emptyDraft() })
    else if (choice === 'paste') setPasting('')
    else open(choice === 'agents' ? 'agents' : 'discover')
  }, [open, openInstall])
  const closeCreate = useCallback((): void => { setCreating(false) }, [])
  const closeServer = useCallback((): void => { setServerDialog(undefined) }, [])
  const closePaste = useCallback((): void => { setPasting(undefined) }, [])
  const fillServer = useCallback((draft: ServerDraft): void => { setServerDialog({ mode: 'add', initial: draft }) }, [])
  const paste = useCallback(async (text: string): Promise<void> => {
    const answer = await readServerConfig(text)
    const servers = answer.ok ? answer.value.servers : []
    const [server] = servers.filter(entry => entry.unsupported !== true && entry.existing?.same !== true)
    // One new server goes straight to its filled-in form.
    if (servers.length === 1 && server !== undefined) fillServer(server.draft)
    else setPasting(text)
  }, [readServerConfig, fillServer])
  const pasteServers = useCallback((text: string): void => { void paste(text) }, [paste])
  usePastedServers({ page, active: kind === 'mcp' && configured !== undefined, onPaste: pasteServers })
  const tabs: readonly [SegmentedTab<LibraryPart>, ...SegmentedTab<LibraryPart>[]] = [
    { value: 'library', label: t('part.library'), id: `${id}-library`, panelId: `${id}-panel` },
    { value: 'agents', label: <>{t('part.agents')}{waiting === 0 ? null : <span className={css.count}>{waiting}</span>}</>, id: `${id}-agents`, panelId: `${id}-panel` },
    { value: 'discover', label: t('part.discover'), id: `${id}-discover`, panelId: `${id}-panel` },
  ]
  return (
    <section ref={page} className={css.page} data-capability-library={kind} aria-busy={library.busy || undefined}>
      <header className={css.head}>
        <h2 className={css.title}>
          {t(kind === 'skill' ? 'entry.skill' : 'entry.mcp')}
          {library.status === 'ready' ? <span className={css.count}>{count}</span> : null}
        </h2>
        <SegmentedTabs items={tabs} value={part} onChange={open} label={t('part.label')} size="sm" className={css.parts} />
        <AddMenu kind={kind} editable={configured !== undefined} onSelect={add} t={t} />
      </header>
      {library.failure === null ? null : (
        <p className={css.notice} role="alert" data-library-failure>
          {t('operationFailed', { reason: library.failure })}
          <Button variant="ghost" size="sm" onClick={props.dismissFailure}>{t('dismiss')}</Button>
        </p>
      )}
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${part}`} className={css.panel}>
        {part === 'library' ? <LibraryList {...props} onEditServer={setServerDialog} /> : null}
        {part === 'agents' ? <AgentsPart {...props} /> : null}
        {part === 'discover' ? <DiscoverPart {...props} /> : null}
      </div>
      {kind === 'skill' ? <InstallSheet {...props} /> : null}
      {creating ? <NewSkillDialog {...props} onClose={closeCreate} /> : null}
      {pasting === undefined ? null : <PasteDialog {...props} initial={pasting} onFill={fillServer} onClose={closePaste} />}
      {serverDialog === undefined ? null : (
        <ServerDialog state={serverDialog} busy={library.busy} t={t} onSave={saveServer} onClose={closeServer}
          taken={names.filter(name => serverDialog.mode === 'add' || name !== serverDialog.initial.name)} />
      )}
      {library.signIn === null ? null : <SignInDialog signIn={library.signIn} t={t} onRetry={startSignIn} onClose={props.closeSignIn} />}
      {library.notice === null ? null
        : <NoticeToast key={library.notice.id} notice={library.notice} t={t} onUndo={props.undo} onDone={props.dismissNotice} />}
    </section>
  )
}

/** How many Skills or MCP servers of other agents the library could still copy. */
function waitingCount({ agentSkills, agentServers }: CatalogState, kind: CapabilityKind): number {
  if (kind === 'skill') {
    return agentSkills.status === 'ready' ? agentSkills.value.skills.filter(skill => installable(skill) && skill.existing === undefined).length : 0
  }
  return agentServers.status === 'ready'
    ? agentServers.value.servers.filter(server => server.unsupported !== true && server.existing === undefined).length : 0
}

/** Open the paste dialog for server configuration that is pasted on the page, outside dialogs and other fields' text. */
function usePastedServers({ page, active, onPaste }: {
  readonly page: { readonly current: HTMLElement | null }
  readonly active: boolean
  readonly onPaste: (text: string) => void
}): void {
  useEffect(() => {
    if (!active) return
    const listen = (event: ClipboardEvent): void => {
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (event.defaultPrevented || isBehindModal(page.current) || !looksLikeServerConfig(text)) return
      event.preventDefault()
      onPaste(text)
    }
    document.addEventListener('paste', listen)
    return () => { document.removeEventListener('paste', listen) }
  }, [page, active, onPaste])
}

/** The page's one primary action: everything that adds an item. */
function AddMenu({ kind, editable, onSelect, t }: {
  readonly kind: CapabilityKind
  readonly editable: boolean
  readonly onSelect: (id: string) => void
  readonly t: LibraryTranslate
}): ReactNode {
  const menu = useMenuState(onSelect)
  const items: MenuEntry[] = [
    ...kind === 'skill' ? [
      { id: 'install', label: t('add.install'), icon: <IconDownloadOutlineRegular size={16} /> },
      { id: 'create', label: t('add.create'), icon: <IconEditOutlineRegular size={16} /> },
    ] : [
      { id: 'paste', label: t('add.paste'), icon: <IconCopyOutlineRegular size={16} />, disabled: !editable },
      { id: 'server', label: t('add.server'), icon: <IconEditOutlineRegular size={16} />, disabled: !editable },
    ],
    { type: 'separator', id: 'more' },
    { id: 'discover', label: t('add.discover'), icon: <IconSearchOutlineRegular size={16} /> },
    { id: 'agents', label: t('add.agents'), icon: <IconUsersOutlineRegular size={16} /> },
  ]
  const anchor = (
    <Button variant="primary" className={css.add} aria-haspopup="menu" aria-expanded={menu.open} icon={<IconPlusOutlineRegular size={14} />}
      onClick={menu.toggle}>
      {t('add.label')}
      <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
    </Button>
  )
  return <Menu open={menu.open} anchor={anchor} items={items} onSelect={menu.select} onClose={menu.close} portal autoFocus align="end" />
}

const NOTICE_LABELS = {
  'on': ['notice.on', 'notice.onMany'],
  'off': ['notice.off', 'notice.offMany'],
  'inherited': ['notice.inherited', 'notice.inheritedMany'],
  'cleared': ['notice.cleared', 'notice.clearedMany'],
  'removed': ['notice.removed', 'notice.removedMany'],
  'restored': ['notice.restored', 'notice.restoredMany'],
  'updated': ['notice.updated', 'notice.updatedMany'],
  'installed': ['notice.installed', 'notice.installedMany'],
  'created': ['notice.created', 'notice.created'],
  'server-added': ['notice.serverAdded', 'notice.serverAdded'],
  'servers-removed': ['notice.removed', 'notice.serversRemoved'],
  'imported': ['notice.serverAdded', 'notice.imported'],
  'copied': ['notice.copied', 'notice.copiedMany'],
  'up-to-date': ['notice.upToDate', 'notice.upToDate'],
  'updates-found': ['notice.updateFound', 'notice.updatesFound'],
} as const

/** What the latest operation did, with its reversal while there is one. */
function NoticeToast({ notice, t, onUndo, onDone }: {
  readonly notice: LibraryNotice
  readonly t: LibraryTranslate
  readonly onUndo: () => void
  readonly onDone: () => void
}): ReactNode {
  const [one, many] = NOTICE_LABELS[notice.kind]
  const text = notice.name === undefined ? t(many, { count: String(notice.count) }) : t(one, { name: notice.name })
  return (
    <Toast text={text} tone="success" onDone={onDone}
      {...notice.undoable ? { holdMs: UNDO_HOLD_MS, actions: [{ label: t('undo'), prefix: ' ', onClick: onUndo }] } : {}} />
  )
}
