/** Programs in the real interpreter: partial text, repairs, isolation, limits, and the page side of the Worker. */
import { ANSWER_UI_SECTION } from '../../answer-ui/src/prompt.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ProgramCompiler } from '../src/client/runtime/compile.ts'
import { UiPrograms, type ProgramWorker } from '../src/client/runtime/programs.ts'
import type { HarnessLists, UiElement, UiNode, WorkerReply, WorkerRequest } from '../src/client/runtime/protocol.ts'
import { Sandbox } from '../src/client/runtime/sandbox.ts'
import { splitProgram } from '../src/client/runtime/split.ts'

// A run on a busy test machine can take much longer than in a browser; the limits tests set the product's run time.
const LIMITS = { memoryBytes: 32 * 1024 * 1024, runMs: 10_000, maxNodes: 4_000 }
const example = /```ui\n([\s\S]*?)\n```/.exec(ANSWER_UI_SECTION)?.[1] ?? ''

/** One program in a fresh interpreter. */
function program(limits = LIMITS) {
  const sandbox = new Sandbox(limits)
  const load = (source: string, final = true): Promise<WorkerReply> => sandbox.handle({ kind: 'source', id: 1, program: 1, blocks: [source], final })
  const loadBlocks = (...blocks: string[]): Promise<WorkerReply> => sandbox.handle({ kind: 'source', id: 1, program: 1, blocks, final: true })
  const fire = (handler: string, value?: unknown): Promise<WorkerReply> => sandbox.handle({ kind: 'event', id: 1, program: 1, handler, value })
  return { sandbox, load, loadBlocks, fire }
}

const isElement = (node: UiNode): node is UiElement => typeof node === 'object' && node !== null && 't' in node
/** Write a tree as `Name[children]`, so a test names what the user sees. */
function outline(node: UiNode | undefined): string {
  if (node === undefined || node === null) return ''
  if (typeof node === 'string') return node
  return isElement(node) ? `${node.t}[${node.c.map(outline).join('')}]` : node.map(outline).join('')
}
const shown = (reply: WorkerReply): string => outline(reply.frame?.roots)
function find(reply: WorkerReply, name: string): UiElement {
  const visit = (node: UiNode): UiElement | undefined =>
    node === null || typeof node === 'string' ? undefined
      : isElement(node) ? node.t === name ? node : node.c.map(visit).find(Boolean)
        : node.map(visit).find(Boolean)
  const found = (reply.frame?.roots ?? []).map(visit).find(Boolean)
  if (found === undefined) throw new Error(`${name} is not in ${shown(reply)}`)
  return found
}
function handler(reply: WorkerReply, name: string, attribute: string): string {
  const value = find(reply, name).p[attribute] as { readonly $f: string }
  return value.$f
}

describe('partial text', () => {
  it('shows controls first, never loses a shown part, and keeps a moved slider', async () => {
    const { load, fire } = program()
    let roots = 0
    let moved = false
    for (let length = 7; length < example.length; length += 7) {
      const reply = await load(example.slice(0, length), false)
      expect(reply.error).toBeUndefined()
      const count = reply.frame?.roots.filter(root => root !== null).length ?? 0
      expect(count).toBeGreaterThanOrEqual(roots)
      roots = count
      if (roots === 1 && !moved) {
        moved = true
        await fire(handler(reply, 'Slider', 'onChange'), 90_000)
      }
    }
    const complete = await load(example)
    expect(complete.frame?.roots.map(root => root !== null && typeof root !== 'string' && isElement(root) ? root.t : ''))
      .toEqual(['Slider', 'Slider', 'Row', 'BarChart'])
    expect(complete.frame?.problems).toEqual([[]])
    expect(find(complete, 'Slider').p['value']).toBe(90_000)
  })

  it('names a value that does not exist and shows the rest', async () => {
    const reply = await program().load('<Text>{missing}</Text>\n<Text>after</Text>')
    expect(shown(reply)).toBe('Text[]Text[after]')
    expect(reply.frame?.problems).toEqual([['\'missing\' is not defined']])
  })
})

