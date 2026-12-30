// @vitest-environment jsdom
/** What each progress display states, and its menu. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import type { CompactionDisplay, CompactionRunStatus } from '@deepseek-ai/dsh-compaction-control/types'
import { CompactionProgressView, type CompactionProgressViewProps } from '../src/client/progress/CompactionProgressView.tsx'
import { COMPACTION_DISPLAYS } from '../src/client/contract/progress.ts'
import { DONE, REQUEST, SUMMARY, t, WRITING } from './progress-harness.client.ts'

afterEach(() => { cleanup() })

const { request: _request, ...UNREQUESTED } = WRITING
const PREPARING: CompactionRunStatus = {
  ...UNREQUESTED, stage: 'preparing', stageStartedMs: { preparing: 0 }, usage: { inputTokens: 0, outputTokens: 0, exact: false },
}

function show(display: CompactionDisplay, props: Partial<CompactionProgressViewProps> = {}) {
  const view = render(
    <CompactionProgressView
      display={display} run={WRITING} text={SUMMARY} thinking="Look at the goal" elapsedMs={4_200} samples={[]} t={t} {...props}
    />,
  )
  const card = view.container.querySelector<HTMLElement>('[data-compaction-display]')!
  return { ...view, card, text: () => card.textContent }
}

describe('every display', () => {
  it.each(COMPACTION_DISPLAYS)('states the stage, the model, and the elapsed time in %s', (display) => {
    const { card } = show(display)
    expect(card.dataset.compactionDisplay).toBe(display)
    expect(within(card).getByRole('status').textContent).toContain('Writing summary')
    expect(card.querySelector('[data-compaction-model]')?.textContent).toBe('deepseek-v4-flash')
    expect(card.querySelector('[data-compaction-elapsed]')?.textContent).toBe('4s')
  })

  it.each(COMPACTION_DISPLAYS)('shows estimates with a mark and reported use without one in %s', (display) => {
    expect(show(display).text()).toContain('~118K')
    cleanup()
    const done = show(display, { run: DONE }).text()
    expect(done).toContain('118K')
    expect(done).not.toContain('~118K')
  })

  it.each(COMPACTION_DISPLAYS)('renders a run whose first request has not started in %s', (display) => {
    const { card } = show(display, { run: PREPARING, text: '', thinking: '', elapsedMs: 100 })
    expect(within(card).getByRole('status').textContent).toContain('Preparing compaction')
    expect(card.querySelector('[data-compaction-model]')).toBeNull()
    expect(card.querySelector('[data-token-count]')).toBeNull()
  })

  it('names what started the run and what differs from an ordinary request', () => {
    const notes = (run: Partial<CompactionRunStatus>) => {
      const text = show('stream', { run: { ...WRITING, ...run } }).text()
      cleanup()
      return text
    }
    expect(notes({})).toContain('Automatic')
    expect(notes({ trigger: 'manual' })).toContain('Manual')
    expect(notes({ stage: 'waiting', request: { ...REQUEST, precomputed: true } }))
      .toContain('Reading historyStarted earlier in the background · Automatic')
    expect(notes({ request: { ...REQUEST, reason: 'fallback-model', attempt: 2 } })).toContain(`${t('note.fallback-model')} · Automatic`)
    expect(notes({ request: { ...REQUEST, reason: 'smaller-request', attempt: 2 } })).toContain('Retried with less input · Automatic')
    expect(notes({ stage: 'failed', error: 'HTTP 429' })).toContain('Compaction failedHTTP 429')
    expect(notes({ stage: 'failed' })).toContain('Compaction failedGoal')
  })
})

describe('single line', () => {
  it('is the header alone, with the facts that other displays show in their caption', () => {
    const { card, text } = show('line', { thinking: 'Look at the goal' })
    expect(card.children).toHaveLength(1)
    expect(text()).toBe('Writing summarydeepseek-v4-flash↑Input~118K↓Output~1K4s')
  })
})

describe('text displays', () => {
  it('streams the summary without its Markdown markers', () => {
    const { getByRole } = show('stream')
    const box = getByRole('region', { name: 'Summary text' })
    expect(box.textContent).toBe('GoalShip the live progress card.Steps1.Follow the stream•Show usage')
    expect(box.tabIndex).toBe(0)
  })

  it('shows code as it is written', () => {
    expect(show('stream', { text: '```ts\nconst a = `**b**`' }).getByRole('region').textContent).toBe('const a = `**b**`')
  })

  it('shows the reasoning until the first summary text, and a placeholder before both', () => {
    const { getByRole, rerender, container } = show('stream', { text: '' })
    expect(getByRole('region', { name: 'Reasoning' }).textContent).toBe('Look at the goal')
    rerender(<CompactionProgressView display="stream" run={WRITING} text="" thinking="" elapsedMs={0} samples={[]} t={t} />)
    expect(container.textContent).toContain('Reading 214 items (~118K tokens)')
  })

  it('outlines the headings and items', () => {
    const { getByRole, text } = show('outline')
    expect(text()).toContain('2 sections · 2 points')
    expect(getByRole('region', { name: 'Summary outline' }).textContent).toBe('GoalSteps1.Follow the stream•Show usage')
    cleanup()
    expect(show('outline', { text: '' }).getByRole('region', { name: 'Reasoning' }).textContent).toBe('Look at the goal')
    cleanup()
    expect(show('outline', { text: '', thinking: '' }).text()).toContain('Reading 214 items')
  })
})

describe('meters', () => {
  const samples = [0, 1, 2, 3, 4].map(second => ({ atMs: second * 1_000, outputTokens: second * 90 }))

  it('reads the input, output, speed, and output cap', () => {
    const text = show('meter', { run: DONE, samples }).text()
    for (const fact of ['↑ 118K', '90% cached', '↓ 2K', 'Thinking 500', '90 tok/s', 'Average 90 tok/s', '10%', 'Cap 20K']) {
      expect(text).toContain(fact)
    }
  })

  it('leaves unknown facts open', () => {
    const { maxOutputTokens: _cap, ...uncapped } = REQUEST
    const text = show('meter', { run: { ...WRITING, request: uncapped } }).text()
    for (const fact of ['Cached —', 'Speed—', 'Output cap—', 'No cap set']) expect(text).toContain(fact)
  })
})

describe('context window', () => {
  it('compares the sizes and marks the threshold', () => {
    const running = show('bar').text()
    for (const fact of ['128K→~18.8K', '~85% smaller', 'Window 200K', 'Kept18K', 'To replace110K', 'Threshold128K']) expect(running).toContain(fact)
    cleanup()
    const done = show('bar', { run: DONE }).text()
    for (const fact of ['128K→20K', '84% smaller', 'Summary2K', 'Replaced110K']) expect(done).toContain(fact)
  })

  it('leaves out an unknown window and threshold', () => {
    const { contextWindow: _window, thresholdTokens: _threshold, ...unknown } = WRITING
    const text = show('bar', { run: unknown }).text()
    expect(text).not.toContain('Window')
    expect(text).not.toContain('Threshold')
  })
})

describe('steps', () => {
  it('lists every step with its state, facts, and duration', () => {
    const { container } = show('steps')
    const rows = [...container.querySelectorAll<HTMLElement>('[data-step]')]
    expect(rows.map(row => [row.dataset.step, row.dataset.state])).toEqual([
      ['preparing', 'done'], ['waiting', 'done'], ['thinking', 'done'], ['writing', 'active'], ['committing', 'pending'],
    ])
    expect(rows[1]!.textContent).toBe('Read history↑ ~118K1.0s')
    expect(rows[3]!.getAttribute('aria-current')).toBe('step')
    cleanup()
    const retried = show('steps', { run: { ...DONE, request: { ...REQUEST, attempt: 2, reason: 'recovered' } } })
    expect(retried.text()).toContain('Attempt 2 · ↑ 118K')
    expect(retried.text()).toContain('Replace history214 items0.5s')
  })

  it('states no input for a step without a request, and marks the step that failed', () => {
    const { container } = show('steps', { run: { ...UNREQUESTED, stage: 'failed', stageStartedMs: { preparing: 0, waiting: 300 } } })
    const waiting = container.querySelector<HTMLElement>('[data-step="waiting"]')!
    expect(waiting.dataset.state).toBe('failed')
    expect(waiting.textContent).toBe('Read history3.9s')
  })
})

describe('folding history', () => {
  it('folds every replaced message and keeps the later ones', () => {
    const rows = (run: CompactionRunStatus) => {
      const { container } = show('fold', { run })
      const found = [container.querySelectorAll('[data-folded]').length, container.querySelectorAll('[data-kept]').length]
      cleanup()
      return found
    }
    expect(rows({ ...WRITING, stage: 'waiting' })).toEqual([0, 2])
    expect(rows(DONE)).toEqual([8, 2])
    expect(rows({ ...DONE, shadowedItems: 3 })).toEqual([3, 2])
    expect(show('fold').text()).toContain('214 items')
  })
})

describe('display menu', () => {
  it('offers the seven displays and reports the choice', async () => {
    const onSelectDisplay = vi.fn()
    const { getByRole, findAllByRole } = show('bar', { onSelectDisplay })
    fireEvent.click(getByRole('button', { name: 'Progress display' }))
    const items = await findAllByRole('menuitem')
    expect(items.map(item => item.textContent)).toEqual([
      'Live text', 'Token usage', 'Context window', 'Steps', 'Summary outline', 'Folding animation', 'Single line',
    ])
    expect(items.findIndex(item => item.querySelector('[data-icon="dsw-icon-check-outline-regular"]') !== null)).toBe(2)
    fireEvent.click(items[3]!)
    expect(onSelectDisplay).toHaveBeenCalledExactlyOnceWith('steps')
  })

  it('keeps keyboard focus on its button while the display changes', () => {
    const { getByRole, rerender } = show('stream', { onSelectDisplay: () => {} })
    const button = getByRole('button', { name: 'Progress display' })
    const stage = getByRole('status')
    button.focus()
    for (const display of ['line', 'meter', 'line', 'steps'] as const) {
      rerender(
        <CompactionProgressView
          display={display} run={WRITING} text={SUMMARY} thinking="" elapsedMs={4_200} samples={[]} t={t} onSelectDisplay={() => {}}
        />,
      )
      expect(document.activeElement).toBe(button)
      expect(getByRole('button', { name: 'Progress display' })).toBe(button)
      expect(getByRole('status')).toBe(stage)
    }
  })

  it('is absent without a writable setting', () => {
    expect(show('line').queryByRole('button', { name: 'Progress display' })).toBeNull()
  })
})
