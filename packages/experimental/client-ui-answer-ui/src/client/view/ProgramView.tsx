/** One interface: its surface, its source view, and the plain source when the program cannot run. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Button, IconCodeOutlineRegular, IconEyeOutlineRegular, IconWarningOutlineRegular, TextShimmer, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HarnessFace } from '../harness.ts'
import type { NS } from '../locales.ts'
import type { UiPrograms } from '../runtime/programs.ts'
import type { OutgoingText } from '../runtime/protocol.ts'
import type { Fire } from './controls.tsx'
import { Interface } from './Interface.tsx'
import { useSnapshot } from './use-snapshot.ts'
import css from './AnswerUi.module.css'

/** What a placement of the interface needs from the plugin. */
export interface ProgramViewInjected {
  readonly programs: UiPrograms
  /** Programs that may share state: a Session, or one call of it. */
  readonly scope: string
  /** Put text from a `send()` call in the Session's message box. */
  readonly compose: (texts: readonly OutgoingText[]) => void
  /** The user's sessions and plugins, when the user allows interfaces to use them. */
  readonly harness: HarnessFace
}

/** Props of {@link ProgramView}. */
export interface ProgramViewProps extends ProgramViewInjected {
  readonly source: string
  /** Complete text of the same answer's interfaces above this one, whose names the program can use. */
  readonly earlier?: readonly string[] | undefined
  /** Whether the source text is complete. */
  readonly final: boolean
  readonly t: PropsLocale<typeof NS>['t']
  /** The source as a code block. */
  readonly children: ReactNode
}

function Notice({ text, children }: { readonly text: string; readonly children?: ReactNode }) {
  return <div className={css.notice}><IconWarningOutlineRegular size={16} /><span>{text}</span>{children}</div>
}

/**
 * Run a program and show its interface. The interface appears with the first usable part of the source.
 * @param props - source text, its placement, and the code block to fall back to.
 * @returns the interface, a waiting line, or the source with the reason it cannot run.
 */
export function ProgramView({ programs, scope, source, earlier, final, compose, harness, t, children }: ProgramViewProps) {
  const [program] = useState(() => programs.open(scope, source, earlier))
  useEffect(() => program.retain(), [program])
  useEffect(() => { program.update(source, final) }, [program, source, final])
  const { phase, roots, problems, refused } = useSnapshot(program.state)
  const [sourceShown, setSourceShown] = useState(false)
  const toggleSource = useCallback((): void => { setSourceShown(shown => !shown) }, [])
  const fire = useCallback<Fire>(async (handler, value) => {
    const { send, open } = await program.fire(handler, value)
    if (send.length > 0) compose(send)
    if (open !== null) harness.openSession(open)
  }, [program, compose, harness])
  const notice = refused && <Notice text={t('harness.off')}>
    <Button size="sm" variant="outline" onClick={harness.openSettings}>{t('harness.settings')}</Button></Notice>

  const [problem] = problems
  if (phase === 'failed') {
    return <>
      {notice}
      <Notice text={t('failed', { reason: problem ?? '' })} />
      {children}
    </>
  }
  if (phase === 'loading') {
    return <div className={css.frame}><div className={css.surface}><div className={css.pending}><TextShimmer active>{t('building')}</TextShimmer></div></div></div>
  }
  const label = t(sourceShown ? 'showInterface' : 'showSource')
  return <div className={css.frame} data-answer-ui data-streaming={final ? undefined : true}>
    <div className={css.tools}>
      <Tooltip label={label}><Button size="sm" variant="ghost" aria-label={label} onClick={toggleSource}
        icon={sourceShown ? <IconEyeOutlineRegular size={16} /> : <IconCodeOutlineRegular size={16} />} /></Tooltip>
    </div>
    {sourceShown ? children : <div className={css.surface}>
      {notice}
      <Interface roots={roots} fire={fire} harness={harness} t={t} />
      {final && problem !== undefined && <Notice text={t('partial', { reason: problem })} />}
    </div>}
  </div>
}