describe('pieces of a program', () => {
  const pieces = (source: string, final = true): string[] => splitProgram(source, final).cells.map(cell => cell.code)

  it.each([
    ['comments and stray semicolons', '// note\n/* more\nnotes */;\nlet a = 1; let b = 2', ['let a = 1;', 'let b = 2']],
    ['templates with nested braces', 'const a = `x ${`y ${1}`} \\` <b>`\n<Text>{a}</Text>', ['const a = `x ${`y ${1}`} \\` <b>`', '<Text>{a}</Text>']],
    ['regular expressions with a quote or a slash', 'const r = /[/"\\]]\\/"/g\nconst n = 4 / 2\n<Text>{r.source}</Text>',
      ['const r = /[/"\\]]\\/"/g', 'const n = 4 / 2', '<Text>{r.source}</Text>']],
    ['escaped quotes', "const q = 'it\\'s'\nconst z = 1", ["const q = 'it\\'s'", 'const z = 1']],
    ['JSX inside a statement', 'const row = <Text>a &lt; b</Text>\n<Card><!-- note --><br>{row}</Card>', ['const row = <Text>a &lt; b</Text>', '<Card><!-- note --><br>{row}</Card>']],
    ['fragments', '<><Text a=">" /></>', ['<><Text a=">" /></>']],
    ['statements that continue on the next line', 'const a = [1]\n  .map(x => x)\nif (a) {}\nelse {}', ['const a = [1]\n  .map(x => x)', 'if (a) {}\nelse {}']],
    ['a list that was left open', 'const a = [1, [2, 3],\n<Text>x</Text>', ['const a = [1, [2, 3]]', '<Text>x</Text>']],
    ['declarations between the tags of a card', '<Card>\n  const [a, setA] = useState(1)\n  <Slider value={a} />const b = n => <Text>{n}</Text>; let c = a < 2\n  <Row>\n{b(c)}</Row>\n  function f() { return 1 }\n</Card>',
      ['const [a, setA] = useState(1)', 'const b = n => <Text>{n}</Text>;', 'let c = a < 2', 'function f() { return 1 }', '<Card>\n    <Slider value={a} />   <Row>\n{b(c)}</Row>\n  </Card>']],
    ['text that only looks like a declaration', '<Card><Code>const a = 1</Code>The const a = 1</Card>\n<Text>const a = 1</Text>', ['<Card><Code>const a = 1</Code>The const a = 1</Card>', '<Text>const a = 1</Text>']],
  ])('separates %s', (_name, source, expected) => { expect(pieces(source)).toEqual(expected) })

  it.each(['const a = 1\n', '/* open', '// open', "const s = 'open", 'const r = /open', 'const t = `open ${1', '<', 'x\n<', '<Card><', '<Card><!-- open', '<Card a="open'])(
    'waits for the rest of %j', (source) => {
      expect(pieces(source, false).join()).not.toContain('open')
      expect(splitProgram(source, false).cells.every(cell => cell.kind === 'jsx' || cell.code === 'x')).toBe(true)
    })
})

