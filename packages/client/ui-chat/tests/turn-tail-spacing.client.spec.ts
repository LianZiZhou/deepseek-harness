/** CSS checks for the Turn tail slot and the running status's entrance after admitted steering. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { transform } from 'lightningcss'
import { describe, expect, it } from 'vitest'

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../src/client/chat/${name}`, import.meta.url)), 'utf8')

const NODE = 'conversation.chat.node'
const FRAME = 'conversation.chat.node.frame'
/** The two outlet nestings of a Chat row: no frame layer registered, and one layer that passes its children through. */
const NESTINGS: Readonly<Record<string, (content: string) => string>> = {
  'without a frame layer': content => `<div data-slot="${FRAME}"><div data-slot="${NODE}">${content}</div></div>`,
  'inside a frame layer': content =>
    `<div data-slot="${FRAME}"><div data-slot-children="${FRAME}"><div data-slot="${NODE}">${content}</div></div></div>`,
}

describe.each(Object.entries(NESTINGS))('Chat flow gaps of rows rendered %s', (_name, seat) => {
  const { code } = transform({
    filename: 'ChatView.module.css', code: Buffer.from(read('ChatView.module.css')), cssModules: { pattern: '[local]' },
  })
  const row = (kind: string, content: string, attributes = ''): string =>
    `<div class="flowItem" data-chat-flow-kind="${kind}" ${attributes}>${seat(content)}</div>`
  const response = row('assistant-step', '<p>answer</p>', 'data-chat-group-part="response"')
  const batchStart = '<div data-chat-steering-batch="start">steer</div>'
  const running = '<div class="running"><div class="runningDivider"></div></div>'

  /** Lay the rows out in a flow and read one row's own styles. */
  const styleOf = (rows: string, selector: string): CSSStyleDeclaration => {
    const { document, getComputedStyle } = new JSDOM(
      `<style>${code.toString()}</style><div class="column"><div data-slot="conversation.chat.flow">${rows}</div></div>`,
    ).window
    return getComputedStyle(document.querySelector(selector)!)
  }
  const gap = (rows: string, selector: string): string => styleOf(rows, selector).getPropertyValue('--dsh-chat-flow-gap').trim()

  it('gives a running Turn\'s empty control neither height nor a gap, and a closed Turn\'s control 16px', () => {
    const control = '[data-chat-flow-kind="turn-process"]'
    const open = styleOf(row('user', 'ask') + row('turn-process', '') + response, control)
    expect(open.height).toBe('0px')
    expect(open.marginTop).toBe('0')
    const closed = styleOf(row('user', 'ask') + row('turn-process', '<button>9s</button>') + response, control)
    expect(closed.height).not.toBe('0px')
    // jsdom does not substitute var(), so the reader and the row's own value are checked separately.
    expect(closed.marginTop).toBe('var(--dsh-chat-flow-gap, 4px)')
    expect(closed.getPropertyValue('--dsh-chat-flow-gap')).toBe('16px')
  })

  it('keeps the tail slot above the first admitted steering row, whichever row precedes it', () => {
    const slot = 'calc(44px + var(--dsh-content-font-delta,0px))'
    const steering = '[data-chat-flow-kind="steering"]'
    expect(gap(response + row('steering', batchStart), steering)).toBe(slot)
    expect(gap(row('turn-process', '<button>9s</button>') + row('steering', batchStart), steering)).toBe(slot)
    expect(gap(row('turn-process', '') + row('steering', batchStart), steering)).toBe(slot)
  })

  it('keeps 16px below a Turn control, except above a local echo that follows an empty one', () => {
    const open = row('turn-process', '')
    const closed = row('turn-process', '<button>9s</button>')
    const echo = '<div data-submission-echo="true">ask</div>'
    expect(gap(open + response, '[data-chat-group-part="response"]')).toBe('16px')
    expect(gap(closed + echo, '[data-submission-echo]')).toBe('16px')
    expect(gap(open + echo, '[data-submission-echo]')).not.toBe('16px')
  })

  it('takes the 12px response gap below a response only for a row with content', () => {
    expect(gap(response + row('command', 'done'), '[data-chat-flow-kind="command"]')).toBe('12px')
    expect(gap(response + row('context', ''), '[data-chat-flow-kind="context"]')).not.toBe('12px')
  })

  it('draws the running divider below output but not below an input followed by empty rows', () => {
    const divider = '.runningDivider'
    expect(styleOf(row('user', 'ask') + response + running, divider).opacity).toBe('1')
    expect(styleOf(response + row('user', 'ask') + row('turn-process', '') + running, divider).opacity).toBe('0')
  })
})

