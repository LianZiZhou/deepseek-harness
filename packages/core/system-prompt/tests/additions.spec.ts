import { describe, expect, it } from 'vitest'
import { extendSectionText } from '@deepseek-ai/dsh-llm/message'
import { lineAdditions } from '../src/additions.ts'

describe('line additions', () => {
  it('keeps an insertion between repeated blank lines whole', () => {
    expect(lineAdditions('A\n\nB', 'A\n\nX\n\nY\n\nB')).toEqual([{ line: 2, text: 'X\n\nY\n' }])
  })

  it('returns insertions that rebuild the later text for every combination of short texts', () => {
    const texts = [0, 1, 2, 3, 4].reduce<string[][]>((all, length) => [
      ...all, ...length === 0 ? [] : all.filter(lines => lines.length === length - 1).flatMap(lines => ['a', 'b', ''].map(line => [...lines, line])),
    ], [[]]).filter(lines => lines.length > 0)
    const isSubsequence = (short: string[], long: string[]) => {
      let index = 0
      for (const line of long) if (index < short.length && line === short[index]) index++
      return index === short.length
    }
    let extended = 0
    for (const before of texts) {
      for (const after of texts) {
        const additions = lineAdditions(before.join('\n'), after.join('\n'))
        if (additions === undefined) continue
        extended++
        expect(isSubsequence(before, after)).toBe(true)
        expect(extendSectionText(before.join('\n'), additions)).toBe(after.join('\n'))
      }
    }
    expect(extended).toBeGreaterThan(500)
  })

  it('refuses an insertion outside the earlier text', () => {
    expect(extendSectionText('A\nB', [{ line: 3, text: 'C' }])).toBeUndefined()
  })
})