describe('repairs', () => {
  it('uses the named default export and ignores a second declaration of the same state', () => {
    const compiler = new ProgramCompiler()
    const { script, counts } = compiler.compile(['function Page() { return <Text>x</Text> }\nexport default Page'], true)
    expect(counts).toEqual([1])
    expect(script).toContain('h(Page,null)')
    const declared = [
      '<Switch checked={on} onChange={setOn} />', '<Slider value={a} onChange={setB} />', '<Slider value={x} onChange={setX} />',
      '<NumberInput value={x} onChange={setX} />', '<TextInput value={y} onChange={setY} />',
    ].join('\n')
    const states = compiler.compile([`const [x, setX] = useState(1)\nlet y = 1\nconst setY = v => { y = v }\n${declared}\n<Switch checked={on} onChange={setOn} />`], true).script
    expect(states.match(/\$s\([^)]*\)/g)).toEqual(['$s("on",false)'])
    expect(compiler.compile(['<Slider value={amount} onChange={setAmount} />'], true).script).toContain('$s("amount",undefined)')
    expect(compiler.compile(['{}\nconst f = [() => 1]\nf[0]()\n<><Text>x</Text></>'], true)).toMatchObject({ counts: [1], problems: [[]] })
  })

  it('keeps shorthand properties and reports a statement that cannot be read', () => {
    const { script, problems } = new ProgramCompiler().compile(['const n = 1\n<Table rows={[{ n }]} />\nconst = 2\n{{ n }}\nfoo(1)'], true)
    expect(script).toContain('{ n }')
    expect(problems[0]).toHaveLength(1)
  })

  it('shows a part that uses a name declared below it', async () => {
    const reply = await program().load('<Callout title="Verdict" tone={tone}><Text>{note}</Text></Callout>\n<Text>{missing}</Text>\nconst tone = "success"\nconst note = "Worth it"')
    expect(reply.frame?.problems).toEqual([['\'missing\' is not defined']])
    expect(find(reply, 'Callout').p['tone']).toBe('success')
    expect(shown(reply)).toBe('Callout[Text[Worth it]]Text[]')
  })

  it('keeps the first of two declarations of a name, so the rest of the interface still works', async () => {
    const reply = await program().load('const total = 1\nconst total = 2\n<Stat label="Total" value={total} />')
    expect(reply.frame?.problems).toEqual([['\'total\' is declared twice']])
    expect(find(reply, 'Stat').p['value']).toBe(1)
    const { problems } = new ProgramCompiler().compile([[
      'const [x, , { y: [z] = [], ...more }] = [1, 2, {}]', 'function f() {}', 'class C {}', 'for (const x of []) f(x)', 'if (x) { const z = 1 }',
      'let z', 'const more = 1', 'const { f } = {}', 'const C = 1', 'const y = 1',
    ].join('\n')], true)
    expect(problems).toEqual([['z', 'more', 'f', 'C'].map(name => `'${name}' is declared twice`)])
  })

  it('shows a list or a condition written like a JSX child at the top level', async () => {
    const reply = await program().load([
      'const names = ["a", "b"]', '{names.map(name => <Item key={name} title={name} />)}', '{names.length > 5 && <Text>many</Text>}',
      'names.length < 5 && <Text>few</Text>', 'names.push("c")', '<Text>{names.length}</Text>',
    ].join('\n'))
    expect(shown(reply)).toBe('Item[]Item[]Text[few]Text[3]')
    expect(reply.frame?.problems).toEqual([[]])
  })

  it('does not add state for a control whose value and setter are declared apart', async () => {
    const reply = await program().load('const [input, setDelay] = useState(10)\nconst delay = Math.min(input, 5)\n<Slider value={delay} onChange={setDelay} />')
    expect(reply.frame?.problems).toEqual([[]])
    expect(find(reply, 'Slider').p['value']).toBe(5)
  })

  it('runs declarations inside a card, also while the card grows', async () => {
    const { load, fire } = program()
    const source = '<Card title="Budget">\n  const [n, setN] = useState(2)\n  <Slider value={n} onChange={setN} />\n  const total = n < 5 ? n * 10 : 0\n  <Text>{total}</Text>\n</Card>'
    const partial = await load(source.slice(0, source.indexOf('5 ?')), false)
    expect(shown(partial)).toBe('Card[Slider[]]')
    expect(partial.frame?.problems).toEqual([[]])
    await fire(handler(partial, 'Slider', 'onChange'), 4)
    expect(shown(await load(source))).toBe('Card[Slider[]Text[40]]')
  })

  it('declares state that the program forgot', async () => {
    const { load, fire } = program()
    const first = await load('<Slider label="A" min={1} max={9} value={amount} onChange={setAmount} />\n<Text>{amount}</Text>')
    expect(shown(first)).toBe('Slider[]Text[1]')
    expect(shown(await fire(handler(first, 'Slider', 'onChange'), 5))).toBe('Slider[]Text[5]')
  })

  it('lets a program declare names that the runtime also provides', async () => {
    const reply = await program().load(`const h = 170 / 100
const send = 65 / (h * h)
const Badge = ({ children }) => <Text>[{children}]</Text>
<Badge>{send.toFixed(1)}</Badge>
<Text>end</Text>`)
    expect(reply.frame?.problems).toEqual([[]])
    expect(shown(reply)).toBe('Text[[22.5]]Text[end]')
  })

  it('runs a React page with imports, a component, and DOM-style handlers', async () => {
    const { load, fire } = program()
    const first = await load(`import React, { useState } from 'react'
export default function App() {
  const [n, setN] = useState(3)
  return <Card><Slider label="n" value={n} onChange={e => setN(Number(e.target.value))} /><Text>{n * 2}</Text></Card>
}`)
    expect(shown(first)).toBe('Card[Slider[]Text[6]]')
    expect(shown(await fire(handler(first, 'Slider', 'onChange'), 8))).toBe('Card[Slider[]Text[16]]')
  })

  it('keeps the parts beside a failing statement and the content of an unknown component', async () => {
    const reply = await program().load('const rows = null\n<Accordion><Text>inside</Text></Accordion>\n<Table rows={rows.map(x => x)} />\n<Text>after</Text>')
    expect(shown(reply)).toBe('Unknown[Text[inside]]Table[]Text[after]')
    expect(reply.frame?.problems[0]).toHaveLength(1)
  })
})

