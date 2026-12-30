/**
 * The debugger window, rendered into its own popup window: held messages in
 * arrival order on the left, the selected message on the right with its
 * editor and the Send and Interrupt actions. While no popup is open, a
 * launcher button in the main page opens one: this floating one, or the row
 * of {@link ComposerLauncher} in a started Session.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  Button, IconCheckCircleOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  IconSendOutlineRegular, IconStopFillRegular, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SubagentDebuggerDecision, SubagentDebuggerMessageType } from '@deepseek-ai/dsh-subagent-message-debugger/types'
import { MessageEditor } from './editor.ts'
import { launcherOf } from './launcher.ts'
import type { SubagentDebuggerKey } from './locales.ts'
import type { PopupState } from './popup-controller.ts'
import type { DebuggerEntry, DebuggerEntryStatus, DebuggerState } from './store.ts'
import css from './DebuggerWindow.module.css'

/** Window state and the actions the plugin supplies. */
export interface DebuggerWindowInjected {
  hooks: {
    debugger: HostObservable<DebuggerState>
    debuggerPopup: HostObservable<PopupState>
    /** Whether the composer area of the main Conversation holds the launcher. */
    launcherDocked: HostObservable<boolean>
  }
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
  observed: 'status.observed',
} as const satisfies Record<DebuggerEntryStatus, SubagentDebuggerKey>

const STATUS_TONE = {
  pending: 'warning',
  sent: 'success',
  edited: 'info',
  interrupted: 'danger',
  cancelled: 'quiet',
  observed: 'neutral',
} as const satisfies Record<DebuggerEntryStatus, TagTone>

/** What a held message is, from the receiver's point of view. */
type MessageType = SubagentDebuggerMessageType

const TYPE_ICON = {
  task: IconPlayOutlineRegular,
  message: IconSendOutlineRegular,
  settlement: IconCheckCircleOutlineRegular,
} as const satisfies Record<MessageType, ComponentType<{ size?: number; className?: string }>>

/**
 * Classify one held message.
 * @param entry - held message.
 * @returns the initial task, a later agent message, or a settlement notice.
 */
function typeOf(entry: DebuggerEntry): MessageType {
  if (entry.kind === 'response') return 'settlement'
  return entry.initial ? 'task' : 'message'
}

/**
 * Show one message type as its icon and label.
 * @param props - message type and translator.
 * @returns the type badge.
 */
function TypeBadge({ type, t }: { type: MessageType; t: Translate }): ReactNode {
  const Icon = TYPE_ICON[type]
  return (
    <span className={clsx(css.type, css[`type-${type}`])}>
      <Icon size={12} className={css.typeIcon} aria-hidden="true" />
      {t(`type.${type}`)}
    </span>
  )
}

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
  if (entry.readOnly) return 'hint.observed'
  if (entry.initial) return 'hint.initial'
  return entry.kind === 'request' ? 'hint.request' : 'hint.response'
}

/** Stop reasons the runtime defines; a backend may add others, which show verbatim. */
const STOP_REASON_KEY: Readonly<Record<string, SubagentDebuggerKey>> = {
  'completed': 'stopReason.completed',
  'aborted': 'stopReason.aborted',
  'error': 'stopReason.error',
  'max-tokens': 'stopReason.maxTokens',
  'refusal': 'stopReason.refusal',
}

/**
 * Title of the subagent an entry concerns.
 * @param entry - held message.
 * @returns the creation label, or the subagent's name when the Host knows no label.
 */
function titleOf(entry: DebuggerEntry): string {
  return entry.subagent.label ?? entry.subagent.name
}

/**
 * Describe the subagent of one entry as label and value rows.
 * @param entry - held message.
 * @param t - translator.
 * @returns rows in display order; unknown facts are left out.
 */
function subjectRows(entry: DebuggerEntry, t: Translate): { label: string; value: string; mono?: boolean }[] {
  const { subagent } = entry
  const rows: { label: string; value: string; mono?: boolean }[] = []
  if (subagent.label !== undefined) rows.push({ label: t('info.title'), value: subagent.label })
  rows.push({ label: t('info.name'), value: subagent.name })
  rows.push({ label: t('info.sessionId'), value: subagent.id ?? t('info.notStarted'), mono: subagent.id !== undefined })
  if (subagent.placement !== undefined) {
    const { placement } = subagent
    rows.push({ label: t('info.creator'), value: placement.creatorName })
    rows.push({ label: t('info.depth'), value: String(placement.depth) })
    rows.push({
      label: t('info.provider'),
      value: `${placement.provider} · ${t(placement.local ? 'info.local' : 'info.external')}`,
    })
  }
  if (subagent.stopReason !== undefined) {
    const key = STOP_REASON_KEY[subagent.stopReason]
    rows.push({ label: t('info.stopReason'), value: key === undefined ? subagent.stopReason : t(key) })
  }
  rows.push({ label: t('info.sender'), value: entry.senderSessionId, mono: true })
  if (entry.targetSessionId !== undefined) rows.push({ label: t('info.target'), value: entry.targetSessionId, mono: true })
  return rows
}

/**
 * CodeMirror phrases of the search and replace panel.
 * @param t - translator.
 * @returns phrases keyed by CodeMirror's English text.
 */
function searchPhrases(t: Translate): Record<string, string> {
  return {
    'Find': t('search.find'), 'Replace': t('search.replace'), 'next': t('search.next'), 'previous': t('search.previous'),
    'all': t('search.all'), 'match case': t('search.matchCase'), 'regexp': t('search.regexp'), 'by word': t('search.wholeWord'),
    'replace': t('search.replaceOne'), 'replace all': t('search.replaceAll'), 'close': t('search.close'),
    'current match': t('search.currentMatch'), 'on line': t('search.onLine'),
    'replaced $ matches': t('search.replacedMatches'), 'replaced match on line $': t('search.replacedOnLine'),
  }
}

