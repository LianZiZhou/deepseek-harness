/** The dialog of one listed Skill: where it comes from, how often it was called, what its files hold, and its text. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { CapabilityItemView, SkillDetailValue, SkillFinding } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, DetailDocument, detailDocumentState, fileSizeText, Modal, Switch, useDetailDocumentLabels, type DetailDocumentRead,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LibraryIcon, UsageBars, type LibraryTranslate } from './LibraryControls.tsx'
import type { LibraryDetailProps } from './LibraryDetail.tsx'
import { lockReason, type RowContext } from './LibraryRows.tsx'
import { hasWarning } from './library-install.ts'
import { callsOf, itemKey, itemOrigin, itemSwitch, shipped, sourceAvatar, sourcePage } from './library-model.ts'
import css from './LibraryDialog.module.css'

/** Files a dialog lists before it folds the rest into a count. */
const FILES_SHOWN = 12

type SkillRead =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly value: SkillDetailValue }
  | { readonly status: 'error'; readonly message: string }

/**
 * Show one Skill, reading its text and files when the dialog opens.
 * @param props - the Skill, the list's row context, the read, and the close and removal actions.
 * @returns the dialog.
 */
export function SkillDialog({ item, context, readSkill, onClose, onRemove }: {
  readonly item: CapabilityItemView
  readonly context: RowContext
  readonly readSkill: LibraryDetailProps['readSkill']
  readonly onClose: () => void
  readonly onRemove: (name: string) => void
}): ReactNode {
  const { t, scope, usage, window, library, onSwitch, onAction } = context
  const { name } = item
  const [read, setRead] = useState<SkillRead>({ status: 'loading' })
  const load = useCallback(async (current: () => boolean): Promise<void> => {
    const answer = await readSkill(name)
    if (current()) setRead(answer.ok ? { status: 'ready', value: answer.value } : { status: 'error', message: answer.error.message })
  }, [readSkill, name])
  useEffect(() => {
    let open = true
    void load(() => open)
    return () => { open = false }
  }, [load])
  const retry = useCallback((): void => {
    setRead({ status: 'loading' })
    void load(() => true)
  }, [load])
  const change = useCallback((enabled: boolean): void => { onSwitch([item], enabled) }, [onSwitch, item])
  const remove = useCallback((): void => { onRemove(name) }, [onRemove, name])
  const update = useCallback((): void => { onAction(item, 'update') }, [onAction, item])
  const labels = useDetailDocumentLabels({
    title: t('skill.text'), loading: t('loading'), retry: t('retry'), copy: t('code.copy'), copied: t('code.copied'),
    codeBlock: t('code.block'), wrap: t('code.wrap'), unwrap: t('code.unwrap'), footnotes: t('code.footnotes'),
  })
  const document: DetailDocumentRead = read.status === 'ready'
    ? { status: 'ready', markdown: read.value.body.trim() === '' ? undefined : read.value.body } : read
  const state = itemSwitch(item, scope)
  const calls = callsOf(usage, itemKey(item), window)
  const available = library.updates[name]?.state === 'update-available'
  return (
    <Modal open title={name} closeLabel={t('mcp.close')} onClose={onClose} className={css.wide as string} contentClassName={css.scroll as string}
      footer={(
        <>
          {item.removable ? <Button variant="outline" className={css.danger} onClick={remove}>{t('bulk.remove')}</Button> : null}
          <span className={css.spring} />
          {available ? <Button variant="outline" disabled={library.busy} onClick={update}>{t('update.apply')}</Button> : null}
          <span className={css.switchField}>
            {t(state.on ? 'status.on' : 'status.off')}
            <Switch checked={state.on} disabled={state.locked !== undefined} label={t('switch', { name })} onChange={change}
              title={lockReason(state, context)} />
          </span>
        </>
      )}
    >
      <div className={css.body} data-library-skill={name}>
        {item.description === undefined || item.description === '' ? null : <p className={css.lead}>{item.description}</p>}
        <SourceLine item={item} remoteIcons={library.remoteIcons} t={t} />
        <div className={css.usage}>
          <span className={css.figure}>{t('calls', { count: String(calls) })}</span>
          <span className={css.muted}>{t(`window.${window}Hint`)}</span>
          <UsageBars large usage={usage.get(itemKey(item))} window={window} label={t(`calls.${window}`, { count: String(calls) })} />
        </div>
        {read.status === 'ready' ? <Findings findings={read.value.findings} t={t} /> : null}
        <DetailDocument state={detailDocumentState(document)} labels={labels} onRetry={retry} />
        {read.status === 'ready' ? <Files detail={read.value} t={t} /> : null}
      </div>
    </Modal>
  )
}

