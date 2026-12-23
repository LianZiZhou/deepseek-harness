// @vitest-environment jsdom

/**
 * The compaction marker's text, and its open request over time, driven by deferred openers:
 * one request at a time while busy, failures with retry, cancellation when the
 * row unmounts, changes seq, or loses its opener, and late settlements that
 * never write into the row that replaced them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { ChatNodeViewProps } from '../src/client/contract/slots.ts'
import type { CompactionOutcome, CompactionSummaryNode } from '../src/client/contract/snapshot.ts'
import { CompactionItem } from '../src/client/chat/CompactionItem.tsx'
import { en, zh } from '../src/client/locale.ts'

afterEach(() => { cleanup() })

const t: ChatNodeViewProps['t'] = makeTranslate(zh, commonZh)

function marker(seq: number): CompactionSummaryNode {
  return { kind: 'compaction', seq, summaryEventSeq: seq - 1, time: 1_000, shadowedItemCount: 2, shadowedTokenCount: 30 }
}

/** An opener whose every call stays pending until the test settles it. */
function deferredOpener() {
  const calls: { seq: number; signal: AbortSignal; settle: PromiseWithResolvers<string | null> }[] = []
  const open = vi.fn((seq: number, signal: AbortSignal) => {
    const settle = Promise.withResolvers<string | null>()
    calls.push({ seq, signal, settle })
    return settle.promise
  })
  return { open, calls }
}

function button(view: ReturnType<typeof render>): HTMLButtonElement {
  return view.container.querySelector<HTMLButtonElement>('button[data-compaction-seq]')!
}

describe('CompactionItem open requests', () => {
  it('disables a marker until the summary event enters the loaded history', () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={{ ...marker(5), summaryEventSeq: null }} openCompaction={opener.open} />)
    expect(view.getByRole('button')).toHaveProperty('disabled', true)
    view.rerender(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    expect(view.getByRole('button')).toHaveProperty('disabled', false)
  })

  it('keeps one request in flight and stays busy until it settles', async () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    // Both clicks land before React commits the disabled state.
    act(() => { button(view).click(); button(view).click() })
    fireEvent.click(button(view))
    expect(opener.open).toHaveBeenCalledExactlyOnceWith(4, expect.any(AbortSignal))
    expect(button(view).disabled).toBe(true)
    expect(button(view).getAttribute('aria-busy')).toBe('true')
    await act(async () => { opener.calls[0]!.settle.resolve(null) })
    expect(button(view).disabled).toBe(false)
    expect(button(view).getAttribute('aria-busy')).toBe('false')
    expect(view.queryByRole('alert')).toBeNull()
    expect(opener.calls[0]!.signal.aborted).toBe(false)
  })

  it('shows a failure, clears it on retry, and accepts the retry result', async () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    fireEvent.click(button(view))
    await act(async () => { opener.calls[0]!.settle.resolve('Read failed') })
    expect(view.getByRole('alert').textContent).toBe('Read failed')
    expect(button(view).disabled).toBe(false)
    fireEvent.click(button(view))
    expect(view.queryByRole('alert')).toBeNull()
    await act(async () => { opener.calls[1]!.settle.reject(new Error('connection closed')) })
    expect(view.getByRole('alert').textContent).toBe('connection closed')
    fireEvent.click(button(view))
    await act(async () => { opener.calls[2]!.settle.reject('socket reset') })
    expect(view.getByRole('alert').textContent).toBe('socket reset')
    fireEvent.click(button(view))
    await act(async () => { opener.calls[3]!.settle.resolve(null) })
    expect(view.queryByRole('alert')).toBeNull()
    expect(opener.open).toHaveBeenCalledTimes(4)
  })

  it('cancels the pending request when the row unmounts', async () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    fireEvent.click(button(view))
    view.unmount()
    expect(opener.calls[0]!.signal.aborted).toBe(true)
    await act(async () => { opener.calls[0]!.settle.resolve('Read failed') })
  })

  it('cancels the pending request when the marker seq changes and ignores its late settlement', async () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    fireEvent.click(button(view))
    view.rerender(<CompactionItem t={t} node={marker(9)} openCompaction={opener.open} />)
    expect(opener.calls[0]!.signal.aborted).toBe(true)
    expect(button(view).disabled).toBe(false)
    expect(button(view).getAttribute('aria-busy')).toBe('false')
    fireEvent.click(button(view))
    expect(opener.calls[1]!.seq).toBe(8)
    await act(async () => { opener.calls[0]!.settle.resolve('Late failure') })
    expect(view.queryByRole('alert')).toBeNull()
    expect(button(view).getAttribute('aria-busy')).toBe('true')
    await act(async () => { opener.calls[1]!.settle.resolve(null) })
    expect(button(view).getAttribute('aria-busy')).toBe('false')
    expect(view.queryByRole('alert')).toBeNull()
  })

  it('cancels the pending request when the opener is withdrawn and ignores its late settlement after a new opener arrives', async () => {
    const first = deferredOpener()
    const view = render(<CompactionItem t={t} node={marker(5)} openCompaction={first.open} />)
    fireEvent.click(button(view))
    view.rerender(<CompactionItem t={t} node={marker(5)} openCompaction={undefined} />)
    expect(first.calls[0]!.signal.aborted).toBe(true)
    expect(button(view).disabled).toBe(true)
    expect(button(view).getAttribute('aria-busy')).toBe('false')
    const second = deferredOpener()
    view.rerender(<CompactionItem t={t} node={marker(5)} openCompaction={second.open} />)
    expect(button(view).disabled).toBe(false)
    await act(async () => { first.calls[0]!.settle.reject(new Error('Late failure')) })
    expect(view.queryByRole('alert')).toBeNull()
    expect(button(view).disabled).toBe(false)
    fireEvent.click(button(view))
    expect(second.open).toHaveBeenCalledExactlyOnceWith(4, expect.any(AbortSignal))
    await act(async () => { second.calls[0]!.settle.resolve('Read failed') })
    expect(view.getByRole('alert').textContent).toBe('Read failed')
  })
})