describe('several blocks of one answer', () => {
  const input = 'const [n, setN] = useState(3)\n<Slider label="n" value={n} onChange={setN} />'

  it('shares names and state, and divides the interface by block', async () => {
    const { loadBlocks, fire } = program()
    const first = await loadBlocks(input, '<Text>{n * 2}</Text>\n<Button onClick={() => setN(9)}>Nine</Button>')
    expect(first.frame).toMatchObject({ counts: [1, 2], problems: [[], []] })
    expect(shown(await fire(handler(first, 'Slider', 'onChange'), 5))).toBe('Slider[]Text[10]Button[Nine]')
    const last = await fire(handler(first, 'Button', 'onClick'))
    expect(find(last, 'Slider').p['value']).toBe(9)
    expect(last.frame?.counts).toEqual([1, 2])
  })

  it('keeps the values of the first block when the second one arrives', async () => {
    const { load, loadBlocks, fire } = program()
    await fire(handler(await load(input), 'Slider', 'onChange'), 7)
    expect(shown(await loadBlocks(input, '<Text>{n}</Text>'))).toBe('Slider[]Text[7]')
  })

  it('takes a repeated declaration as the same value and a different one as the block\'s own', async () => {
    const { loadBlocks, fire } = program()
    const reply = await loadBlocks(input, 'const [n, setN] = useState(3)\n<Text>{n}</Text>', 'const n = "own"\n<Text>{n}</Text>', '<Text>{n}</Text>')
    expect(reply.frame?.problems).toEqual([[], [], [], []])
    expect(shown(await fire(handler(reply, 'Slider', 'onChange'), 4))).toBe('Slider[]Text[4]Text[own]Text[4]')
  })

  it('reports a problem with the block that has it', async () => {
    const reply = await program().loadBlocks('<Text>{late}</Text>', 'const = 1\n<Text>{missing}</Text>', '<Text>fine</Text>')
    expect(reply.frame?.problems.map(list => list.length)).toEqual([1, 2, 0])
    const stopped = await program().loadBlocks('<Text>a</Text>', 'null.x\n<Text>b</Text>')
    expect(stopped.frame?.problems.map(list => list.length)).toEqual([0, 1])
    expect(shown(stopped)).toBe('Text[a]')
  })
})

