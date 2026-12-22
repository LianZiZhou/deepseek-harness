/** The three places an interface appears: a `ui` fence of an answer, a running tool row, and the end of a turn. */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DisclosureRow, FenceCodeBlock, IconAgentPresetOutlineRegular, InspectButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { GeneratedUi } from '@deepseek-ai/dsh-answer-ui/types'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { HocShare, InjectFace, PropsLocale, PropsRuntime, SlotMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { HarnessFace } from '../harness.ts'
import type { NS } from '../locales.ts'
import type { UiPrograms } from '../runtime/programs.ts'
import type { OutgoingText } from '../runtime/protocol.ts'
import { generatedOf } from '../turn-interfaces.ts'
import { ProgramView } from './ProgramView.tsx'
import css from './AnswerUi.module.css'

/** Registration-side values shared by the three placements of one Session. */
export interface PlacementInjected {
  readonly programs: UiPrograms
  readonly session: string
  readonly compose: (texts: readonly OutgoingText[]) => void
  readonly harness: HarnessFace
}

/** Registration-side values of the tool placements. */
export interface GeneratedInjected extends PlacementInjected {
  /** Calls whose interface the end of a turn shows, so their rows do not repeat it. */
  readonly settled: SnapshotStore<ReadonlySet<string>>
  readonly hooks: { readonly settledInterfaces: SnapshotStore<ReadonlySet<string>> }
  /**
   * Receive a running call's program text.
   * @param callId - tool call.
   * @param onText - receives the complete text so far.
   * @returns the function that stops following.
   */
  readonly follow: (callId: string, onText: (text: string) => void) => () => void
}

/** Props of the fence placement. */
export type UiFenceProps = PropsRuntime<'conversation.chat.markdown.fence'> & HocShare<SlotMap['conversation.chat.markdown.fence']>
  & PropsLocale<typeof NS> & PlacementInjected

/**
 * Show a `ui` fence as a working interface.
 * @param props - fence text and stream state, with its code block as `children`.
 * @returns the interface.
 */
export function UiFence({ code, streaming, children, programs, session, compose, harness, t }: UiFenceProps) {
  return <ProgramView programs={programs} scope={session} compose={compose} harness={harness} source={code} final={!streaming} t={t}>
    {children}
  </ProgramView>
}

type T = PropsLocale<typeof NS>['t']

function SourceBlock({ source, streaming, t }: { readonly source: string; readonly streaming: boolean; readonly t: T }) {
  const labels = useMemo(() => ({
    copyLabel: t('copy'), copiedLabel: t('copied'),
    toolbarLabels: { codeLabel: t('source'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap') },
  }), [t])
  return <FenceCodeBlock lang="jsx" code={source} streaming={streaming} labels={labels} />
}

function Generated({ call, source, final, programs, session, compose, harness, t }: PlacementInjected & {
  readonly call: string
  readonly source: string
  readonly final: boolean
  readonly t: T
}): ReactNode {
  return <ProgramView programs={programs} scope={`${session}/${call}`} compose={compose} harness={harness} source={source} final={final} t={t}>
    <SourceBlock source={source} streaming={!final} t={t} />
  </ProgramView>
}

/** Props of the tool row. */
export type RenderUiRowProps = ToolCallViewProps & PropsLocale<typeof NS> & InjectFace<GeneratedInjected>

function titleOf(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && 'title' in parsed && typeof parsed.title === 'string' ? parsed.title : ''
  } catch (_unfinishedArguments) {
    return ''
  }
}

/**
 * Show a `render_ui` call: the interface while the local model writes it, and its status afterwards.
 * @param props - the call and its live text.
 * @returns the row.
 */
export function RenderUiRow(props: RenderUiRowProps) {
  const { callId, phase, block, t, follow, inspect } = props
  const running = phase === 'start'
  const [text, setText] = useState('')
  useEffect(() => running ? follow(callId, setText) : undefined, [running, callId, follow])
  const elsewhere = props.useSettledInterfaces(calls => calls.has(callId))
  const result = phase === 'result' ? generatedOf(block.meta) : undefined
  const error = phase === 'result' && block.isError
    ? block.content.map(item => item.type === 'text' ? item.text : '').join('\n') : ''
  const [open, setOpen] = useState(false)
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const title = titleOf((phase === 'result' ? block.call?.argsRaw : phase === 'start' ? block.argsRaw : undefined) ?? '')
  const status = error !== '' ? 'row.failed' : result === undefined ? 'row.running' : 'row.done'
  const source = result?.source ?? text
  return <div data-tool="render_ui" data-state={error !== '' ? 'error' : result === undefined ? 'running' : 'ok'} data-inspect-scope>
    <DisclosureRow title={t('row.title')} icon={<IconAgentPresetOutlineRegular size={14} />} running={phase !== 'result'}
      open={open && error !== ''} expandable={error !== ''} expandOnRowClick keepContentWhenOpen onToggle={toggle}
      collapsedContent={<span className={css.rowSummary}>{[title, t(status, { seconds: Math.round((result?.elapsedMs ?? 0) / 1000) })].filter(Boolean).join(' · ')}</span>}>
      <div className={css.rowDetail}><p>{error}</p>{inspect && <InspectButton label={t('row.inspect')} onClick={inspect} />}</div>
    </DisclosureRow>
    {source !== '' && error === '' && !elsewhere
      && <Generated {...props} call={callId} source={source} final={result !== undefined} />}
  </div>
}

/** Props of the turn-tail placement. */
export type GeneratedTailProps = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof NS> & InjectFace<GeneratedInjected>

/**
 * Show the interfaces a finished turn generated, below its answer.
 * @param props - the closing turn.
 * @returns the interfaces, or nothing.
 */
export function GeneratedTail(props: GeneratedTailProps) {
  const interfaces = props.turn.data.get('answerUi')?.interfaces ?? []
  return interfaces.map(item => <SettledInterface key={item.callId} {...props} item={item} />)
}

function SettledInterface(props: GeneratedTailProps & { readonly item: GeneratedUi & { readonly callId: string } }) {
  const { item, settled } = props
  const { callId } = item
  useEffect(() => {
    settled.set(new Set([...settled.getSnapshot(), callId]))
    return () => { settled.set(new Set([...settled.getSnapshot()].filter(id => id !== callId))) }
  }, [settled, callId])
  return <Generated {...props} call={callId} source={item.source} final />
}