describe('CompactionItem text', () => {
  const outcome: CompactionOutcome = {
    contextTokens: { before: 128_000, after: 20_800 },
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    usage: { input: 118_400, output: 1_900 },
    durationMs: 12_340,
  }

  function row(node: Partial<CompactionSummaryNode>, translate = t, title?: string): string {
    const view = render(
      <CompactionItem
        t={translate} node={{ ...marker(5), ...node }} openCompaction={undefined}
        {...title === undefined ? {} : { title }}
      />,
    )
    const text = view.getByRole('button').textContent
    view.unmount()
    return text
  }

  it('states the context size before and after, the items, and the duration', () => {
    expect(row({ outcome, shadowedItemCount: 214 })).toBe('上下文已压缩128K → 20.8K（省 84%） · 214 条记录 · 12秒')
    expect(row({ outcome, shadowedItemCount: 214 }, makeTranslate(en, commonEn), 'compact'))
      .toBe('compact128K → 20.8K (84% saved) · 214 history items · 12s')
  })

  it('keeps tenths of a second in short durations and leaves out negligible ones', () => {
    expect(row({ outcome: { ...outcome, durationMs: 3_260 } })).toContain(' · 3.3秒')
    expect(row({ outcome: { ...outcome, durationMs: 125_000 } })).toContain(' · 2分5秒')
    expect(row({ outcome: { ...outcome, durationMs: 40 } })).toBe('上下文已压缩128K → 20.8K（省 84%） · 2 条记录')
  })

  it.each([
    { before: 9_000, after: 9_000 },
    { before: 9_000, after: 9_400 },
    { before: 0, after: 0 },
  ])('claims no savings for $before → $after', (contextTokens) => {
    const text = row({ outcome: { ...outcome, contextTokens } })
    expect(text).toContain('→')
    expect(text).not.toContain('省')
  })

  it('leaves out the item count and the duration that the loaded events do not carry', () => {
    const { durationMs: _durationMs, ...untimed } = outcome
    expect(row({ outcome: untimed, shadowedItemCount: null })).toBe('上下文已压缩128K → 20.8K（省 84%）')
  })

  it('keeps the item and token counts when the events record no context size', () => {
    expect(row({})).toBe('上下文已压缩已压缩 2 条历史记录（约 30 tokens）')
    expect(row({ shadowedItemCount: null })).toBe('上下文已压缩较早的历史已压缩为摘要')
  })

  it('keeps each detail in its own element, so a narrow row leaves out whole details', () => {
    const view = render(<CompactionItem t={t} node={{ ...marker(5), outcome, shadowedItemCount: 214 }} openCompaction={undefined} />)
    for (const fact of ['128K → 20.8K（省 84%）', ' · 214 条记录', ' · 12秒']) {
      expect(view.getByText(fact, { normalizer: text => text }).textContent).toBe(fact)
    }
  })

  it('repeats every fact in the tooltip, above the summary model, its token use, and the action', async () => {
    const opener = deferredOpener()
    const view = render(<CompactionItem t={t} node={{ ...marker(5), outcome }} openCompaction={opener.open} />)
    fireEvent.focus(button(view))
    expect((await view.findByRole('tooltip')).textContent)
      .toBe('128K → 20.8K（省 84%） · 2 条记录 · 12秒\ndeepseek / deepseek-v4-flash\n输入 118K · 输出 1.9K\n在侧栏查看压缩摘要')
    const { usage: _usage, ...unmetered } = outcome
    view.rerender(<CompactionItem t={t} node={{ ...marker(5), outcome: unmetered }} openCompaction={opener.open} />)
    expect(view.getByRole('tooltip').textContent).toBe('128K → 20.8K（省 84%） · 2 条记录 · 12秒\ndeepseek / deepseek-v4-flash\n在侧栏查看压缩摘要')
    view.rerender(<CompactionItem t={t} node={marker(5)} openCompaction={opener.open} />)
    expect(view.getByRole('tooltip').textContent).toBe('已压缩 2 条历史记录（约 30 tokens）\n在侧栏查看压缩摘要')
  })
})
