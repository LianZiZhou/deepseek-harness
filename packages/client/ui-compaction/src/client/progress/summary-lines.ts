/** Line-by-line reading of a summary that is still being written. */

/** Presentation of one line. */
export type SummaryLineKind = 'heading' | 'bullet' | 'text' | 'code' | 'blank'

/** One line of the summary without its Markdown markers. */
export interface SummaryLine {
  readonly kind: SummaryLineKind
  /** Heading level from 1, or bullet nesting from 0. */
  readonly depth: number
  /** Number of an ordered item, such as `2.`. */
  readonly marker?: string
  readonly text: string
  /** The line can still grow, so an unclosed inline marker applies up to its end. */
  readonly open: boolean
}

/** One piece of a line's text. */
export interface InlineRun {
  readonly kind: 'plain' | 'strong' | 'code'
  readonly text: string
}

const HEADING = /^#{1,6}\s+/
const STRONG_HEADING = /^\*\*[^*]+\*\*:?$/
const BULLET = /^\s*(?:[-*+]|(\d+[.)]))\s+/
/** Marker of an unfinished line whose text has not arrived. */
const BARE_MARKER = /^\s*(?:#{1,6}|[-*+]|\d+[.)]?|`{1,3}|~{1,3})\s*$/
const FENCE = /^\s*(?:```|~~~)/

function readLine(source: string, fenced: boolean, open: boolean): SummaryLine {
  if (fenced) return { kind: 'code', depth: 0, text: source, open }
  if (source.trim() === '') return { kind: 'blank', depth: 0, text: '', open }
  if (HEADING.test(source)) return { kind: 'heading', depth: source.search(/[^#]/), text: source.replace(HEADING, ''), open }
  const trimmed = source.trim()
  if (STRONG_HEADING.test(trimmed)) return { kind: 'heading', depth: 3, text: trimmed.slice(2, trimmed.lastIndexOf('**')), open }
  const bullet = BULLET.exec(source)
  if (bullet === null) return { kind: 'text', depth: 0, text: source, open }
  const marker = bullet[1]
  return {
    kind: 'bullet',
    depth: Math.min(3, Math.floor(source.search(/\S/) / 2)),
    ...marker === undefined ? {} : { marker },
    text: source.slice(bullet[0].length),
    open,
  }
}

/** Reads growing text into lines; a finished line is read once and keeps its object identity. */
export class SummaryLineReader {
  private finished: SummaryLine[] = []
  private consumed = ''
  private fenced = false

  /**
   * Read the text received so far.
   * @param text - complete text; text that does not extend the previous one is read from its start.
   * @returns every line, the last one possibly unfinished.
   */
  read(text: string): readonly SummaryLine[] {
    if (!text.startsWith(this.consumed)) {
      this.finished = []
      this.consumed = ''
      this.fenced = false
    }
    let start = this.consumed.length
    for (let end = text.indexOf('\n', start); end !== -1; end = text.indexOf('\n', start)) {
      const source = text.slice(start, end)
      if (FENCE.test(source)) this.fenced = !this.fenced
      else this.finished.push(readLine(source, this.fenced, false))
      start = end + 1
    }
    this.consumed = text.slice(0, start)
    const rest = text.slice(start)
    if (rest === '' || FENCE.test(rest) || (!this.fenced && BARE_MARKER.test(rest))) return [...this.finished]
    // Half of a bold marker would show as an asterisk for one frame.
    const source = this.fenced ? rest : rest.replace(/(?<!\*)\*$/, '')
    return [...this.finished, readLine(source, this.fenced, true)]
  }
}

/**
 * Split a line's text at bold and code markers. An unclosed marker of an unfinished line applies up to the end;
 * in a finished line it stays literal text.
 * @param line - summary line.
 * @returns the pieces in order, without empty ones.
 */
export function inlineRuns(line: SummaryLine): InlineRun[] {
  const runs: InlineRun[] = []
  const push = (kind: InlineRun['kind'], text: string): void => { if (text !== '') runs.push({ kind, text }) }
  let rest = line.text
  while (rest !== '') {
    const marker = /\*\*|`/.exec(rest)
    if (marker === null) break
    const kind = marker[0] === '`' ? 'code' : 'strong'
    const inner = rest.slice(marker.index + marker[0].length)
    const close = inner.indexOf(marker[0])
    if (close === -1 && !line.open) break
    push('plain', rest.slice(0, marker.index))
    push(kind, close === -1 ? inner : inner.slice(0, close))
    rest = close === -1 ? '' : inner.slice(close + marker[0].length)
  }
  push('plain', rest)
  return runs
}

/** The summary's headings and items, with how many of each there are. */
export interface SummaryOutline {
  readonly entries: readonly SummaryLine[]
  readonly sections: number
  readonly items: number
}

/**
 * Collect the headings and items of a summary.
 * @param lines - summary lines.
 * @returns the entries in order and their counts.
 */
export function summaryOutline(lines: readonly SummaryLine[]): SummaryOutline {
  const entries = lines.filter(line => (line.kind === 'heading' || line.kind === 'bullet') && line.text !== '')
  const sections = entries.filter(line => line.kind === 'heading').length
  return { entries, sections, items: entries.length - sections }
}