/**
 * Render the launcher in the main page and the window into the open popup.
 * @param props - window state, popup state, actions, and locale.
 * @returns the launcher, the portal, or null.
 */
export function DebuggerWindow(
  { useDebugger, useDebuggerPopup, useLauncherDocked, answer, setOpen, select, clearAnswered, t }: DebuggerWindowProps,
): ReactNode {
  const state = useDebugger(value => value)
  const popup = useDebuggerPopup(value => value)
  const docked = useLauncherDocked(value => value)
  const reopen = useCallback(() => { setOpen(true) }, [setOpen])
  if (popup.root === undefined) {
    const launcher = launcherOf(state, popup, t)
    if (launcher === undefined || docked) return null
    return (
      <button type="button" className={clsx(css.launcher, launcher.waiting && css.launcherPending)} onClick={reopen}>
        {launcher.label}
      </button>
    )
  }
  const pending = state.entries.filter(entry => entry.status === 'pending').length
  const selected = state.entries.find(entry => entry.id === state.selected)
  const placeholder = state.entries.length === 0 ? t('empty') : t('noSelection')
  return createPortal(
    <div className={css.window} role="main" aria-label={t('title')}>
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
        <Button size="sm" className={css.clearAnswered} disabled={state.entries.length === pending} onClick={clearAnswered}>{t('clearAnswered')}</Button>
        <span className={css.footerStatus}>
          {pending > 0 ? t('footer.pending', { count: String(pending) }) : t('footer.idle')}
        </span>
      </footer>
    </div>,
    popup.root,
  )
}

/**
 * One list row: type icon, subagent title, endpoints, type, direction, and outcome.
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
  const { direction } = badges(entry, t)
  const type = typeOf(entry)
  const Icon = TYPE_ICON[type]
  return (
    <li>
      <button
        type="button"
        className={clsx(
          css.row, selected && css.rowSelected, entry.status === 'pending' && css.rowPending, entry.readOnly && css.rowReadOnly,
        )}
        aria-current={selected ? 'true' : undefined}
        onClick={onClick}
      >
        <Icon size={14} className={clsx(css.rowIcon, css[`type-${type}`])} aria-hidden="true" />
        <span className={css.rowTitle}>{titleOf(entry)}</span>
        <span className={css.rowRoute}>{t('route', { from: entry.senderName, to: entry.targetName })}</span>
        <span className={css.rowMeta}>
          <TypeBadge type={type} t={t} />
          <span className={css.rowMetaText}>{direction} · {t(STATUS_KEY[entry.status])}</span>
        </span>
      </button>
    </li>
  )
}

/**
 * The selected message: its subagent, endpoints, editor, and the actions while held.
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
  const editor = useRef<MessageEditor | null>(null)
  const options = {
    text: entry.sentText ?? entry.text,
    readOnly: !held,
    phrases: searchPhrases(t),
    label: t('message'),
    onChange: setDraft,
  }
  const latest = useRef(options)
  latest.current = options
  const mount = useCallback((node: HTMLDivElement | null) => {
    editor.current?.destroy()
    editor.current = node === null ? null : new MessageEditor(node, latest.current)
  }, [])
  // Pushes read-only state and locale into the CodeMirror instance, which React does not render.
  useEffect(() => { editor.current?.update(latest.current) }, [held, t])
  const reset = useCallback(() => { editor.current?.setText(entry.text) }, [entry.text])
  const openSearch = useCallback(() => { editor.current?.openSearch() }, [])
  const send = useCallback(() => {
    answer(entry.id, edited ? { action: 'send', text: draft } : { action: 'send' })
  }, [answer, entry.id, edited, draft])
  const interrupt = useCallback(() => { answer(entry.id, { action: 'interrupt' }) }, [answer, entry.id])
  const { kind, direction } = badges(entry, t)
  return (
    <>
      <div className={css.actionBar}>
        <div className={css.route}>
          <span className={css.routeTitle}>{titleOf(entry)}</span>
          <span className={css.routeText}>{t('route', { from: entry.senderName, to: entry.targetName })}</span>
          <span className={css.tags}>
            <TypeBadge type={typeOf(entry)} t={t} />
            <Tag tone="neutral">{direction}</Tag>
            <Tag tone="neutral">{kind}</Tag>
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
      <dl className={css.info} aria-label={t('info.heading')}>
        {subjectRows(entry, t).map(row => (
          <div key={row.label} className={css.infoRow}>
            <dt>{row.label}</dt>
            <dd className={clsx(row.mono === true && css.infoMono)} title={row.value}>{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className={css.editorHeader}>
        <span>{t('message')}</span>
        <span className={css.editorTools}>
          <button type="button" className={css.iconButton} aria-label={t('searchReplace')} title={t('searchReplace')} onClick={openSearch}>
            <IconSearchOutlineRegular size={14} />
          </button>
          {held && (
            <button type="button" className={css.iconButton} aria-label={t('reset')} title={t('reset')} disabled={!edited} onClick={reset}>
              <IconRefreshOutlineRegular size={14} />
            </button>
          )}
        </span>
      </div>
      <div ref={mount} className={clsx(css.editor, !held && css.editorReadOnly)} />
      {entry.attachments > 0 && <p className={css.note}>{t('attachments', { count: String(entry.attachments) })}</p>}
      {(held || entry.readOnly) && <p className={css.note}>{t(hintKey(entry))}</p>}
    </>
  )
}
