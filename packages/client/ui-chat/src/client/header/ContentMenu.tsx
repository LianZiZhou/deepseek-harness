/** Session-header menu that chooses which content types the Chat flow shows. */
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, IconAgentsOutlineRegular, IconApiOutlineRegular, IconBrowseOutlineRegular, IconClockOutlineRegular,
  IconCompactOutlineRegular, IconContextInjectionOutlineRegular, IconEyeOffOutlineRegular, IconEyeOutlineRegular,
  IconLayersOutlineRegular, IconTerminalOutlineRegular, IconThinkOutlineRegular, IconWifiOutlineRegular, Menu, Tooltip,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { CHAT_CONTENT_TYPES, type ChatContentType, type ProcessRuns, type TranscriptViewMode } from '../../chat-settings.ts'
import type { ChatKey } from '../locale.ts'
import { presentationPolicyFor } from '../presentation-policy.ts'
import css from './ContentMenu.module.css'

/** Registration-side content-visibility preferences. */
export interface ContentMenuInjected {
  hooks: {
    /** Content types left out of the flow, bound as useFoldedContent. */
    foldedContent: SnapshotStore<readonly ChatContentType[]>
    /** Display of consecutive reasoning and tool rows, bound as useProcessRuns. */
    processRuns: SnapshotStore<ProcessRuns>
    /** Work-details mode that decides the runs when no choice overrides it, bound as useTranscriptView. */
    transcriptView: SnapshotStore<TranscriptViewMode>
  }
  /** Replace the folded content types. */
  setFoldedContent: (types: readonly ChatContentType[]) => void
  /** Choose the display of consecutive reasoning and tool rows. */
  setProcessRuns: (runs: ProcessRuns) => void
}

/** Full props of the header entry. */
export type ContentMenuProps =
  PropsRuntime<'conversation.session.header.utilities'>
  & PropsLocale<'chat'>
  & InjectFace<ContentMenuInjected>

const ROWS: Readonly<Record<ChatContentType, { readonly label: ChatKey; readonly icon: ReactNode }>> = {
  reasoning: { label: 'content.reasoning', icon: <IconThinkOutlineRegular size={14} /> },
  tool: { label: 'content.tool', icon: <IconApiOutlineRegular size={14} /> },
  subagent: { label: 'content.subagent', icon: <IconAgentsOutlineRegular size={14} /> },
  context: { label: 'content.context', icon: <IconContextInjectionOutlineRegular size={14} /> },
  'system-prompt': { label: 'content.systemPrompt', icon: <IconBrowseOutlineRegular size={14} /> },
  compaction: { label: 'content.compaction', icon: <IconCompactOutlineRegular size={14} /> },
  command: { label: 'content.command', icon: <IconTerminalOutlineRegular size={14} /> },
  notice: { label: 'content.notice', icon: <IconClockOutlineRegular size={14} /> },
  retry: { label: 'content.retry', icon: <IconWifiOutlineRegular size={14} /> },
}

const GROUP_RUNS = 'group-runs'
const FOLD_ALL = 'fold-all'
const SHOW_ALL = 'show-all'

/**
 * Render the menu beside the other header utilities while the Chat view is active.
 * Choosing a row keeps the menu open, so several types can change in one visit.
 * @param props - active View, live preferences, their setters, and localized copy.
 * @returns the header button with its menu, or null in another View.
 */
export function ContentMenu({
  view, useFoldedContent, useProcessRuns, useTranscriptView, setFoldedContent, setProcessRuns, t,
}: ContentMenuProps) {
  const [open, setOpen] = useState(false)
  const folded = useFoldedContent(types => types)
  const runs = useProcessRuns(value => value)
  const mode = useTranscriptView(value => value)
  const modeGrouping = presentationPolicyFor(mode).stepGrouping
  // Detailed groups only earlier Turns; that counts as on, and choosing off and on again groups the running Turn too.
  const grouped = runs === 'mode' ? modeGrouping !== 'none' : runs === 'grouped'
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const items = useMemo<readonly MenuEntry[]>(() => [
    { type: 'label', id: 'title', text: t('content.title') },
    ...CHAT_CONTENT_TYPES.map(id => ({ id, label: t(ROWS[id].label), icon: ROWS[id].icon, checked: !folded.includes(id) })),
    { type: 'separator', id: 'runs' },
    { id: GROUP_RUNS, label: t('content.groupRuns'), icon: <IconLayersOutlineRegular size={14} />, checked: grouped },
  ], [folded, grouped, t])
  const footer = useMemo<readonly MenuEntry[]>(() => [
    { id: FOLD_ALL, label: t('content.foldAll'), icon: <IconEyeOffOutlineRegular size={14} />, disabled: folded.length === CHAT_CONTENT_TYPES.length },
    { id: SHOW_ALL, label: t('content.showAll'), icon: <IconEyeOutlineRegular size={14} />, disabled: folded.length === 0 },
  ], [folded, t])
  const select = useCallback((id: string) => {
    if (id === FOLD_ALL) setFoldedContent(CHAT_CONTENT_TYPES)
    else if (id === SHOW_ALL) setFoldedContent([])
    // A choice that matches the mode stores no override, so a later mode change still applies.
    else if (id === GROUP_RUNS && grouped) setProcessRuns(modeGrouping === 'none' ? 'mode' : 'separate')
    else if (id === GROUP_RUNS) setProcessRuns(modeGrouping === 'collapsed' ? 'mode' : 'grouped')
    else setFoldedContent(CHAT_CONTENT_TYPES.filter(type => folded.includes(type) !== (type === id)))
  }, [folded, grouped, modeGrouping, setFoldedContent, setProcessRuns])
  if (view !== 'chat') return null
  const label = folded.length === 0 ? t('content.button') : t('content.buttonFolded', { count: folded.length })
  return (
    <Menu open={open} onClose={close} portal align="end" items={items} footer={footer} onSelect={select}
      anchor={(
        <Tooltip label={label} portal disabled={open}>
          <Button size="sm" className={folded.length === 0 ? css.trigger : `${css.trigger} ${css.active}`} aria-label={label}
            aria-haspopup="menu" aria-expanded={open} data-chat-content-menu="" onClick={toggle}>
            {folded.length === 0 ? <IconEyeOutlineRegular size={16} /> : <IconEyeOffOutlineRegular size={16} />}
          </Button>
        </Tooltip>
      )} />
  )
}
