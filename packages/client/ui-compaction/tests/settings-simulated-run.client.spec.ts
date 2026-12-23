/** The simulated compaction behind the display previews. */

import { describe, expect, it } from 'vitest'
import { SIMULATED_RUN_MS, simulatedRun, STILL_MOMENT_MS } from '../src/client/settings/simulated-run.ts'

const SAMPLE = { thinking: 'First the goal, then the files.', summary: '## Goal\nShip it\n\n- one\n- two' }
const ROUTE = { provider: 'openai', model: 'gpt-5.6' }
const at = (ms: number) => simulatedRun(ms, SAMPLE, ROUTE)

describe('simulatedRun', () => {
  it('passes every stage in order and ends finished', () => {
    const stages = [0, 1_000, 2_000, 5_000, 11_600, SIMULATED_RUN_MS].map(ms => at(ms).run.stage)
    expect(stages).toEqual(['preparing', 'waiting', 'thinking', 'writing', 'committing', 'done'])
    expect(at(-5).run.stage).toBe('preparing')
  })

  it('sends no request while preparing and reports its use at the end', () => {
    expect(at(0).run).toMatchObject({ usage: { inputTokens: 0, outputTokens: 0, exact: false } })
    expect(at(0).run.request).toBeUndefined()
    expect(at(0).samples).toEqual([])
    const done = at(SIMULATED_RUN_MS).run
    expect(done).toMatchObject({ request: ROUTE, usage: { exact: true, reasoningTokens: 310, outputTokens: 1_550 }, elapsedMs: 12_000 })
    expect(done.contextTokensAfter).toBeLessThan(done.contextTokens)
  })

  it('writes the reasoning first and then the complete summary', () => {
    expect(at(2_500)).toMatchObject({ text: '' })
    expect(SAMPLE.thinking.startsWith(at(2_500).thinking)).toBe(true)
    const middle = at(STILL_MOMENT_MS)
    expect(middle.thinking).toBe(SAMPLE.thinking)
    expect(middle.text.length).toBeGreaterThan(5)
    expect(middle.text.length).toBeLessThan(SAMPLE.summary.length)
    expect(at(SIMULATED_RUN_MS).text).toBe(SAMPLE.summary)
  })

  it('never takes text or output back, and gives the same moment for the same time', () => {
    let last = at(0)
    for (let ms = 100; ms <= SIMULATED_RUN_MS; ms += 100) {
      const next = at(ms)
      expect(next.text.startsWith(last.text)).toBe(true)
      expect(next.run.usage.outputTokens).toBeGreaterThanOrEqual(last.run.usage.outputTokens)
      expect(next.samples.length).toBeGreaterThanOrEqual(last.samples.length)
      last = next
    }
    expect(at(7_000)).toEqual(at(7_000))
  })
})
