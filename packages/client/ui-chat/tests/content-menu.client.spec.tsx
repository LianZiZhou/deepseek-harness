// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { CHAT_CONTENT_TYPES, type ChatContentType, type ProcessRuns, type TranscriptViewMode } from '../src/chat-settings.ts'
import { ContentMenu, type ContentMenuProps } from '../src/client/header/ContentMenu.tsx'
import { en } from '../src/client/locale.ts'

afterEach(cleanup)

function setup(mode: TranscriptViewMode = 'standard', view: string | undefined = 'chat') {
  const foldedContent = createSnapshotStore<readonly ChatContentType[]>([])
  const processRuns = createSnapshotStore<ProcessRuns>('mode')
  const transcriptView = createSnapshotStore<TranscriptViewMode>(mode)
  const t = (key: keyof typeof en, values: Record<string, unknown> = {}): string =>
    en[key].replace(/\{(\w+)\}/g, (_match, name: string) => String(values[name]))
  const props = {
    view, t,
    useFoldedContent: bindSnapshotSelector(foldedContent),
    useProcessRuns: bindSnapshotSelector(processRuns),
    useTranscriptView: bindSnapshotSelector(transcriptView),
    setFoldedContent: (types: readonly ChatContentType[]) => { foldedContent.set(types) },
    setProcessRuns: (runs: ProcessRuns) => { processRuns.set(runs) },
  } as Partial<ContentMenuProps> as ContentMenuProps
  render(<ContentMenu {...props} />)
  return { foldedContent, processRuns, transcriptView }
}

const option = (name: string) => screen.getByRole('menuitemcheckbox', { name })
const action = (name: string) => screen.getByRole<HTMLButtonElement>('menuitem', { name })

describe('ContentMenu', () => {
  it('appears only beside the Chat view', () => {
    setup('standard', 'trajectory')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('folds and shows several types in one visit and counts them on the button', () => {
    const { foldedContent } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Choose what the chat shows' }))
    expect(option('Tool calls').getAttribute('aria-checked')).toBe('true')
    // The type's own icon, then the trailing check.
    expect(option('Tool calls').querySelectorAll('svg')).toHaveLength(2)
    fireEvent.click(option('Tool calls'))
    fireEvent.click(option('Thinking'))
    expect(foldedContent.getSnapshot()).toEqual(['reasoning', 'tool'])
    expect(option('Tool calls').getAttribute('aria-checked')).toBe('false')
    expect(option('Tool calls').querySelectorAll('svg')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Choose what the chat shows, 2 types folded' })).toBeTruthy()
    fireEvent.click(option('Tool calls'))
    expect(foldedContent.getSnapshot()).toEqual(['reasoning'])
  })

  it('leaves only messages and replies, then shows everything again', () => {
    const { foldedContent } = setup()
    fireEvent.click(screen.getByRole('button'))
    expect(action('Show everything').disabled).toBe(true)
    fireEvent.click(action('Messages and replies only'))
    expect(foldedContent.getSnapshot()).toEqual(CHAT_CONTENT_TYPES)
    expect(action('Messages and replies only').disabled).toBe(true)
    fireEvent.click(action('Show everything'))
    expect(foldedContent.getSnapshot()).toEqual([])
  })

  it.each([
    ['standard', 'true', 'separate', 'mode'], ['verbose', 'false', 'grouped', 'mode'], ['detailed', 'true', 'separate', 'grouped'],
  ] as const)('overrides the run display of %s and stores no override that repeats the mode', (mode, initial, first, second) => {
    const { processRuns } = setup(mode)
    fireEvent.click(screen.getByRole('button'))
    const runs = () => option('Group consecutive thinking and tool calls')
    expect(runs().getAttribute('aria-checked')).toBe(initial)
    fireEvent.click(runs())
    expect(processRuns.getSnapshot()).toBe(first)
    expect(runs().getAttribute('aria-checked')).not.toBe(initial)
    fireEvent.click(runs())
    expect(processRuns.getSnapshot()).toBe(second)
    expect(runs().getAttribute('aria-checked')).toBe(initial)
  })

  it('follows a mode change while no override is stored', () => {
    const { transcriptView } = setup('standard')
    fireEvent.click(screen.getByRole('button'))
    act(() => { transcriptView.set('verbose') })
    expect(option('Group consecutive thinking and tool calls').getAttribute('aria-checked')).toBe('false')
  })
})