describe('isolation', () => {
  it('has no page, network, timer, or module access', async () => {
    const reply = await program().load(`const names = ['fetch', 'document', 'window', 'process', 'require', 'setTimeout', 'XMLHttpRequest', 'WebSocket', 'Worker', 'importScripts', 'postMessage']
<Text>{names.filter(name => Function('return typeof ' + name)() !== 'undefined').join()}</Text>`)
    expect(shown(reply)).toBe('Text[]')
  })

  it('formats numbers and dates through the page', async () => {
    const reply = await program().load(`<Text>{(1234567.891).toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' })} {new Intl.NumberFormat('de').format(1234.5)} {new Date(0).toLocaleDateString('en-US', { timeZone: 'UTC' })}</Text>
<Text>{new Date(1e12).toLocaleDateString().includes('2001') ? 'year' : ''}</Text>`)
    expect(shown(reply)).toBe('Text[¥1,234,567.89 1.234,5 1/1/1970]Text[year]')
  })

  it('prints the plain value for options or dates the page refuses', async () => {
    const reply = await program().load(`<Text>{(5).toLocaleString('en', { style: 'currency' })} {new Intl.DateTimeFormat('en').format(new Date(NaN))}</Text>
<Text>{Array.from({ length: 210 }, (_, i) => new Intl.NumberFormat('en', { minimumFractionDigits: i % 20, maximumFractionDigits: 20 + i % 11 }).format(0).length).length}</Text>`)
    expect(shown(reply)).toBe('Text[5 NaN]Text[210]')
  })

  it('hands text over only from a handler', async () => {
    const { load, fire } = program()
    const first = await load('send("while drawing")\n<Button onClick={() => send("Go", { n: 2 })}>Go</Button>')
    expect(first.frame?.send).toEqual([])
    expect((await fire(handler(first, 'Button', 'onClick'))).frame?.send).toEqual([{ text: 'Go', data: { n: 2 } }])
  })
})

describe('limits', () => {
  it.each([
    ['an endless loop', 'while (true) {}'],
    ['unbounded memory', 'const list = []; for (;;) list.push(new Array(1000).fill(7))'],
    ['unbounded recursion', 'const f = () => f() + 1; f()'],
  ])('ends %s and keeps other programs usable', async (_name, source) => {
    const { sandbox, load } = program({ ...LIMITS, runMs: 100 })
    const other = { kind: 'source', id: 1, program: 2, blocks: ['<Text>fine</Text>'], final: true } as const
    await sandbox.handle(other)
    const failed = await load(`${source}\n<Text>x</Text>`)
    expect(failed.error ?? failed.frame?.problems[0]?.[0]).toBeTruthy()
    expect(shown(await sandbox.handle(other))).toBe('Text[fine]')
    expect(shown(await load('<Text>again</Text>'))).toBe('Text[again]')
  })

  it('refuses a tree above the element limit', async () => {
    const reply = await program().load('<Column>{Array.from({ length: 9000 }, (_, i) => <Text key={i}>{i}</Text>)}</Column>')
    expect(shown(reply)).toBe('')
    expect(reply.frame?.problems).toEqual([['The interface is too large']])
  })
})