describe('Turn tail slot spacing', () => {
  it('gives a Turn duration control its gap without a transition while rows fold', () => {
    const view = read('ChatView.module.css')
    expect(view).toMatch(new RegExp(String.raw`\.column\[data-chat-motion\] > :global\(\[data-slot="conversation\.chat\.flow"\]\) > \[data-chat-flow-kind="turn-process"\] \{\s*transition: none;`))
  })

  it('combines the flow and footer offsets around turn-tail content', () => {
    expect(read('ChatView.module.css')).toMatch(/margin-top:\s*var\(--dsh-chat-flow-gap, 4px\)/)
    const tail = read('TurnTailNodeView.module.css')
    expect(tail).toMatch(/\.root\s*\{[^}]*gap:\s*16px/s)
    expect(tail).toMatch(/\.actions\s*\{[^}]*margin-top:\s*4px/s)
  })

  it('registers the flow gap without inheritance, since a row sets and reads it on itself', () => {
    const view = read('ChatView.module.css').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim()
    expect(view).toContain("@property --dsh-chat-flow-gap { syntax: '<length>'; inherits: false; initial-value: 4px; }")
    // Every declaration and the one flow-row reader sit in this stylesheet on the row itself.
    expect(view.match(/--dsh-chat-flow-gap:/g)).toHaveLength(8)
  })

  it('keeps process rows inside and outside a group on the same gap', () => {
    const group = read('ChatGroupSeat.module.css')
    // Group members never reached the row's registered property: they take the same 4px directly.
    expect(group).not.toContain('--dsh-chat-flow-gap')
    expect(group).toMatch(/\[data-chat-flow-key\]:not\(\[hidden\]\):not\(:empty\) \{\s*margin-top: 4px;/)
  })

  it('names the outlet path with child combinators, since a descendant :has() would invalidate the whole history', () => {
    const view = read('ChatView.module.css').replace(/\/\*[\s\S]*?\*\//g, ' ')
    const outlets = [...view.matchAll(/(\S+) \[data-slot="conversation\.chat\.node"\]/g)].map(match => match[1])
    expect(outlets.length).toBeGreaterThan(0)
    expect(new Set(outlets)).toEqual(new Set(['>']))
  })
})

describe('Running status entrance after admitted steering', () => {
  const row = String.raw`calc\(24px \+ var\(--dsh-content-font-delta, 0px\)\)`

  it('enters its new slot from one slot higher, outside reduced motion', () => {
    const view = read('ChatView.module.css')
    expect(view).toMatch(new RegExp(String.raw`@media \(prefers-reduced-motion: no-preference\) \{\s*:where\(\.column > [^{]*\[data-chat-flow-kind="steering"\]\) \+ \.running \{\s*`
      + String.raw`animation: running-enters-slot 140ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);`))
    expect(view).toMatch(new RegExp(String.raw`@keyframes running-enters-slot \{\s*from \{\s*opacity: 0;\s*`
      + String.raw`translate: 0 calc\(-44px - var\(--dsh-content-font-delta, 0px\)\);\s*\}\s*40% \{\s*opacity: 1;`))
  })

  it('is the only status move, and an input fold changes only its duration', () => {
    const view = read('ChatView.module.css')
    const normalize = (selector: string) => selector.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim()
    // Structure alone names the move, so lifting the switch never adds an animation name and replays it.
    const moves = [...view.matchAll(/([^{}]+)\{\s*animation: running-[\w-]+ /g)].map(match => normalize(match[1]!))
    expect(moves).toHaveLength(1)
    expect(moves[0]).toMatch(/^:where\(/)
    expect(moves[0]).not.toMatch(/data-input-fold/)
    const switches = [...view.matchAll(/([^{}]+)\{\s*animation-duration: 0s;\s*\}/g)].map(match => normalize(match[1]!))
    expect(switches).toEqual(['.column[data-input-fold] .running'])
  })

  it('sizes the first output rows to one font-scaled row', () => {
    expect(read('ReasoningRow.module.css')).toMatch(new RegExp(String.raw`\.root:not\(\[data-expanded\]\) \{[^}]*height: ${row};`))
    expect(read('ChatGroupSeat.module.css')).toMatch(new RegExp(String.raw`\.title \{[^}]*line-height: ${row};`))
    expect(read('AssistantMarkdown.module.css')).toMatch(new RegExp(String.raw`\.root \{[^}]*line-height: ${row};`))
  })
})
