/**
 * MCP parts of the library page: the dialog that adds or edits a configured MCP server, the removal confirmation, the
 * browser sign-in, and the trust section of the selected project's `.dsh/mcp.json` servers.
 */
import { useCallback, useId, useState, type ReactNode } from 'react'
import type {
  ConfiguredMcpServerView, ProjectMcpListValue, ProjectMcpServerDefinition, ProjectMcpServerView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { Button, IconRightUpOutlineRegular, Modal, RiskConfirmation, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { validateDraft, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { McpServerFields } from './McpServerFields.tsx'
import { ConnectionTag } from './LibraryStatus.tsx'
import type { LibraryTranslate as Translate } from './LibraryControls.tsx'
import type { LibraryFace, ServerSignIn } from './library-store.ts'
import css from './LibraryDetail.module.css'
import dialogCss from './LibraryDialog.module.css'
import pageCss from './PluginManagerPage.module.css'

/** The server dialog's subject: a new server, or the configured server it edits. */
export interface ServerDialogState {
  readonly mode: 'add' | 'edit'
  readonly initial: ServerDraft
  readonly server?: ConfiguredMcpServerView
}

/**
 * Add or edit one configured MCP server. Problems show after the first save attempt; saving a local command asks for
 * the risk confirmation first, since the manager starts it at once unless an edited server is switched off.
 * @param props - the subject, the other servers' names, whether a write runs, the translator, and the callbacks.
 * @returns the dialog and its confirmation.
 */
export function ServerDialog({ state, taken, busy, t, onSave, onClose }: {
  readonly state: ServerDialogState
  readonly taken: readonly string[]
  readonly busy: boolean
  readonly t: Translate
  readonly onSave: (draft: ServerDraft, mode: 'add' | 'edit') => Promise<boolean>
  readonly onClose: () => void
}): ReactNode {
  const idPrefix = useId()
  const [draft, setDraft] = useState(state.initial)
  const [submitted, setSubmitted] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const problems = validateDraft(draft, taken, state.server?.entry)
  const save = useCallback(async (): Promise<void> => {
    if (await onSave(draft, state.mode)) onClose()
  }, [draft, onClose, onSave, state.mode])
  const submit = useCallback((): void => {
    setSubmitted(true)
    if (problems.length > 0) return
    if (draft.transport === 'stdio' && state.server?.enabled !== false) {
      setAcknowledged(false)
      setConfirming(true)
      return
    }
    void save()
  }, [draft.transport, problems.length, save, state.server?.enabled])
  const cancelConfirm = useCallback((): void => { setConfirming(false) }, [])
  const confirmSave = useCallback((): void => {
    setConfirming(false)
    void save()
  }, [save])
  return (
    <>
      <Modal
        open
        title={state.mode === 'add' ? t('mcp.addTitle') : t('mcp.editTitle', { name: state.initial.name })}
        closeLabel={t('mcp.close')}
        className={dialogCss.form as string}
        contentClassName={dialogCss.scroll as string}
        onClose={onClose}
        footer={(
          <>
            <Button variant="outline" onClick={onClose}>{t('mcp.cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={submit}>{t('mcp.save')}</Button>
          </>
        )}
      >
        <div data-library-server-form={state.mode}>
          <McpServerFields draft={draft} onChange={setDraft} nameLocked={state.mode === 'edit'} idPrefix={idPrefix}
            problems={submitted ? problems : []} t={t} />
        </div>
      </Modal>
      <RiskConfirmation open={confirming} title={t('stdio.title')} description={t('stdio.body', { command: draft.command.trim() })}
        acknowledgeLabel={t('stdio.acknowledge')} cancelLabel={t('mcp.cancel')} closeLabel={t('mcp.close')} confirmLabel={t('stdio.confirm')}
        acknowledged={acknowledged} onAcknowledgedChange={setAcknowledged} onCancel={cancelConfirm} onConfirm={confirmSave} />
    </>
  )
}

/**
 * Confirm the removal of configured MCP servers.
 * @param props - the server names, the translator, and the callbacks.
 * @returns the confirmation dialog.
 */
export function RemoveServersDialog({ names, t, onConfirm, onClose }: {
  readonly names: readonly string[]
  readonly t: Translate
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  const [name] = names
  return (
    <Modal open closeLabel={t('mcp.close')} tone="warning" onClose={onClose} description={t('mcp.removeBody')}
      title={names.length === 1 && name !== undefined ? t('mcp.removeTitle', { name }) : t('mcp.removeMany', { count: String(names.length) })}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('mcp.cancel')}</Button>
          <Button variant="primary" className={pageCss.dangerButton} onClick={onConfirm}>{t('mcp.remove')}</Button>
        </>
      )}
    >
      {names.length === 1 ? undefined : <ul className={dialogCss.names}>{names.map(entry => <li key={entry}>{entry}</li>)}</ul>}
    </Modal>
  )
}

/**
 * Help the user sign in to an MCP server: the page opens from a link once the server names it, and the dialog closes
 * when the server connects.
 * @param props - the sign-in, the translator, and the callbacks.
 * @returns the dialog.
 */
export function SignInDialog({ signIn, t, onRetry, onClose }: {
  readonly signIn: ServerSignIn
  readonly t: Translate
  readonly onRetry: LibraryFace['startSignIn']
  readonly onClose: () => void
}): ReactNode {
  const { name, url, failure } = signIn
  const retry = useCallback((): void => { onRetry(name) }, [onRetry, name])
  // The address comes from the server, so only a web page becomes a link.
  const page = url !== undefined && /^https?:\/\//i.test(url) ? url : undefined
  const refused = failure ?? (url !== undefined && page === undefined ? url : undefined)
  return (
    <Modal open title={t('signIn.title', { name })} closeLabel={t('mcp.close')} onClose={onClose} description={t('signIn.body')}
      footer={refused === undefined ? undefined : <Button variant="outline" onClick={retry}>{t('retry')}</Button>}
    >
      {refused !== undefined ? <p className={dialogCss.alert} role="alert">{refused}</p>
        : page === undefined ? <p className={dialogCss.muted} role="status">{t('signIn.waiting')}</p>
          : (
            <a className={dialogCss.linkButton} href={page} target="_blank" rel="noreferrer noopener">
              {t('signIn.open')}<IconRightUpOutlineRegular size={14} aria-hidden="true" />
            </a>
          )}
    </Modal>
  )
}

/** The command line or endpoint a project server definition runs. */
function definitionText(definition: ProjectMcpServerDefinition): string {
  return definition.transport === 'stdio' ? [definition.command, ...definition.args].join(' ') : definition.url
}

const TRUST_TONES = { trusted: 'success', untrusted: 'warning', changed: 'warning' } as const
const TRUST_LABELS = { trusted: 'project.trusted', untrusted: 'project.untrusted', changed: 'project.changed' } as const

/** One project server with its trust state and its trust or revoke action. */
function ProjectServerRow({ server, busy, t, onRevoke, onReview }: {
  readonly server: ProjectMcpServerView
  readonly busy: boolean
  readonly t: Translate
  readonly onRevoke: (server: ProjectMcpServerView) => void
  readonly onReview: (server: ProjectMcpServerView) => void
}): ReactNode {
  const revoke = useCallback((): void => { onRevoke(server) }, [onRevoke, server])
  const review = useCallback((): void => { onReview(server) }, [onReview, server])
  const definition = definitionText(server.definition)
  return (
    <li className={css.row} data-project-server={server.name} data-trust={server.trust}>
      <div className={css.main}>
        <span className={css.name}>{server.name}</span>
        <code className={css.itemDescription} title={definition}>{definition}</code>
      </div>
      <div className={css.meta}>
        <Tag tone={TRUST_TONES[server.trust]}>{t(TRUST_LABELS[server.trust])}</Tag>
        {server.mounted ? <Tag tone="info">{t('project.running')}</Tag> : null}
        <ConnectionTag state={server.mcpStatus} t={t} />
        {server.conflict === undefined ? null : <Tag tone="warning">{t('project.conflict')}</Tag>}
      </div>
      <div className={css.rowEnd}>
        {server.trust === 'trusted'
          ? <Button variant="outline" size="sm" disabled={busy} onClick={revoke}>{t('project.revoke')}</Button>
          : <Button variant="outline" size="sm" disabled={busy} onClick={review}>{t('project.trust')}</Button>}
      </div>
    </li>
  )
}

/**
 * The selected project's `.dsh/mcp.json` servers with their trust state, trust and revoke actions, and the import of
 * the project's `.mcp.json`. Trusting asks first and names what the server runs.
 * @param props - the project's servers or the read failure, whether a write runs, the translator, and the callbacks.
 * @returns the section.
 */
export function ProjectServers({ project, visible, failure, busy, t, onTrust, onRevoke, onImport }: {
  readonly project: ProjectMcpListValue | undefined
  readonly visible: ReadonlySet<string> | undefined
  readonly failure: string | null
  readonly busy: boolean
  readonly t: Translate
  readonly onTrust: LibraryFace['trustProjectServers']
  readonly onRevoke: LibraryFace['revokeProjectServers']
  readonly onImport: () => void
}): ReactNode {
  const [reviewing, setReviewing] = useState<ProjectMcpServerView | undefined>(undefined)
  const closeReview = useCallback((): void => { setReviewing(undefined) }, [])
  const confirmTrust = useCallback((): void => {
    if (reviewing !== undefined) onTrust([{ name: reviewing.name, hash: reviewing.hash }])
    setReviewing(undefined)
  }, [onTrust, reviewing])
  const revoke = useCallback((server: ProjectMcpServerView): void => { onRevoke([server.name]) }, [onRevoke])
  if (failure !== null) {
    return (
      <section className={css.projectServers} data-library-project-servers="">
        <h4 className={css.projectServersTitle}>{t('project.servers')}</h4>
        <p className={css.notice} role="alert">{t('project.serversFailed', { reason: failure })}</p>
      </section>
    )
  }
  if (project === undefined) return null
  const servers = visible === undefined ? project.servers : project.servers.filter(server => visible.has(server.name))
  return (
    <section className={css.projectServers} data-library-project-servers="">
      <div className={css.projectServersHead}>
        <h4 className={css.projectServersTitle}>{t('project.servers')}</h4>
        {project.importable.length > 0
          ? (
            <Button variant="outline" size="sm" disabled={busy} onClick={onImport}>
              {t('project.import', { count: String(project.importable.length) })}
            </Button>
          )
          : null}
      </div>
      <p className={css.layerHint}>{t('project.serversHint', { path: project.path })}</p>
      {project.importError === undefined
        ? null
        : <p className={css.notice} role="alert">{t('project.importFailed', { reason: project.importError })}</p>}
      {servers.length === 0
        ? <p className={css.empty}>{t(project.servers.length === 0 ? 'project.serversEmpty' : 'filter.empty')}</p>
        : (
          <ul className={css.rows}>
            {servers.map(server => (
              <ProjectServerRow key={server.name} server={server} busy={busy} t={t} onRevoke={revoke} onReview={setReviewing} />
            ))}
          </ul>
        )}
      {reviewing === undefined
        ? null
        : (
          <Modal open title={t('project.trustTitle', { name: reviewing.name })} closeLabel={t('mcp.close')} tone="warning"
            onClose={closeReview} description={t('project.trustBody')}
            footer={(
              <>
                <Button variant="outline" onClick={closeReview}>{t('mcp.cancel')}</Button>
                <Button variant="primary" onClick={confirmTrust}>{t('project.trustConfirm')}</Button>
              </>
            )}
          >
            <pre className={css.definition}>{definitionText(reviewing.definition)}</pre>
          </Modal>
        )}
    </section>
  )
}
