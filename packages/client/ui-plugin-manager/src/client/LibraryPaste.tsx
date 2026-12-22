/** The dialog that adds MCP servers from pasted configuration, such as the JSON a README shows. */
import { useCallback, useEffect, useId, useState, type ChangeEvent, type ReactNode } from 'react'
import type { McpConfigServer } from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Modal, RiskConfirmation, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ServerDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { LibraryIcon, type LibraryTranslate } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import listCss from './LibraryList.module.css'
import css from './LibraryDialog.module.css'

/** How long typing rests before the text is read, in milliseconds. */
const READ_DELAY_MS = 250

type PasteProps = Pick<LibraryDetailProps, 'readServerConfig' | 'importServers' | 'useLibrary' | 't'> & {
  readonly initial: string
  readonly onFill: (draft: ServerDraft) => void
  readonly onClose: () => void
}

/**
 * Read servers from a text while it changes, and add them: one through the filled-in server form, or all that need
 * no further value at once.
 * @param props - the page props, the text to start with, the action that opens the server form, and the close action.
 * @returns the dialog.
 */
export function PasteDialog({ initial, readServerConfig, importServers, useLibrary, onFill, onClose, t }: PasteProps): ReactNode {
  const id = useId()
  const busy = useLibrary(state => state.busy)
  const revision = useLibrary(state => state.configured?.available === true ? state.configured.revision : undefined)
  const [text, setText] = useState(initial)
  const [servers, setServers] = useState<readonly McpConfigServer[]>()
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  // A saved server changes the revision, and the text is read again to mark it as added.
  useEffect(() => {
    let current = true
    const timer = text.trim() === '' ? undefined : setTimeout(() => {
      void readServerConfig(text).then((answer) => { if (current) setServers(answer.ok ? answer.value.servers : []) })
    }, READ_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [text, revision, readServerConfig])
  const change = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    setText(event.target.value)
    if (event.target.value.trim() === '') setServers(undefined)
  }, [])
  const ready = servers?.filter(server => server.unsupported !== true && server.existing === undefined && server.needs.length === 0) ?? []
  const commands = ready.filter(server => server.transport === 'stdio').map(server => server.endpoint)
  const add = useCallback(async (): Promise<void> => {
    setConfirming(false)
    if (await importServers(text, ready.map(server => server.name))) onClose()
  }, [importServers, onClose, ready, text])
  const submit = useCallback((): void => {
    if (commands.length === 0) {
      void add()
      return
    }
    setAcknowledged(false)
    setConfirming(true)
  }, [add, commands.length])
  const cancel = useCallback((): void => { setConfirming(false) }, [])
  const confirm = useCallback((): void => { void add() }, [add])
  return (
    <>
      <Modal open title={t('paste.title')} closeLabel={t('mcp.close')} onClose={onClose} className={css.wide as string} contentClassName={css.scroll as string}
        footer={ready.length < 2 ? undefined : (
          <Button variant="primary" disabled={busy} onClick={submit}>{t('agents.addAll', { count: String(ready.length) })}</Button>
        )}
      >
        <div className={css.body} data-library-paste="">
          <textarea id={id} className={`${css.textarea ?? ''} ${css.code ?? ''}`} rows={8} value={text} spellCheck={false} aria-label={t('paste.title')}
            placeholder={t('paste.placeholder')} data-modal-autofocus="" onChange={change} />
          {servers === undefined ? null : servers.length === 0 ? <p className={css.muted} role="status">{t('paste.none')}</p> : (
            <ul className={css.picks}>
              {servers.map(server => <PastedServer key={server.name} server={server} busy={busy} onFill={onFill} t={t} />)}
            </ul>
          )}
        </div>
      </Modal>
      <RiskConfirmation open={confirming} title={t('stdio.title')} description={t('stdio.body', { command: commands.join('; ') })}
        acknowledgeLabel={t('stdio.acknowledge')} cancelLabel={t('mcp.cancel')} closeLabel={t('mcp.close')} confirmLabel={t('stdio.confirm')}
        acknowledged={acknowledged} onAcknowledgedChange={setAcknowledged} onCancel={cancel} onConfirm={confirm} />
    </>
  )
}

function PastedServer({ server, busy, onFill, t }: {
  readonly server: McpConfigServer
  readonly busy: boolean
  readonly onFill: (draft: ServerDraft) => void
  readonly t: LibraryTranslate
}): ReactNode {
  const { existing, needs } = server
  const fill = useCallback((): void => { onFill(server.draft) }, [onFill, server.draft])
  return (
    <li className={css.trashRow} data-pasted-server={server.name}>
      <LibraryIcon src={undefined} source={server.transport === 'stdio' ? 'command' : 'url'} size={32} />
      <span className={css.pasted}>
        <span className={listCss.name}>{server.name}</span>
        <span className={listCss.endpoint}>{server.endpoint}</span>
        {needs.length === 0 ? null : <span className={css.muted}>{t('paste.needs', { names: needs.join(', ') })}</span>}
      </span>
      {server.unsupported === true ? <Tag tone="warning">{t('agents.unsupported')}</Tag>
        : existing?.same === true ? <Tag tone="quiet">{t('agents.present', { name: existing.name })}</Tag>
          : <Button variant="outline" size="sm" disabled={busy} onClick={fill}>{t('discover.addMore')}</Button>}
    </li>
  )
}
