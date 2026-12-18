/**
 * The debugger window: held messages in arrival order on the left, the
 * selected message on the right with its text editor and the Send and
 * Interrupt actions. While the window is closed, a launcher button reopens it.
 */

import { useCallback, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconCloseOutlineRegular, IconDownloadOutlineRegular, IconRefreshOutlineRegular, IconStopFillRegular,
  IconUploadOutlineRegular, Modal, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SubagentDebuggerDecision } from '@deepseek-ai/dsh-subagent-message-debugger/types'
import type { SubagentDebuggerKey } from './locales.ts'
import type { DebuggerEntry, DebuggerEntryStatus, DebuggerState } from './store.ts'
import css from './DebuggerWindow.module.css'

/** Window state and the actions the plugin supplies. */
export interface DebuggerWindowInjected {
  hooks: { debugger: HostObservable<DebuggerState> }
  /**
   * Answer one held message.
   * @param id - entry id.
   * @param decision - send unchanged, send edited text, or interrupt.
   */
  answer: (id: string, decision: SubagentDebuggerDecision) => void
  /**
   * Show or hide the window.
   * @param open - requested visibility.
   */
  setOpen: (open: boolean) => void
  /**
   * Select one entry.
   * @param id - entry id.
   */
  select: (id: string) => void
  /** Drop every answered entry. */
  clearAnswered: () => void
}

/** Props of the `shell.overlay` entry. */
export type DebuggerWindowProps = PropsRuntime<'shell.overlay'> & PropsLocale<'subagentDebugger'> & InjectFace<DebuggerWindowInjected>

type Translate = DebuggerWindowProps['t']

const STATUS_KEY = {
  pending: 'status.pending',
  sent: 'status.sent',
  edited: 'status.edited',
  interrupted: 'status.interrupted',
  cancelled: 'status.cancelled',
} as const satisfies Record<DebuggerEntryStatus, SubagentDebuggerKey>

const STATUS_TONE = {
  pending: 'warning',
  sent: 'success',
  edited: 'info',
  interrupted: 'danger',
  cancelled: 'quiet',
} as const satisfies Record<DebuggerEntryStatus, TagTone>

/**
 * Label one entry's kind and direction.
 * @param entry - held message.
 * @param t - translator.
 * @returns the kind and direction labels.
 */
function badges(entry: DebuggerEntry, t: Translate): { kind: string; direction: string } {
  return {
    kind: t(entry.kind === 'request' ? 'kind.request' : 'kind.response'),
    direction: t(entry.direction === 'main-to-sub' ? 'direction.mainToSub' : 'direction.subToMain'),
  }
}

/**
 * Choose the hint that explains what interrupting one entry does.
 * @param entry - held message.
 * @returns the hint key.
 */
function hintKey(entry: DebuggerEntry): SubagentDebuggerKey {
  if (entry.initial) return 'hint.initial'
  return entry.kind === 'request' ? 'hint.request' : 'hint.response'
}

/**
 * Render the window, or the launcher while it is closed and messages exist.
 * @param props - window state, actions, and locale.
 * @returns the window, the launcher, or null.
 */
export function DebuggerWindow({ useDebugger, answer, setOpen, select, clearAnswered, t }: DebuggerWindowProps): ReactNode {
  const state = useDebugger(value => value)
  const close = useCallback(() => { setOpen(false) }, [setOpen])
  const reopen = useCallback(() => { setOpen(true) }, [setOpen])
  const pending = state.entries.filter(entry => entry.status === 'pending').length
  if (!state.open) {
    if (state.entries.length === 0) return null
    return (
      <button type="button" className={clsx(css.launcher, pending > 0 && css.launcherPending)} onClick={reopen}>
        {pending > 0 ? t('launcher', { count: String(pending) }) : t('launcherIdle')}
      </button>
    )
  }
  const selected = state.entries.find(entry => entry.id === state.selected)
  const placeholder = state.entries.length === 0 ? t('empty') : t('noSelection')
  return (
    <Modal open headless title={t('title')} onClose={close} className={css.window as string} backdropBlur={false}>
      <header className={css.titleBar}>
        <h2 className={css.title}>{t('title')}</h2>
        <button type="button" className={css.close} aria-label={t('close')} onClick={close}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </header>
      <div className={css.body}>
        <ol className={css.list} aria-label={t('title')}>
          {state.entries.map(entry => (
            <EntryRow key={entry.id} entry={entry} selected={entry.id === state.selected} select={select} t={t} />
          ))}
        </ol>
        <section className={css.detail}>
          {selected === undefined
            ? <p className={css.placeholder}>{placeholder}</p>
            : <EntryDetail key={selected.id} entry={selected} answer={answer} t={t} />}
        </section>
      </div>
      <footer className={css.footer}>
        <Button size="sm" disabled={state.entries.length === pending} onClick={clearAnswered}>{t('clearAnswered')}</Button>
        <span className={css.footerStatus}>
          {pending > 0 ? t('footer.pending', { count: String(pending) }) : t('footer.idle')}
        </span>
      </footer>
    </Modal>
  )
}