describe('page side', () => {
  afterEach(() => { vi.useRealTimers() })

  /** A Worker that answers through a real sandbox, or not at all while `stuck`. */
  function workers(limits = LIMITS) {
    const made: (ProgramWorker & { stuck: boolean; requests: WorkerRequest[]; ended: boolean })[] = []
    const spawn = (): ProgramWorker => {
      const sandbox = new Sandbox(limits)
      const worker = {
        onmessage: null as ProgramWorker['onmessage'], onerror: null, stuck: false, ended: false, requests: [] as WorkerRequest[],
        postMessage(request: WorkerRequest) {
          worker.requests.push(request)
          if (worker.stuck) return
          void sandbox.handle(request).then((data) => { worker.onmessage?.call({} as Worker, { data } as MessageEvent<WorkerReply>) })
        },
        terminate() { worker.ended = true },
      }
      made.push(worker)
      return worker
    }
    const lists = createSnapshotStore<HarnessLists | undefined>(undefined)
    return { made, lists, programs: new UiPrograms(spawn, lists) }
  }

  it('sends only the newest text and value while the Worker is busy', async () => {
    const { made, programs } = workers()
    const open = programs.open('s', '')
    for (let length = 1; length <= example.length; length += 1) open.update(example.slice(0, length), length === example.length)
    await vi.waitFor(() => { expect(open.state.getSnapshot().roots).toHaveLength(4) })
    expect(made[0]?.requests.length).toBeLessThan(5)
    const [slider] = open.state.getSnapshot().roots
    const id = slider !== undefined && isElement(slider) ? (slider.p['onChange'] as { $f: string }).$f : ''
    await Promise.all([10_000, 20_000, 30_000].map(value => open.fire(id, value)))
    expect(made[0]?.requests.filter(request => request.kind === 'event').map(request => request.value)).toEqual([10_000, 30_000])
    programs.dispose()
    expect(made[0]?.ended).toBe(true)
  })

  const LISTS: HarnessLists = {
    sessions: [{ id: 's1', title: 'Fix login', workspace: 'app', running: true, updatedAt: 2 }, { id: 's2', title: 'Docs', workspace: 'site', running: false, updatedAt: 1 }],
    plugins: [{ name: 'dsh-secret', title: 'Secret', description: '', version: '1.0.0', installed: true, enabled: true, official: false }],
  }
  const picker = `const sessions = useSessions()
const [id, setId] = useState(sessions[0]?.id)
<Select label="Session" options={sessions.map(s => ({ label: s.title, value: s.id }))} value={id} onChange={setId} />
<Button onClick={() => openSession(id)}>Open</Button>`
  const outlineOf = (roots: readonly UiNode[]): string => roots.map(outline).join('')

  it('gives a program only the lists it reads, and takes them back when access ends', async () => {
    const { made, lists, programs } = workers()
    const open = programs.open('s', '')
    open.update('const s = useSessions()\n<Text>{s.map(x => x.title).join()}</Text>', true)
    await vi.waitFor(() => { expect(open.state.getSnapshot()).toMatchObject({ phase: 'ready', refused: true }) })
    expect(made[0]?.requests.map(request => request.kind)).toEqual(['source'])
    lists.set(LISTS)
    await vi.waitFor(() => { expect(outlineOf(open.state.getSnapshot().roots)).toBe('Text[Fix login,Docs]') })
    expect(open.state.getSnapshot().refused).toBe(false)
    expect(JSON.stringify(made[0]?.requests)).not.toContain('Secret')
    lists.set(undefined)
    await vi.waitFor(() => { expect(outlineOf(open.state.getSnapshot().roots)).toBe('Text[]') })
    expect(open.state.getSnapshot().refused).toBe(true)
  })

  it('starts state from the loaded list, keeps a later choice, and opens a session only from a handler', async () => {
    const { lists, programs } = workers()
    lists.set(LISTS)
    const open = programs.open('s', '')
    open.update(`${picker}\nopenSession('s2')`, true)
    const attribute = (index: number, name: string): unknown => {
      const root = open.state.getSnapshot().roots[index]
      return root !== undefined && isElement(root) ? root.p[name] : undefined
    }
    await vi.waitFor(() => { expect(attribute(0, 'value')).toBe('s1') })
    const click = (attribute(1, 'onClick') as { $f: string }).$f
    expect(await open.fire(click)).toEqual({ send: [], open: 's1' })
    expect(await open.fire((attribute(0, 'onChange') as { $f: string }).$f, 's2')).toEqual({ send: [], open: null })
    lists.set({ ...LISTS, sessions: [...LISTS.sessions] })
    await vi.waitFor(() => { expect(attribute(0, 'value')).toBe('s2') })
    expect(await open.fire(click)).toEqual({ send: [], open: 's2' })
  })

  it('reports a Worker that cannot start', async () => {
    const { made, programs } = workers()
    const open = programs.open('s', '')
    open.update('<Text>one</Text>', true)
    made[0]?.onerror?.call({} as Worker, {} as ErrorEvent)
    await vi.waitFor(() => { expect(open.state.getSnapshot()).toMatchObject({ phase: 'failed', problems: ['The interface could not start'] }) })
    expect(made[0]?.ended).toBe(true)
  })

  it('starts a program again before it handles an event for a replaced Worker', async () => {
    const { made, programs } = workers()
    const [first, second] = [programs.open('s', ''), programs.open('t', '')]
    first.update('const [n, setN] = useState(1)\n<Slider value={n} onChange={setN} />\n<Text>{n}</Text>', true)
    second.update('<Text>two</Text>', true)
    await vi.waitFor(() => { expect([first, second].map(item => item.state.getSnapshot().phase)).toEqual(['ready', 'ready']) })
    const [slider] = first.state.getSnapshot().roots
    const id = slider !== undefined && isElement(slider) ? (slider.p['onChange'] as { $f: string }).$f : ''
    made[0]?.onerror?.call({} as Worker, {} as ErrorEvent)
    expect(await first.fire(id, 7)).toEqual({ send: [], open: null })
    expect(outline(first.state.getSnapshot().roots)).toBe('Slider[]Text[7]')
    expect(made).toHaveLength(2)
    // The restart succeeds and then the event loses its Worker as well.
    const answers = made[1]?.postMessage
    if (made[1] !== undefined) {
      made[1].postMessage = (request: WorkerRequest) => {
        if (request.kind === 'event') made[1]?.onerror?.call({} as Worker, {} as ErrorEvent)
        else answers?.(request)
      }
    }
    const failed = first.fire(id, 8)
    expect(await failed).toEqual({ send: [], open: null })
    expect(first.state.getSnapshot().phase).toBe('failed')
    programs.dispose()
  })

  it('keeps the shown interface while a prefix renders nothing, and reports complete text without one', async () => {
    const { programs } = workers()
    const open = programs.open('s', '')
    open.update('<Text>shown</Text>\n<Text>next', false)
    await vi.waitFor(() => { expect(outline(open.state.getSnapshot().roots)).toContain('shown') })
    open.update('const a = 1\nconst b = 2\nconst c = 3', false)
    open.update('const a = 1', true)
    await vi.waitFor(() => { expect(open.state.getSnapshot()).toMatchObject({ phase: 'failed', problems: [] }) })
  })

  it('reuses a program that nobody shows and closes the oldest idle ones', async () => {
    const { made, lists, programs } = workers()
    const first = programs.open('s', '')
    first.update('<Text>a</Text>\n', false)
    const release = first.retain()
    expect(programs.open('s', '<Text>a</Text>\n')).toBe(first)
    expect(programs.open('s', '<Text>a</Text>\n<Text>b</Text>')).not.toBe(first)
    release()
    release()
    await vi.waitFor(() => { expect(first.state.getSnapshot().phase).toBe('ready') })
    lists.set(LISTS)
    expect(programs.open('s', '<Text>a</Text>\n<Text>c</Text>')).toBe(first)
    for (let index = 0; index < 30; index += 1) programs.open(`other${index}`, '').retain()()
    await vi.waitFor(() => { expect(made[0]?.requests.filter(request => request.kind === 'close').length).toBeGreaterThan(5) })
    expect(programs.open('s', '<Text>a</Text>\n')).not.toBe(first)
    programs.dispose()
  })

  it('gives the blocks of an answer one program, also when both arrive together or one finishes the other', async () => {
    const { made, programs } = workers()
    const head = 'const [n, setN] = useState(1)\n'
    const slider = '<Slider value={n} onChange={setN} />'
    const outlineAt = (block: { state: { getSnapshot(): { roots: readonly UiNode[] } } }): string =>
      outline(block.state.getSnapshot().roots)
    const first = programs.open('s', head)
    first.retain()
    first.update(head, false)
    // The second block's view opens before the first one passes on its last text.
    const second = programs.open('s', '<Text>{n', [head + slider])
    expect(programs.open('s', '<Text>{n}</Te', [head + slider])).toBe(second)
    first.update(head + slider, false)
    second.update('<Text>{n}</Text>', true)
    await vi.waitFor(() => { expect([first, second].map(outlineAt)).toEqual(['Slider[]', 'Text[1]']) })
    const [root] = first.state.getSnapshot().roots
    await first.fire(root !== undefined && isElement(root) ? (root.p['onChange'] as { $f: string }).$f : '', 6)
    expect(outlineAt(second)).toBe('Text[6]')
    expect(new Set(made[0]?.requests.map(request => request.program)).size).toBe(1)

    // A reloaded answer opens its blocks in one step, in any order.
    const later = programs.open('t', '<Text>{n}</Text>', [head + slider])
    const earlier = programs.open('t', head + slider)
    later.update('<Text>{n}</Text>', true)
    earlier.update(head + slider, true)
    await vi.waitFor(() => { expect([earlier, later].map(outlineAt)).toEqual(['Slider[]', 'Text[1]']) })
    expect(programs.open('t', '<Text>other</Text>', [head + slider])).not.toBe(later)
    programs.dispose()
  })

  it('sends the lists again to a program that starts in another Worker', async () => {
    const { made, lists, programs } = workers()
    lists.set(LISTS)
    const open = programs.open('s', '')
    open.update('const s = useSessions()\nconst [n, setN] = useState(0)\n<Button onClick={() => setN(s.length)}>{n}</Button>', true)
    await vi.waitFor(() => { expect(outlineOf(open.state.getSnapshot().roots)).toBe('Button[0]') })
    const [button] = open.state.getSnapshot().roots
    made[0]?.onerror?.call({} as Worker, {} as ErrorEvent)
    await open.fire(button !== undefined && isElement(button) ? (button.p['onClick'] as { $f: string }).$f : '')
    expect(outlineOf(open.state.getSnapshot().roots)).toBe('Button[2]')
    expect(made[1]?.requests.map(request => request.kind)).toEqual(['source', 'lists', 'event'])
  })

  it('reports a program that fails when its lists arrive', async () => {
    const { lists, programs } = workers({ ...LIMITS, runMs: 100 })
    const open = programs.open('s', '')
    open.update('const s = useSessions()\nif (s.length > 0) { while (true) {} }\n<Text>{s.length}</Text>', true)
    await vi.waitFor(() => { expect(open.state.getSnapshot().phase).toBe('ready') })
    lists.set(LISTS)
    await vi.waitFor(() => { expect(open.state.getSnapshot().phase).toBe('failed') })
    programs.dispose()
  })

  it('replaces a Worker that does not answer and starts the program again', async () => {
    const { made, programs } = workers()
    const open = programs.open('s', '')
    open.update('<Text>one</Text>', true)
    await vi.waitFor(() => { expect(open.state.getSnapshot().phase).toBe('ready') })
    vi.useFakeTimers()
    const [first] = made
    if (first !== undefined) first.stuck = true
    open.update('<Text>two</Text>', true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(open.state.getSnapshot()).toMatchObject({ phase: 'failed', problems: ['The interface took too long'] })
    expect(first?.ended).toBe(true)
    vi.useRealTimers()
    open.update('<Text>three</Text>', true)
    await vi.waitFor(() => { expect(outline(open.state.getSnapshot().roots)).toBe('Text[three]') })
    expect(made).toHaveLength(2)
    programs.dispose()
  })

  it('stops running a program that keeps exceeding its limits until the text is complete', async () => {
    const { made, programs } = workers({ ...LIMITS, runMs: 100 })
    const open = programs.open('s', '')
    const loop = 'const wait = () => { while (true) {} }\nwait()\n'
    // The last statement of partial text waits for the next one, so the first text already has a divider.
    for (let line = 1; line < 6; line += 1) {
      open.update(`${loop}${'<Divider />\n'.repeat(line)}`, false)
      await new Promise((resolve) => { setTimeout(resolve, 400) })
    }
    expect(made[0]?.requests).toHaveLength(2)
    open.update(`${loop}<Divider />`, true)
    await vi.waitFor(() => { expect(open.state.getSnapshot().phase).toBe('failed') })
    programs.dispose()
  })
})
