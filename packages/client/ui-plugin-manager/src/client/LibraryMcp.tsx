/**
 * MCP parts of the library page: the dialog that adds or edits a configured MCP server, the removal confirmation, and
 * the trust section of the selected project's `.dsh/mcp.json` servers.
 */
import { useCallback, useId, useState, type ReactNode } from 'react'
import type {
  ConfiguredMcpServerView, ProjectMcpListValue, ProjectMcpServerDefinition, ProjectMcpServerView,
} from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Modal, RiskConfirmation, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { validateDraft, type ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { McpServerFields } from './McpServerFields.tsx'
import { ConnectionTag } from './LibraryStatus.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import css from './LibraryDetail.module.css'
import pageCss from './PluginManagerPage.module.css'

type Translate = LibraryDetailProps['t']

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
 * Confirm the removal of one configured MCP server.
 * @param props - the server name, the translator, and the callbacks.
 * @returns the confirmation dialog.
 */
export function RemoveServerDialog({ name, t, onConfirm, onClose }: {
  readonly name: string
  readonly t: Translate
  readonly onConfirm: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <Modal open title={t('mcp.removeTitle', { name })} closeLabel={t('mcp.close')} tone="warning" onClose={onClose}
      description={t('mcp.removeBody')}
      footer={(
        <>
          <Button variant="outline" onClick={onClose}>{t('mcp.cancel')}</Button>
          <Button variant="primary" className={pageCss.dangerButton} onClick={onConfirm}>{t('mcp.remove')}</Button>
        </>
      )}
    />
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
  readonly onTrust: (server: ProjectMcpServerView) => void
  readonly onRevoke: (server: ProjectMcpServerView) => void
  readonly onImport: () => void
}): ReactNode {
  const [reviewing, setReviewing] = useState<ProjectMcpServerView | undefined>(undefined)
  const closeReview = useCallback((): void => { setReviewing(undefined) }, [])
  const confirmTrust = useCallback((): void => {
    if (reviewing !== undefined) onTrust(reviewing)
    setReviewing(undefined)
  }, [onTrust, reviewing])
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
              <ProjectServerRow key={server.name} server={server} busy={busy} t={t} onRevoke={onRevoke} onReview={setReviewing} />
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