/**
 * One list row: direction icon, endpoints, kind, and outcome.
 * @param props - entry, selection, selector, and translator.
 * @returns the row.
 */
function EntryRow({ entry, selected, select, t }: {
  entry: DebuggerEntry
  selected: boolean
  select: (id: string) => void
  t: Translate
}): ReactNode {
  const onClick = useCallback(() => { select(entry.id) }, [select, entry.id])
  const { kind, direction } = badges(entry, t)
  const Icon = entry.kind === 'request' ? IconUploadOutlineRegular : IconDownloadOutlineRegular
  return (
    <li>
      <button
        type="button"
        className={clsx(css.row, selected && css.rowSelected, entry.status === 'pending' && css.rowPending)}
        aria-current={selected ? 'true' : undefined}
        onClick={onClick}
      >
        <Icon size={14} className={css.rowIcon} aria-hidden="true" />
        <span className={css.rowRoute}>{t('route', { from: entry.senderName, to: entry.targetName })}</span>
        <span className={css.rowMeta}>
          {direction} · {kind}{entry.initial ? ` · ${t('initial')}` : ''} · {t(STATUS_KEY[entry.status])}
        </span>
      </button>
    </li>
  )
}

/**
 * The selected message: its endpoints, editable text while held, and the actions.
 * @param props - entry, answer action, and translator.
 * @returns the detail pane.
 */
function EntryDetail({ entry, answer, t }: {
  entry: DebuggerEntry
  answer: DebuggerWindowInjected['answer']
  t: Translate
}): ReactNode {
  const [draft, setDraft] = useState(entry.sentText ?? entry.text)
  const held = entry.status === 'pending'
  const edited = draft !== entry.text
  const onChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { setDraft(event.target.value) }, [])
  const reset = useCallback(() => { setDraft(entry.text) }, [entry.text])
  const send = useCallback(() => {
    answer(entry.id, edited ? { action: 'send', text: draft } : { action: 'send' })
  }, [answer, entry.id, edited, draft])
  const interrupt = useCallback(() => { answer(entry.id, { action: 'interrupt' }) }, [answer, entry.id])
  const { kind, direction } = badges(entry, t)
  const hint = t(hintKey(entry))
  return (
    <>
      <div className={css.actionBar}>
        <div className={css.route}>
          <span className={css.routeText}>{t('route', { from: entry.senderName, to: entry.targetName })}</span>
          <span className={css.tags}>
            <Tag tone="neutral">{direction}</Tag>
            <Tag tone="neutral">{kind}</Tag>
            {entry.initial && <Tag tone="info">{t('initial')}</Tag>}
            <Tag tone={STATUS_TONE[entry.status]}>{t(STATUS_KEY[entry.status])}</Tag>
          </span>
        </div>
        {held && (
          <div className={css.actions}>
            <Button variant="primary" onClick={send}>{t('send')}</Button>
            <Button variant="outline" icon={<IconStopFillRegular size={14} />} onClick={interrupt}>{t('interrupt')}</Button>
          </div>
        )}
      </div>
      <div className={css.editorHeader}>
        <span>{t('message')}</span>
        {held && (
          <button type="button" className={css.iconButton} aria-label={t('reset')} title={t('reset')} disabled={!edited} onClick={reset}>
            <IconRefreshOutlineRegular size={14} />
          </button>
        )}
      </div>
      <textarea
        className={css.editor}
        aria-label={t('message')}
        value={draft}
        readOnly={!held}
        spellCheck={false}
        onChange={onChange}
      />
      {entry.attachments > 0 && <p className={css.note}>{t('attachments', { count: String(entry.attachments) })}</p>}
      {held && <p className={css.note}>{hint}</p>}
    </>
  )
}
