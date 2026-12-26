/** Line insertions that turn one section text into a later one. */

/** Lines inserted into an earlier text. */
export interface SectionAddition {
  /** Number of earlier lines before the insertion. */
  readonly line: number
  /** Inserted lines, including blank lines at their edges. */
  readonly text: string
}

/**
 * Find the insertions between two versions of a section.
 * @param earlier - committed text.
 * @param later - current text.
 * @returns insertions by ascending line, or undefined when a line was removed,
 *   changed, or moved, or when an insertion would hold only blank lines.
 */
export function lineAdditions(earlier: string, later: string): readonly SectionAddition[] | undefined {
  const before = earlier.split('\n')
  const after = later.split('\n')
  if (after.length <= before.length) return undefined

  // Matching both ends first keeps one insertion between repeated blank lines whole.
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  let tail = 0
  while (tail < before.length - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++
  const end = before.length - tail

  const additions: SectionAddition[] = []
  let line = start
  let inserted: string[] = []
  const flush = () => {
    if (inserted.length > 0) additions.push({ line, text: inserted.join('\n') })
    inserted = []
  }
  for (const text of after.slice(start, after.length - tail)) {
    if (line < end && text === before[line]) {
      flush()
      line++
    } else {
      inserted.push(text)
    }
  }
  flush()
  return line < end || additions.some(addition => addition.text.trim() === '') ? undefined : additions
}
