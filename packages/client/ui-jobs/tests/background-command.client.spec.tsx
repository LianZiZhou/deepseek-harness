// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { BACKGROUND_COMMAND_SHORTCUT, BackgroundCommandAction } from '../src/client/BackgroundCommandAction.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const SESSION = 'session' as SessionId
type Props = Parameters<typeof BackgroundCommandAction>[0]

function props(over: Partial<Props> = {}): Props {
  const catalog: readonly ShortcutCatalogEntry[] = [{
    id: BACKGROUND_COMMAND_SHORTCUT, label: zh['background.action'], aliases: [], keys: ['⌃', 'B'], aria: undefined,
    binding: null, modified: false, conflicts: [], issue: null,
  }]
  return {
    sessionId: SESSION,
    callId: 'call-1',
    toolName: 'bash',
    useAccess: () => true,
    useShortcutCatalog: <T,>(select: (value: readonly ShortcutCatalogEntry[]) => T): T => select(catalog),
    background: vi.fn(async () => true),
    t: makeTranslate(zh),
    ...over,
  } as Props
}

describe('BackgroundCommandAction', () => {
  it('asks the Host to move the Session\'s foreground commands to the background', async () => {
    const background = vi.fn(async () => true)
    render(<BackgroundCommandAction {...props({ background })} />)
    const button = screen.getByRole('button', { name: /转到后台/u })
    expect(button.textContent).toContain('B')
    fireEvent.click(button)
    expect(background).toHaveBeenCalledWith(SESSION)
    await waitFor(() => { expect(button.hasAttribute('disabled')).toBe(false) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('explains itself in a DSH tooltip instead of a browser tooltip', async () => {
    render(<BackgroundCommandAction {...props()} />)
    const button = screen.getByRole('button', { name: /转到后台/u })
    expect(button.hasAttribute('title')).toBe(false)
    fireEvent.focus(button)
    expect((await screen.findByRole('tooltip')).textContent).toBe(zh['background.hint'])
  })

  it('reports a refused request inline', async () => {
    render(<BackgroundCommandAction {...props({ background: vi.fn(async () => false) })} />)
    fireEvent.click(screen.getByRole('button', { name: /转到后台/u }))
    expect((await screen.findByRole('status')).textContent).toBe(zh['background.failed'])
  })

  it('renders nothing without access to the background endpoint', () => {
    const view = render(<BackgroundCommandAction {...props({ useAccess: () => false })} />)
    expect(view.container.firstChild).toBeNull()
  })
})
