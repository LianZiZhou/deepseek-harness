/**
 * The control in a running shell command's expanded row that moves it to the background
 * (`tool.call.running-actions`): the command keeps running as a background
 * job and the waiting tool call returns, so the Agent continues its Turn.
 */
import { useCallback, useState, type ReactNode } from 'react'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { Button, IconLayersOutlineRegular, ShortcutKeys, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import css from './BackgroundCommandAction.module.css'

/** Shortcut command that moves the active Session's foreground commands to the background. */
export const BACKGROUND_COMMAND_SHORTCUT = 'jobs.backgroundForeground' as ShortcutCommandId

/** Services the control reads: the background request and the shortcut catalog for its keycaps. */
export interface BackgroundCommandInjected {
  /** Ask the Host to detach every command a tool call of the Session waits on; resolves whether the Host accepted. */
  readonly background: (sessionId: SessionId) => Promise<boolean>
  readonly hooks: {
    /** Effective shortcut rows; absent keycaps when the command is unbound. */
    readonly shortcutCatalog: {
      getSnapshot(): readonly ShortcutCatalogEntry[]
      subscribe(listener: () => void): () => void
    }
  }
}

type BackgroundCommandActionProps = PropsRuntime<'tool.call.running-actions'>
  & PropsLocale<'job'>
  & InjectFace<BackgroundCommandInjected>

/**
 * Render the move-to-background button with its shortcut keycaps. The button
 * is hidden when the Peer may not call `job/background` on the Session, and
 * reports a refused request inline.
 * @param props - Session identity, access hook, background request, shortcut catalog, and copy.
 * @returns the control, or null without access.
 */
export function BackgroundCommandAction({
  sessionId, useAccess, useShortcutCatalog, background, t,
}: BackgroundCommandActionProps): ReactNode {
  const allowed = useAccess('job/background')
  const keys = useShortcutCatalog(catalog => catalog.find(entry => entry.id === BACKGROUND_COMMAND_SHORTCUT)?.keys)
  const [phase, setPhase] = useState<'idle' | 'pending' | 'failed'>('idle')
  const onClick = useCallback(() => {
    setPhase('pending')
    void background(sessionId).then((accepted) => {
      // An accepted request settles the tool call, which unmounts this control.
      setPhase(accepted ? 'idle' : 'failed')
    })
  }, [background, sessionId])
  if (!allowed) return null
  return (
    <div className={css.root}>
      <Tooltip label={t('background.hint')} side="bottom" delayMs={500} portal>
        <Button
          size="sm"
          variant="ghost"
          className={css.action}
          icon={<IconLayersOutlineRegular size={14} />}
          disabled={phase === 'pending'}
          onClick={onClick}
        >
          {t('background.action')}
          {keys !== undefined && keys.length > 0 && <ShortcutKeys keys={keys} className={css.keys} />}
        </Button>
      </Tooltip>
      {phase === 'failed' && <span className={css.error} role="status">{t('background.failed')}</span>}
    </div>
  )
}
