/** Splits a growing `ui` program into complete statements and JSX roots, closing the last root at its latest safe point. */

/** One top-level piece of a `ui` program. */
export interface Cell {
  readonly kind: 'js' | 'jsx'
  /** Offset of the piece in the program. */
  readonly start: number
  /** Complete source text; a partial JSX root carries the closing tags it still lacks. */
  readonly code: string
  /** Whether missing closers were added. */
  readonly repaired: boolean
}

/** Pieces of one program prefix. */
export interface SplitProgram {
  readonly cells: readonly Cell[]
  /** Characters at the end that are not in any cell yet. */
  readonly held: number
}

type Frame =
  | { readonly kind: 'bracket'; readonly close: string }
  | { readonly kind: 'template' }
  | { readonly kind: 'expression' }
  | { readonly kind: 'element'; readonly name: string }
  | { readonly kind: 'tag'; readonly name: string; readonly closing: boolean }

/** Keywords after which `<` and `/` start a tag or a regular expression instead of an operator. */
const OPERAND_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'do', 'else', 'void', 'delete', 'throw', 'new', 'await', 'yield', 'default', 'export',
])
const VOID_ELEMENTS = new Set(['img', 'input', 'br', 'hr'])
const CLOSERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' }
const COLLECTION = /^(?:const|let)\s+[\w$]+\s*=\s*[[{]/
const NEXT_STATEMENT = /^\n+(?:const |let |function |<[A-Z])/
const CONTINUES = /^(?:[.?:+\-*%,=&|([)\]}]|\/(?![/*])|<(?![A-Za-z>/])|(?:else|catch|finally|instanceof|in)\b)/
const TAG_NAME = /^<\/?([A-Za-z][\w.]*)?/
const WORD = /^[\w$]+/
/** A declaration written between the tags of a layout element. */
const DECLARATION = /^(?:(?:const|let)\s+(?:[\w$]+\s*=|[[{])|function\s+[\w$]+\s*\()/
const LAYOUTS: ReadonlySet<string> = new Set(['', 'Fragment', 'Card', 'Row', 'Column', 'Grid', 'Callout', 'Tabs', 'Tab', 'div', 'section'])

/** One left-to-right pass over a program prefix. */
class Scanner {
  private at = 0
  private start = -1
  private jsx = false
  private frames: Frame[] = []
  /** Whether the previous significant token ended a value, which makes `<` and `/` operators. */
  private afterValue = false
  /** Latest offset at which the open JSX root can be closed by appending end tags. */
  private safe: { readonly at: number; readonly open: readonly string[] } | undefined
  private readonly cells: Cell[] = []
  /** Ranges of the open JSX root that became pieces of their own. */
  private moved: (readonly [from: number, to: number])[] = []

  constructor(private readonly source: string, private readonly final: boolean) {}

  /** Scan to the end. @returns the finished cells. */
  run(): SplitProgram {
    while (this.at < this.source.length && this.step());
    return { cells: this.cells, held: this.finish() }
  }

  /** Read one token. @returns false when the text ends inside it. */
  private step(): boolean {
    const frame = this.frames.at(-1)
    switch (frame?.kind) {
      case 'element': return this.children(frame.name)
      case 'tag': return this.tag(frame)
      case 'template': return this.template()
      default: return this.script()
    }
  }

  private finish(): number {
    const { source, start } = this
    if (start < 0) return 0
    if (this.final && this.frames.length === 0) {
      this.push(source.length)
      return 0
    }
    if (this.jsx && this.safe !== undefined) {
      const { at, open } = this.safe
      this.push(at, this.text(at) + open.toReversed().map(name => `</${name}>`).join(''))
      return source.length - at
    }
    return source.length - start
  }

  private push(end: number, repaired?: string): void {
    this.cells.push({
      kind: this.jsx ? 'jsx' : 'js', start: this.start,
      code: repaired ?? this.text(end), repaired: repaired !== undefined,
    })
    this.start = -1
    this.jsx = false
    this.afterValue = false
    this.safe = undefined
    this.moved = []
  }

  /** Text of the open piece up to an offset, without the ranges that moved out of it. */
  private text(end: number): string {
    let text = ''
    let at = this.start
    for (const [from, to] of this.moved) {
      if (from >= end) break
      text += this.source.slice(at, from)
      at = to
    }
    return text + this.source.slice(at, end)
  }

  /**
   * Whether a declaration starts here, on a line or after an element of its own. Authors put state beside its control
   * inside a card, although JSX reads the line as text.
   */
  private isDeclaration(): boolean {
    const { source, at, frames } = this
    return DECLARATION.test(source.slice(at, at + 200)) && /[>};\n]\s*$/.test(source.slice(Math.max(0, at - 200), at))
      && frames.every(frame => frame.kind === 'element')
  }

  /** Make the declaration a piece of its own, before the open root. */
  private moveDeclaration(): boolean {
    const { source, at } = this
    const inner = new Scanner(source.slice(at), false)
    while (inner.cells.length === 0) if (inner.at >= inner.source.length || !inner.step()) return false
    const code = inner.cells.map(cell => cell.code).join('')
    this.cells.push({ kind: 'js', start: at, code, repaired: false })
    this.at = at + inner.at
    this.moved.push([at, this.at])
    this.mark()
    return true
  }

  /** Remember the current offset when only elements are open, so appended end tags complete the root. */
  private mark(): void {
    if (!this.jsx) return
    const open: string[] = []
    for (const frame of this.frames) {
      if (frame.kind !== 'element') return
      open.push(frame.name)
    }
    this.safe = { at: this.at, open }
  }

  private open(frame: Frame, length: number): true {
    this.frames.push(frame)
    this.afterValue = false
    this.at += length
    return true
  }

  /** Jump to an offset; `undefined` means the token is still incomplete. */
  private skipTo(end: number): boolean {
    if (end < 0) return false
    this.at = end
    return true
  }

  private children(parent: string): boolean {
    const { source, at } = this
    if (LAYOUTS.has(parent) && this.isDeclaration()) return this.moveDeclaration()
    const character = source[at]
    if (character === '{') return this.open({ kind: 'expression' }, 1)
    if (character !== '<') {
      this.at += 1
      this.mark()
      return true
    }
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at)
      return this.skipTo(end < 0 ? -1 : end + 3)
    }
    if (at + 1 >= source.length) return false
    return this.openTag(source[at + 1] === '/')
  }

  private openTag(closing: boolean): true {
    const { source, at } = this
    /* v8 ignore next -- the pattern matches every text that starts with `<` */
    const [start, name = ''] = TAG_NAME.exec(source.slice(at, at + 64)) ?? ['<']
    return this.open({ kind: 'tag', name, closing }, start.length)
  }

  private tag(frame: Extract<Frame, { kind: 'tag' }>): boolean {
    const { source, at } = this
    const character = source[at]
    if (character === '"' || character === '\'') {
      const end = source.indexOf(character, at + 1)
      return this.skipTo(end < 0 ? -1 : end + 1)
    }
    if (character === '{') return this.open({ kind: 'expression' }, 1)
    const selfClosing = character === '/' && source[at + 1] === '>'
    if (character !== '>' && !selfClosing) {
      this.at += 1
      return true
    }
    this.frames.pop()
    this.at += selfClosing ? 2 : 1
    if (frame.closing) this.frames.pop()
    else if (!selfClosing && !VOID_ELEMENTS.has(frame.name)) this.frames.push({ kind: 'element', name: frame.name })
    this.afterValue = true
    this.mark()
    if (this.frames.length === 0 && this.jsx) this.push(this.at)
    return true
  }

  private template(): boolean {
    const { source, at } = this
    const character = source[at]
    if (character === '$' && source[at + 1] === '{') return this.open({ kind: 'bracket', close: '}' }, 2)
    if (character === '`') {
      this.frames.pop()
      this.afterValue = true
    }
    this.at += character === '\\' ? 2 : 1
    return true
  }

  private script(): boolean {
    const { source, at } = this
    const character = source.charAt(at)
    if (/\s/.test(character)) return this.space(character)
    if (character === '/' && source[at + 1] === '/') return this.skipTo(source.indexOf('\n', at))
    if (character === '/' && source[at + 1] === '*') {
      const end = source.indexOf('*/', at)
      return this.skipTo(end < 0 ? -1 : end + 2)
    }
    if (this.start < 0) {
      if (character === ';') return this.skipTo(at + 1)
      this.start = at
      if (character === '<') {
        if (at + 1 >= source.length) return false
        this.jsx = /[A-Za-z>]/.test(source.charAt(at + 1))
      }
    }
    if (character === '"' || character === '\'') return this.quoted(character)
    if (character === '`') return this.open({ kind: 'template' }, 1)
    if (character === '/' && !this.afterValue) return this.expression()
    if (character === '<' && !this.afterValue && /[A-Za-z>]/.test(source.charAt(at + 1))) {
      return this.openTag(false)
    }
    return this.punctuation(character)
  }

  private punctuation(character: string): boolean {
    const { source, at } = this
    const close = CLOSERS[character]
    if (close !== undefined) return this.open({ kind: 'bracket', close }, 1)
    if (character === ')' || character === ']' || character === '}') {
      const frame = this.frames.pop()
      this.at += 1
      this.afterValue = frame?.kind !== 'expression'
      if (frame?.kind === 'expression') this.mark()
      return true
    }
    if (character === ';' && this.frames.length === 0) {
      this.at += 1
      this.push(this.at)
      return true
    }
    const word = WORD.exec(source.slice(at, at + 256))?.[0]
    this.afterValue = word !== undefined && !OPERAND_KEYWORDS.has(word)
    this.at += word?.length ?? 1
    return true
  }

  private space(character: string): boolean {
    const { source, at, frames } = this
    if (character === '\n' && this.start >= 0) {
      if (this.missesCloser()) {
        /* v8 ignore next -- only brackets are open here */
        const closers = frames.map(frame => frame.kind === 'bracket' ? frame.close : '').toReversed().join('')
        this.push(at, source.slice(this.start, at).replace(/,\s*$/, '') + closers)
        this.frames = []
      } else if (frames.length === 0 && this.afterValue) {
        const rest = source.slice(at).trimStart()
        // The next line may still continue this statement, so an unfinished program waits for it.
        if (rest === '' && !this.final) return false
        if (!CONTINUES.test(rest) || rest === '') this.push(at)
      }
    }
    this.at += 1
    return true
  }

  /** A list or object literal followed by a new statement was left open by the author. */
  private missesCloser(): boolean {
    const { source, at, start, frames } = this
    return !this.jsx && frames.length > 0 && frames.every(frame => frame.kind === 'bracket')
      && COLLECTION.test(source.slice(start, start + 200)) && NEXT_STATEMENT.test(source.slice(at, at + 40))
  }

  private quoted(quote: string): boolean {
    const { source } = this
    let end = this.at + 1
    while (end < source.length && source[end] !== quote) end += source[end] === '\\' ? 2 : 1
    this.afterValue = true
    return this.skipTo(end < source.length ? end + 1 : -1)
  }

  private expression(): boolean {
    const { source } = this
    let end = this.at + 1
    let inClass = false
    while (end < source.length && (inClass || source[end] !== '/')) {
      if (source[end] === '\\') end += 1
      else if (source[end] === '[') inClass = true
      else if (source[end] === ']') inClass = false
      end += 1
    }
    this.afterValue = true
    return this.skipTo(end < source.length ? end + 1 : -1)
  }
}

/**
 * Split a program prefix into the pieces that can run now.
 * @param source - text received so far.
 * @param final - whether no more text will arrive.
 * @returns complete pieces, a closed copy of the last JSX root, and the length of the held text.
 */
export function splitProgram(source: string, final: boolean): SplitProgram {
  return new Scanner(source, final).run()
}