function SourceLine({ item, remoteIcons, t }: {
  readonly item: CapabilityItemView
  readonly remoteIcons: boolean
  readonly t: LibraryTranslate
}): ReactNode {
  const own = !shipped(item)
  const { label } = itemOrigin(item, { unknown: t('source.unknown'), bundled: t('source.bundled') })
  const page = own ? sourcePage(item.source) : undefined
  const installed = item.skill?.installedAt
  return (
    <div className={css.source}>
      <LibraryIcon src={item.icon ?? (remoteIcons && own ? sourceAvatar(item.source) : undefined)} source={own ? item.source.kind : 'bundled'} size={32} />
      <div className={css.sourceText}>
        <span className={css.sourceName}>
          {page === undefined ? label : <a className={css.link} href={page} target="_blank" rel="noreferrer noopener">{label}</a>}
          {installed === undefined ? null : <span className={css.muted}>{t('skill.installed', { date: new Date(installed).toLocaleDateString() })}</span>}
        </span>
        {item.skill?.directory === undefined ? null : <code className={css.path}>{item.skill.directory}</code>}
        {(item.skill?.conflicts ?? []).map(path => <code key={path} className={css.conflict}>{t('status.conflict')}: {path}</code>)}
      </div>
    </div>
  )
}

/**
 * What a check found in a Skill's files, warnings first; ordinary network and key use stays folded.
 * @param props - the findings and the translator.
 * @returns the list, or null without findings.
 */
export function Findings({ findings, t }: { readonly findings: readonly SkillFinding[]; readonly t: LibraryTranslate }): ReactNode {
  if (findings.length === 0) return null
  const warnings = findings.filter(finding => finding.level === 'warning')
  const notes = findings.filter(finding => finding.level === 'note')
  return (
    <div className={css.findings} data-warning={hasWarning(findings) || undefined}>
      {warnings.length === 0 ? null : <FindingList findings={warnings} t={t} />}
      {notes.length === 0 ? null : (
        <details>
          <summary className={css.summary}>{t('finding.notes', { count: String(notes.length) })}</summary>
          <FindingList findings={notes} t={t} />
        </details>
      )}
    </div>
  )
}

function FindingList({ findings, t }: { readonly findings: readonly SkillFinding[]; readonly t: LibraryTranslate }): ReactNode {
  return (
    <ul className={css.findingList}>
      {findings.map((finding, at) => (
        <li key={at}>
          <span className={css.findingKind}>{t(`finding.${finding.kind}`)}</span>
          <span className={css.muted}>{finding.line === undefined ? finding.file : `${finding.file}:${String(finding.line)}`}</span>
          {finding.text === '' ? null : <code className={css.findingText}>{finding.text}</code>}
        </li>
      ))}
    </ul>
  )
}

function Files({ detail, t }: { readonly detail: SkillDetailValue; readonly t: LibraryTranslate }): ReactNode {
  if (detail.partial === true) return <p className={css.muted}>{t('skill.partial')}</p>
  if (detail.files.length <= 1) return null
  return (
    <details>
      <summary className={css.summary}>{t('skill.files', { count: String(detail.files.length) })}</summary>
      <ul className={css.files}>
        {detail.files.slice(0, FILES_SHOWN).map(file => (
          <li key={file.path}><code>{file.path}</code><span className={css.muted}>{fileSizeText(file.size)}</span></li>
        ))}
        {detail.files.length > FILES_SHOWN ? <li className={css.muted}>{t('skill.moreFiles', { count: String(detail.files.length - FILES_SHOWN) })}</li> : null}
      </ul>
    </details>
  )
}
